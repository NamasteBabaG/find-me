import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { hmacSign, hmacVerify } from "../../lib/ids";
import type { FinalArtScope } from "./player-art-final-receipt";

export const OWNER_ART_ACTION = "local-patch:owner-art-choice/v1";
export const OWNER_ART_DECIDED = "local-patch:owner-art-choice-decided/v1";
export const OWNER_ART_STEP = "local-patch:awaiting-owner-art";
export const OWNER_ART_LIFETIME_MS = 24 * 60 * 60_000;
export const OWNER_ART_RETRY_MS = 60_000;
const OWNER_ART_REQUEST_ATTEMPTS = 3;
const attempt = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const action = z.union([attempt, z.literal("stop")]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.int().nonnegative();
const binding = z.strictObject({
  attempt, assetId: z.string().regex(/^ast_lp_[a-f0-9]{24}$/),
  imageSha256: digest, geometrySha256: digest, shotSha256: digest,
  reason: z.enum(["composition", "seam", "framing", "style", "lighting"]),
});
const choiceSchema = z.strictObject({
  gameId: z.string().min(1), variantId: z.string().min(1), hideId: z.string().min(1),
  sceneVersion: z.union([z.literal(12), z.literal(13)]), identitySha256: digest,
  attempts: z.int().min(0).max(3), stoppedShotSha256: digest,
  spareChoiceSha256: digest.optional(), issuedAt: time, recipientSha256: digest,
  candidates: z.array(binding).max(3), noticeAt: time.optional(),
  decision: z.strictObject({ action, at: time, waitStartedAt: time.optional() }).optional(),
}).refine(r => (!r.spareChoiceSha256 || r.attempts === 3)
  && r.candidates.every((c, index) => c.attempt <= r.attempts && (index === 0 || r.candidates[index - 1]!.attempt < c.attempt))
  && (!r.decision || (r.decision.at >= r.issuedAt && r.decision.at < r.issuedAt + OWNER_ART_LIFETIME_MS
    && (r.decision.waitStartedAt === undefined || r.decision.waitStartedAt <= r.decision.at)
    && (r.decision.action === "stop" ? r.decision.waitStartedAt === undefined
      : r.candidates.some(c => c.attempt === r.decision!.action)))));

export type OwnerArtChoice = z.infer<typeof choiceSchema>;
export type OwnerArtCandidate = z.infer<typeof binding>;
export type OwnerArtAction = z.infer<typeof action>;
type Reader = Pick<Prisma.TransactionClient, "auditLog">;
type Ref = Pick<FinalArtScope, "gameId" | "variantId">;
type Audit = Pick<Prisma.AuditLogGetPayload<{}>, "id" | "entityId" | "entityType" | "action" | "actorId" | "actorType" | "metaJson">;

export const ownerArtId = (scope: Ref) => "aud_owner_art_" + hash([scope.gameId, scope.variantId]);

export function parseOwnerArtAudit(row: Audit) {
  if (![OWNER_ART_ACTION, OWNER_ART_DECIDED].includes(row.action) || row.entityType !== "Game" || row.actorType !== "SYSTEM" ||
      row.actorId !== null || !row.metaJson) return null;
  try {
    const choice = choiceSchema.parse(JSON.parse(row.metaJson));
    return row.entityId === choice.gameId && row.id === ownerArtId(choice) &&
      (row.action === OWNER_ART_DECIDED) === !!choice.decision ? { choice, metaJson: row.metaJson } : null;
  } catch { return null; }
}

export async function ownerArtRecord(db: Reader, id: string) {
  const row = await db.auditLog.findUnique({ where: { id } });
  return row ? parseOwnerArtAudit(row) : null;
}

export function ownerArtIsPending(choice: OwnerArtChoice, now = Date.now()) {
  return !choice.decision && (choice.candidates.length > 0 || now < choice.issuedAt + OWNER_ART_LIFETIME_MS);
}

/** One bounded attempt journal for the exact unresolved checkpoint. Claim it
 * before building candidate evidence so a crashed turn consumes its slot. */
export async function claimOwnerArtRequestAttempt(tx: Reader, scope: Ref, checkpoint: string, now: number) {
  const action = "local-patch:owner-art-request-attempt/v1";
  const id = "aud_owner_art_attempt_" + hash([ownerArtId(scope), checkpoint]);
  const key = { id, action, actorType: "SYSTEM", actorId: null, entityType: "Game", entityId: scope.gameId };
  const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    ...key, metaJson: JSON.stringify({ count: 0, retryAt: 0 }),
  } });
  const saved = z.strictObject({ count: z.int().min(0).max(OWNER_ART_REQUEST_ATTEMPTS), retryAt: time })
    .parse(JSON.parse(row.metaJson ?? "null"));
  if (row.action !== action || row.actorType !== "SYSTEM" || row.actorId !== null || row.entityType !== "Game" || row.entityId !== scope.gameId)
    throw Error("OWNER_ART_REQUEST_CONFLICT");
  if (now < saved.retryAt) return "deferred" as const;
  if (saved.count === OWNER_ART_REQUEST_ATTEMPTS) return "exhausted" as const;
  const updated = await tx.auditLog.updateMany({ where: { ...key, metaJson: row.metaJson }, data: {
    metaJson: JSON.stringify({ count: saved.count + 1, retryAt: now + OWNER_ART_RETRY_MS }),
  } });
  if (updated.count !== 1) throw Error("OWNER_ART_REQUEST_CONFLICT");
  return "claimed" as const;
}

export async function ownerArtWaitActive(db: Pick<Prisma.TransactionClient, "auditLog" | "targetVariantAsset">,
    gameId: string, job: { status: string; currentStep: string | null } | null | undefined) {
  if (job?.status !== "QUEUED" || job.currentStep !== OWNER_ART_STEP) return false;
  const records = await db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId, action: OWNER_ART_ACTION } });
  for (const record of records) {
    const choice = parseOwnerArtAudit(record)?.choice;
    if (!choice || !ownerArtIsPending(choice)) continue;
    const variant = await db.targetVariantAsset.findUnique({ where: { id: choice.variantId } });
    if (variant?.status === "FAILED" && ownerArtCheckpoint(variant) === choice.stoppedShotSha256) return true;
  }
  return false;
}

export async function storeOwnerArtRequest(tx: Reader, choice: OwnerArtChoice) {
  const id = ownerArtId(choice);
  const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, action: OWNER_ART_ACTION, actorType: "SYSTEM", entityType: "Game",
    entityId: choice.gameId, metaJson: JSON.stringify(choiceSchema.parse(choice)),
  } });
  return parseOwnerArtAudit(row);
}

export async function updateOwnerArtRequest(tx: Reader, priorMetaJson: string, choice: OwnerArtChoice) {
  const updated = await tx.auditLog.updateMany({ where: { id: ownerArtId(choice), action: OWNER_ART_ACTION, metaJson: priorMetaJson },
    data: { action: choice.decision ? OWNER_ART_DECIDED : OWNER_ART_ACTION, metaJson: JSON.stringify(choiceSchema.parse(choice)) } });
  return updated.count === 1;
}

export function ownerArtCheckpoint(row: { attempts: number; status: string; assetId: string | null;
  judgeJson: string | null; rejectedAssetIdsJson: string | null }) {
  return hash([row.attempts, row.status, row.assetId, row.judgeJson, row.rejectedAssetIdsJson]);
}

export function ownerArtProof(choice: OwnerArtChoice) {
  return hash([ownerArtId(choice), choice.stoppedShotSha256, choice.decision ?? null,
    choice.candidates.find(c => c.attempt === choice.decision?.action) ?? null]);
}

/** Same request for all channels, with a separate capability for each action.
 * The signed material also covers the localized snapshot's exact painted bytes. */
function ownerArtBinding(choice: OwnerArtChoice, action: OwnerArtAction) {
  const selected = choice.candidates.find(c => c.attempt === action);
  if (!selected && action !== "stop") return null;
  return hash([choice.hideId, choice.issuedAt, choice.recipientSha256, choice.stoppedShotSha256, selected ?? null]);
}

const signedAction = (id: string, action: OwnerArtAction, bound: string) => JSON.stringify([OWNER_ART_ACTION, id, action, bound]);

export function ownerArtToken(choice: OwnerArtChoice, action: OwnerArtAction, secret: string) {
  const id = ownerArtId(choice), bound = ownerArtBinding(choice, action);
  if (!bound) throw Error("Invalid owner art action");
  return [id, action, bound, hmacSign(signedAction(id, action, bound), secret)].join(".");
}

export function parseOwnerArtToken(token: string) {
  const match = /^(aud_owner_art_[a-f0-9]{64})\.(1|2|3|stop)\.([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  return { id: match[1]!, action: match[2] === "stop" ? "stop" as const : Number(match[2]) as 1 | 2 | 3, bound: match[3]!, mac: match[4]! };
}

export function verifyOwnerArtToken(token: NonNullable<ReturnType<typeof parseOwnerArtToken>>, secret: string) {
  return hmacVerify(signedAction(token.id, token.action, token.bound), token.mac, secret);
}

export function ownerArtTokenMatches(choice: OwnerArtChoice, token: NonNullable<ReturnType<typeof parseOwnerArtToken>>, secret: string) {
  return token.id === ownerArtId(choice) && token.bound === ownerArtBinding(choice, token.action) && verifyOwnerArtToken(token, secret);
}

export async function ownerArtUsesPrimary(db: Reader, gameId: string, spare: {
  choiceSha256: string; second: { rowId: string; hideId: string; identitySha256: string };
}) {
  const saved = await ownerArtRecord(db, ownerArtId({ gameId, variantId: spare.second.rowId }));
  const choice = saved?.choice;
  if (!choice?.decision || choice.decision.action === "stop") return false;
  if (choice.hideId !== spare.second.hideId || choice.identitySha256 !== spare.second.identitySha256 ||
      choice.spareChoiceSha256 !== spare.choiceSha256) throw Error("Owner art choice differs from its spent spare");
  return choice.decision.action !== 3;
}
