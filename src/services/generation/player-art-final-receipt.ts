import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { PLAYER_ART_FINAL_CHOICE_V3, PLAYER_ART_FINAL_FABRIC, playerArtFinalChoiceSchema } from "../../domain/generation/player-art-faults";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import type { LocalPatchPublicationBinding } from "./local-patch-publication-policy";

export type FinalArtScope = Pick<LocalPatchPublicationBinding, "gameId" | "variantId" | "hideId" | "sceneVersion" | "identitySha256">;
const ordinal = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const shot = z.strictObject({
  attempt: ordinal, assetId: z.string().regex(/^ast_lp_[a-f0-9]{24}$/), judgeJson: z.string(),
  rectJson: z.string(), hitRectJson: z.string(), headAnchorJson: z.string(),
});
export type FinalArtShot = z.infer<typeof shot>;
export function finalArtShotOf(row: { attempts: number; assetId: string | null; rectJson: string | null;
  hitRectJson: string | null; headAnchorJson: string | null }, judgeJson: string) {
  return shot.safeParse({ attempt: row.attempts, assetId: row.assetId, judgeJson, rectJson: row.rectJson,
    hitRectJson: row.hitRectJson, headAnchorJson: row.headAnchorJson }).data;
}

const choice = z.strictObject({
  policy: playerArtFinalChoiceSchema, gameId: z.string(), variantId: z.string(), hideId: z.string(),
  identitySha256: digest, sceneVersion: z.union([z.literal(12), z.literal(13)]),
  reason: z.enum(["compare-primary-paints", "spare-unavailable", "spare-failed"]),
  attempts: z.union([z.literal(2), z.literal(3)]), spareChoiceSha256: digest.optional(),
  selectedAttempt: ordinal, shots: z.array(z.strictObject({ attempt: ordinal, sha256: digest })).min(1).max(3),
  fabric: z.strictObject({
    policy: z.literal(PLAYER_ART_FINAL_FABRIC), originalVerdict: z.literal("fail"),
    imageSha256: digest, severity: z.enum(["cosmetic", "noticeable"]), width: z.int().positive(), height: z.int().positive(),
  }).optional(),
}).refine(r => (r.reason === "spare-failed") === (r.attempts === 3) &&
  (r.attempts === 3) === (r.spareChoiceSha256 !== undefined) &&
  (!r.fabric || r.policy === PLAYER_ART_FINAL_CHOICE_V3 && r.reason === "spare-failed") &&
  r.shots.some(s => s.attempt === r.selectedAttempt) &&
  r.shots.every((s, index) => s.attempt <= r.attempts && (index === 0 || r.shots[index - 1]!.attempt < s.attempt)));
export type FinalArtDecision = z.infer<typeof choice>;
export const FINAL_ART_CHOICE_ACTION = "local-patch:player-art-final-choice/v1";
export const FINAL_ART_SHOT_ACTION = "local-patch:player-art-final-shot/v1";
type Reader = Pick<Prisma.TransactionClient, "auditLog">;
type Scope = Pick<FinalArtScope, "gameId" | "variantId">;
const idOf = (scope: Scope, action: string, attempt?: number) => "aud_art_" + hash([scope.gameId, scope.variantId, action, attempt ?? null]);

async function read(db: Reader, scope: Scope, action: string, attempt?: number) {
  const row = await db.auditLog.findUnique({ where: { id: idOf(scope, action, attempt) } });
  if (!row) return undefined;
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== action ||
    row.entityType !== "Game" || row.entityId !== scope.gameId || !row.metaJson) throw Error("PLAYER_ART: invalid final-choice audit");
  return JSON.parse(row.metaJson) as unknown;
}

/** Every reviewed painting an owner may later be asked about, including one the
 * review only doubted. A later reading of the same painting replaces its receipt;
 * a request binds the exact text it offered, so a change can never be approved. */
export const OWNER_ART_SHOT_ACTION = "local-patch:owner-art-shot/v1";
const ownerShot = shot.extend({ attempt: z.union([ordinal, z.literal(4), z.literal(5)]) });
export type OwnerArtShot = z.infer<typeof ownerShot>;
export async function rememberOwnerArtShot(tx: Reader, scope: Scope, row: Parameters<typeof finalArtShotOf>[0], judgeJson: string) {
  const candidate = ownerShot.safeParse({ attempt: row.attempts, assetId: row.assetId, judgeJson, rectJson: row.rectJson,
    hitRectJson: row.hitRectJson, headAnchorJson: row.headAnchorJson }).data;
  if (!candidate) return;
  const id = idOf(scope, OWNER_ART_SHOT_ACTION, candidate.attempt), metaJson = JSON.stringify(candidate);
  await tx.auditLog.upsert({ where: { id }, update: { metaJson }, create: {
    id, actorType: "SYSTEM", action: OWNER_ART_SHOT_ACTION, entityType: "Game", entityId: scope.gameId, metaJson } });
}
export async function readOwnerArtShot(db: Reader, scope: Scope, attempt: number): Promise<OwnerArtShot | null> {
  const row = await read(db, scope, OWNER_ART_SHOT_ACTION, attempt) ??
    (attempt <= 3 ? await read(db, scope, FINAL_ART_SHOT_ACTION, attempt) : undefined);
  if (row === undefined) return null;
  const candidate = ownerShot.parse(row);
  if (candidate.attempt !== attempt) throw Error("PLAYER_ART: owner shot ordinal changed");
  return candidate;
}

async function store(tx: Reader, scope: Scope, action: string, body: unknown, attempt?: number) {
  const id = idOf(scope, action, attempt), metaJson = JSON.stringify(body);
  const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType: "SYSTEM", action, entityType: "Game", entityId: scope.gameId, metaJson,
  } });
  if (row.metaJson !== metaJson || row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== action ||
    row.entityType !== "Game" || row.entityId !== scope.gameId) throw Error("PLAYER_ART: conflicting final-choice audit");
}

export async function rememberFinalArtShot(tx: Reader, scope: Scope, candidate: FinalArtShot) {
  await store(tx, scope, FINAL_ART_SHOT_ACTION, candidate, candidate.attempt);
}

export async function readFinalArtShot(db: Reader, scope: Scope, attempt: 1 | 2 | 3) {
  const row = await read(db, scope, FINAL_ART_SHOT_ACTION, attempt);
  if (row === undefined) return null;
  const candidate = shot.parse(row);
  if (candidate.attempt !== attempt) throw Error("PLAYER_ART: final shot ordinal changed");
  return candidate;
}

export async function storeFinalArtDecision(tx: Reader, decision: FinalArtDecision) {
  await store(tx, decision, FINAL_ART_CHOICE_ACTION, choice.parse(decision));
}

export async function readFinalArtDecision(db: Reader, scope: Scope) {
  const row = await read(db, scope, FINAL_ART_CHOICE_ACTION);
  if (row === undefined) return null;
  const decision = choice.parse(row);
  if (decision.variantId !== scope.variantId || decision.gameId !== scope.gameId) throw Error("PLAYER_ART: foreign final choice");
  return decision;
}

/** A slot still consumes the board's spare when its signed choice points back
 * to the original placement. Only the effective picture and hints go back. */
export async function finalArtUsesPrimary(db: Reader, gameId: string, spare: {
  choiceSha256: string; second: { rowId: string; hideId: string; identitySha256: string };
}) {
  const decision = await readFinalArtDecision(db, { gameId, variantId: spare.second.rowId });
  if (!decision) return false;
  if (decision.spareChoiceSha256 !== spare.choiceSha256 || decision.hideId !== spare.second.hideId ||
    decision.identitySha256 !== spare.second.identitySha256) throw Error("PLAYER_ART: final picture differs from its spent spare");
  return decision.selectedAttempt !== 3;
}
