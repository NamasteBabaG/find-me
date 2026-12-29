import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { hmacSign, hmacVerify } from "../../lib/ids";
import { OWNER_ART_CONCERNS, OWNER_ART_OPEN } from "../../domain/generation/owner-art-open";
import { OWNER_SHEET_DECIDED, ownerSheetWaitActive, parseOwnerSheetAudit } from "./owner-sheet-record";
import type { FinalArtScope } from "./player-art-final-receipt";

export const OWNER_ART_ACTION = "local-patch:owner-art-choice/v1";
export const OWNER_ART_DECIDED = "local-patch:owner-art-choice-decided/v1";
/** The bounded journal of preparing one question. */
export const OWNER_ART_REQUEST_ATTEMPT = "local-patch:owner-art-request-attempt/v1";
export const OWNER_ART_STEP = "local-patch:awaiting-owner-art";
export const OWNER_ART_LIFETIME_MS = 24 * 60 * 60_000;
export const OWNER_ART_RETRY_MS = 60_000;
const OWNER_ART_REQUEST_ATTEMPTS = 3;
const OWNER_ART_FIRST_REMINDER_MS = 2 * 60 * 60_000;
const OWNER_ART_REMINDER_MS = 12 * 60 * 60_000;
/** Three automatic paintings, then only the ones the owner asks for. */
export const OWNER_ART_MAX_ATTEMPTS = 5;
const attempt = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]);
const action = z.union([attempt, z.literal("retry"), z.literal("stop")]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.int().nonnegative();
const binding = z.strictObject({
  attempt, assetId: z.string().regex(/^ast_lp_[a-f0-9]{24}$/),
  imageSha256: digest, geometrySha256: digest, shotSha256: digest,
  reason: z.enum(["composition", "seam", "framing", "style", "lighting",
    ...OWNER_ART_CONCERNS.filter(concern => !["seam", "framing", "style", "lighting"].includes(concern))]),
});
/** One press by the owner buys one more painting: the exact next attempt after the pictures they were shown. */
const grant = z.strictObject({ attempt, at: time, stoppedShotSha256: digest });
const choiceSchema = z.strictObject({
  gameId: z.string().min(1), variantId: z.string().min(1), hideId: z.string().min(1),
  sceneVersion: z.union([z.literal(12), z.literal(13)]), identitySha256: digest,
  attempts: z.int().min(0).max(OWNER_ART_MAX_ATTEMPTS), stoppedShotSha256: digest,
  spareChoiceSha256: digest.optional(), issuedAt: time, recipientSha256: digest,
  /** Under this rule the owner sees every doubt, and the request waits without an end. */
  open: z.literal(OWNER_ART_OPEN).optional(), noticeCount: z.int().positive().optional(),
  candidates: z.array(binding).max(OWNER_ART_MAX_ATTEMPTS), noticeAt: time.optional(),
  grants: z.array(grant).min(1).max(OWNER_ART_MAX_ATTEMPTS).optional(),
  decision: z.strictObject({ action, at: time, waitStartedAt: time.optional() }).optional(),
}).refine(r => (!r.spareChoiceSha256 || r.attempts === 3 || r.open !== undefined && r.attempts > 3)
  && (r.open !== undefined || r.attempts <= 3)
  && r.candidates.every((c, index) => c.attempt <= r.attempts && (index === 0 || r.candidates[index - 1]!.attempt < c.attempt))
  && (!r.decision || (r.decision.at >= r.issuedAt && (r.open !== undefined || r.decision.at < r.issuedAt + OWNER_ART_LIFETIME_MS)
    && (r.decision.waitStartedAt === undefined || r.decision.waitStartedAt <= r.decision.at)
    && (r.decision.action === "retry" ? r.grants?.at(-1)?.attempt === r.attempts + 1 && r.grants.at(-1)!.stoppedShotSha256 === r.stoppedShotSha256
      : r.decision.action === "stop" ? r.decision.waitStartedAt === undefined
      : r.candidates.some(c => c.attempt === r.decision!.action))))
  && (r.grants ?? []).every((g, index, all) => r.open !== undefined && (index === 0 || all[index - 1]!.attempt < g.attempt)
    && g.attempt <= r.attempts + (r.decision?.action === "retry" ? 1 : 0)));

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
  return !choice.decision && (choice.open !== undefined || choice.candidates.length > 0 || now < choice.issuedAt + OWNER_ART_LIFETIME_MS);
}

/** An open request is mailed once, again after two hours, then every twelve hours until it is answered. */
export function ownerArtNoticeDue(choice: Pick<OwnerArtChoice, "issuedAt" | "noticeAt" | "noticeCount">, now: number) {
  if (choice.noticeAt === undefined) return true;
  return now >= choice.noticeAt + ((choice.noticeCount ?? 1) === 1 ? OWNER_ART_FIRST_REMINDER_MS : OWNER_ART_REMINDER_MS);
}

/** One bounded attempt journal for the exact unresolved checkpoint. Claim it
 * before building candidate evidence so a crashed turn consumes its slot. */
export async function claimOwnerArtRequestAttempt(tx: Reader, scope: Ref, checkpoint: string, now: number) {
  const action = OWNER_ART_REQUEST_ATTEMPT;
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

export async function ownerArtWaitActive(db: Pick<Prisma.TransactionClient, "auditLog" | "targetVariantAsset" | "game">,
    gameId: string, job: { status: string; currentStep: string | null } | null | undefined) {
  if (job?.status === "QUEUED" && job.currentStep !== OWNER_ART_STEP) return ownerSheetWaitActive(db, gameId);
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

/** When the owner last answered "one more try" or settled the base character. Time spent waiting for them is not
 * a stall, so the clock starts again at their answer. Zero when they never answered. */
export async function ownerAnsweredAt(db: Reader, gameId: string, now: number) {
  const rows = await db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId,
    action: { in: [OWNER_ART_ACTION, OWNER_ART_DECIDED, OWNER_SHEET_DECIDED] } } });
  const times = rows.flatMap(row => {
    const sheet = parseOwnerSheetAudit(row)?.choice.decision;
    return sheet ? sheet.action === "stop" ? [] : [sheet.at] : parseOwnerArtAudit(row)?.choice.grants?.map(granted => granted.at) ?? [];
  });
  return Math.max(0, ...times.filter(at => at <= now));
}

export async function storeOwnerArtRequest(tx: Reader, choice: OwnerArtChoice) {
  const id = ownerArtId(choice);
  const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, action: OWNER_ART_ACTION, actorType: "SYSTEM", entityType: "Game",
    entityId: choice.gameId, metaJson: JSON.stringify(choiceSchema.parse(choice)),
  } });
  return parseOwnerArtAudit(row);
}

/** Ask again about the same hide: after the try its owner bought, or after its reviewed pictures changed.
 * Every earlier grant stays, so a picture painted under one can still be approved. */
export async function reopenOwnerArtRequest(tx: Reader, choice: OwnerArtChoice, withdrawn = false) {
  const saved = await ownerArtRecord(tx, ownerArtId(choice));
  if (!saved?.choice.open || !choice.open || saved.choice.decision?.action === "stop") return null;
  // A press that could buy nothing leaves no grant behind.
  const grants = withdrawn ? saved.choice.grants?.slice(0, -1) : saved.choice.grants;
  const next = choiceSchema.parse({ ...choice, grants: grants?.length ? grants : undefined });
  const updated = await tx.auditLog.updateMany({ where: { id: ownerArtId(choice), metaJson: saved.metaJson },
    data: { action: OWNER_ART_ACTION, metaJson: JSON.stringify(next) } });
  return updated.count === 1 ? ownerArtRecord(tx, ownerArtId(choice)) : null;
}

export const ownerArtMayRetry = (choice: Pick<OwnerArtChoice, "open" | "attempts">) =>
  choice.open !== undefined && choice.attempts < OWNER_ART_MAX_ATTEMPTS;

export function grantOwnerArtRetry(choice: OwnerArtChoice, at: number, waitStartedAt?: number): OwnerArtChoice {
  if (!ownerArtMayRetry(choice)) throw Error("No owner try is left for this hide");
  return choiceSchema.parse({ ...choice, decision: { action: "retry", at, ...(waitStartedAt === undefined ? {} : { waitStartedAt }) },
    grants: [...(choice.grants ?? []), { attempt: choice.attempts + 1, at, stoppedShotSha256: choice.stoppedShotSha256 }] });
}

/** What the painted row carries to show which press paid for it. */
export function ownerArtRetryProof(choice: OwnerArtChoice, attempts: number) {
  const granted = choice.grants?.find(entry => entry.attempt === attempts);
  if (!granted) throw Error("The owner did not ask for this painting");
  return hash(["owner-art-retry/v1", ownerArtId(choice), choice.hideId, choice.sceneVersion, choice.identitySha256, granted]);
}

export async function ownerArtRetryAuthorized(db: Reader, input: Ref & { hideId: string; sceneVersion: number; attempts: number; judgeJson: string | null }) {
  let proof: unknown;
  try { proof = JSON.parse(input.judgeJson ?? "null")?.ownerArtRetry; } catch { return false; }
  if (typeof proof !== "string") return false;
  const choice = (await ownerArtRecord(db, ownerArtId(input)))?.choice;
  return !!choice?.grants?.some(entry => entry.attempt === input.attempts) && choice.hideId === input.hideId &&
    choice.sceneVersion === input.sceneVersion && ownerArtRetryProof(choice, input.attempts) === proof;
}

/** The row's count is past the ordinary paintings only because its owner paid for them: it holds the painting of
 * that press, or an earlier one the owner approved after that press was refused or lost. */
export async function ownerArtAttemptAuthorized(db: Reader, input: Parameters<typeof ownerArtRetryAuthorized>[1]) {
  if (await ownerArtRetryAuthorized(db, input)) return true;
  let proof: unknown;
  try { proof = JSON.parse(input.judgeJson ?? "null")?.ownerArtChoice; } catch { return false; }
  const choice = (await ownerArtRecord(db, ownerArtId(input)))?.choice;
  return !!choice && typeof choice.decision?.action === "number" && choice.attempts === input.attempts &&
    !!choice.grants?.some(entry => entry.attempt === input.attempts) && choice.hideId === input.hideId &&
    choice.sceneVersion === input.sceneVersion && proof === ownerArtProof(choice);
}

/** A spent alternate position holds the third painting, or a later one its owner bought there. */
export async function spentSpareAttempt(db: Reader, input: Ref & { hideId: string; sceneVersion: number; attempts: number }) {
  if (input.attempts <= 3) return input.attempts === 3;
  const choice = (await ownerArtRecord(db, ownerArtId(input)))?.choice;
  return !!choice?.spareChoiceSha256 && choice.hideId === input.hideId && choice.sceneVersion === input.sceneVersion &&
    !!choice.grants?.some(entry => entry.attempt === input.attempts);
}

/** The one painting this row may start, or finish, because its owner asked for it. */
export async function ownerArtRetryFor(db: Reader, scope: Ref & { hideId: string; sceneVersion: number },
    row: Parameters<typeof ownerArtCheckpoint>[0]) {
  const choice = (await ownerArtRecord(db, ownerArtId(scope)))?.choice;
  const granted = choice?.decision?.action === "retry" ? choice.grants!.at(-1)! : undefined;
  if (!choice || !granted || choice.hideId !== scope.hideId || choice.sceneVersion !== scope.sceneVersion) return null;
  const starts = row.status === "FAILED" && row.attempts === granted.attempt - 1 && ownerArtCheckpoint(row) === granted.stoppedShotSha256;
  const resumes = row.status === "PENDING" && await ownerArtRetryAuthorized(db, { ...scope, attempts: row.attempts, judgeJson: row.judgeJson })
    && row.attempts === granted.attempt;
  return starts || resumes ? { attempt: granted.attempt, proof: ownerArtRetryProof(choice, granted.attempt) } : null;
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
  if (!selected && action !== "stop" && !(action === "retry" && ownerArtMayRetry(choice))) return null;
  // An open request keeps its first links working after every reminder.
  return hash([choice.hideId, choice.issuedAt, choice.recipientSha256, choice.stoppedShotSha256, selected ?? null, ...(action === "retry" ? [action] : [])]);
}

const signedAction = (id: string, action: OwnerArtAction, bound: string) => JSON.stringify([OWNER_ART_ACTION, id, action, bound]);

export function ownerArtToken(choice: OwnerArtChoice, action: OwnerArtAction, secret: string) {
  const id = ownerArtId(choice), bound = ownerArtBinding(choice, action);
  if (!bound) throw Error("Invalid owner art action");
  return [id, action, bound, hmacSign(signedAction(id, action, bound), secret)].join(".");
}

export function parseOwnerArtToken(token: string) {
  const match = /^(aud_owner_art_[a-f0-9]{64})\.([1-5]|retry|stop)\.([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  return { id: match[1]!, action: match[2] === "stop" || match[2] === "retry" ? match[2] as "stop" | "retry" : Number(match[2]) as OwnerArtCandidate["attempt"], bound: match[3]!, mac: match[4]! };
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
  if (!choice?.decision || typeof choice.decision.action !== "number") return false;
  if (choice.hideId !== spare.second.hideId || choice.identitySha256 !== spare.second.identitySha256 ||
      choice.spareChoiceSha256 !== spare.choiceSha256) throw Error("Owner art choice differs from its spent spare");
  return choice.decision.action < 3;
}
