import { timelineRenderFor } from "./time-travel-runtime";
import type { Prisma, TargetVariantAsset } from "@prisma/client";
import { z } from "zod";
import { PLAYER_ART_FAULT_SEVERITY } from "../../domain/generation/player-art-faults";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { localPatchRuntimeContinuityVerdict } from "../../domain/scene/local-patch-body-continuity";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { readContinuityStage, readQualityStage, verifiedDualStage, type DualReviewProof } from "./local-patch-dual-evidence";
import { answerFaultRows, localPatchQualityDisposition } from "./local-patch-judge";
import { localPatchPublicationGeometryHash, type LocalPatchPublicationBinding } from "./local-patch-publication-policy";

export const PLAYER_ART_FIRST_SHOT = "local-patch:player-art-first/v1";
export const PLAYER_ART_PAIR_CHOICE = "local-patch:player-art-pair/v1";
const auditId = (gameId: string, variantId: string, action: string) => "aud_player_art_pair_" + hash([gameId, variantId, action]);
const shotSchema = z.strictObject({
  attempt: z.union([z.literal(1), z.literal(2)]), assetId: z.string().regex(/^ast_lp_[a-f0-9]{24}$/), judgeJson: z.string(),
  rectJson: z.string(), hitRectJson: z.string(), headAnchorJson: z.string(),
});
type Shot = z.infer<typeof shotSchema>;
type Scope = Pick<LocalPatchPublicationBinding, "gameId" | "variantId" | "hideId" | "sceneVersion" | "identitySha256">;
const choiceSchema = z.strictObject({ first: shotSchema.nullable(), second: shotSchema, selectedAttempt: shotSchema.shape.attempt });
const match = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function shotOf(row: TargetVariantAsset, judgeJson: string) {
  return shotSchema.safeParse({ attempt: row.attempts, assetId: row.assetId, judgeJson,
    rectJson: row.rectJson, hitRectJson: row.hitRectJson, headAnchorJson: row.headAnchorJson }).data;
}

/** A reserved second paint may replace a noticeable but playable first paint.
 * If the second is also refused, rank only candidates whose complete stored
 * evidence passes with the bounded cosmetic exception. */
async function verifiedNoticeable(db: Prisma.TransactionClient, scope: Scope, shot: Shot) {
  const receipt = JSON.parse(shot.judgeJson), proof = receipt?.boardReview?.dual as DualReviewProof | undefined;
  if (receipt?.wireFault !== null || receipt?.renderFault || receipt?.spareChoiceSha256 || receipt?.playerArtPair ||
    receipt?.reviewState !== "board-review-complete" || receipt?.qualityDisposition?.state !== "retry" ||
    proof?.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || !proof.continuity || !proof.subject ||
    proof.quality?.faultSeverity !== PLAYER_ART_FAULT_SEVERITY ||
    proof.hideId !== scope.hideId || proof.sceneVersion !== (scope.sceneVersion === 13 ? 13 : undefined) ||
    proof.imageSha256 !== receipt.judgedSha256 || proof.identitySha256 !== scope.identitySha256 ||
    proof.geometrySha256 !== localPatchPublicationGeometryHash(shot) ||
    proof.quality.headEvidence?.sourceBindingVersion ||
    proof.quality.headEvidence?.sourceRequestKey !== [scope.hideId, receipt.pose, "render", shot.attempt].join(":") ||
    proof.subject?.failedChecks?.length || proof.subject?.readFault || readSingleVisualReview(proof.quality.raw)?.doubt !== false) return null;

  const normal = readQualityStage(proof.quality, scope.hideId, scope.sceneVersion);
  const playable = readQualityStage(proof.quality, scope.hideId, scope.sceneVersion, true);
  if (!normal || !match(normal, receipt.verdict) || playable?.verdict !== "pass" || normal.verdict === "pass") return null;
  const continuity = readContinuityStage(proof.continuity, scope.hideId, proof.version);
  if (!continuity || localPatchRuntimeContinuityVerdict(continuity).disposition !== "pass") return null;
  const stage = await verifiedDualStage(db, scope.gameId + ":board-wizard", proof.quality, "scene-quality",
    { allowSingle: true, authoredReviewBinding: authoredLocalPatchReviewBinding(proof) });
  if (!stage) return null;

  const faults = new Set(answerFaultRows(normal.faults).map(fault => fault.where));
  return { shot, proof, renderPenalty: Number(normal.styleMatch === "fail"), faults: faults.size, receipt: { ...receipt, verdict: playable,
    qualityDisposition: localPatchQualityDisposition(playable, scope.sceneVersion, { hideId: scope.hideId }) } };
}

async function dataOf(db: Prisma.TransactionClient, scope: Scope, action: string) {
  const row = await db.auditLog.findUnique({ where: { id: auditId(scope.gameId, scope.variantId, action) } });
  if (!row) return undefined;
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== action ||
    row.entityType !== "Game" || row.entityId !== scope.gameId || !row.metaJson) throw Error("PLAYER_ART_PAIR: invalid receipt");
  return JSON.parse(row.metaJson) as unknown;
}

async function store(db: Prisma.TransactionClient, scope: Scope, action: string, body: unknown) {
  const id = auditId(scope.gameId, scope.variantId, action), metaJson = JSON.stringify(body);
  const row = await db.auditLog.upsert({ where: { id }, update: {}, create: { id, actorType: "SYSTEM",
    entityType: "Game", entityId: scope.gameId, action, metaJson } });
  if (!match(await dataOf(db, scope, action), body) || row.metaJson !== metaJson)
    throw Error("PLAYER_ART_PAIR: conflicting receipt");
}

async function choose(db: Prisma.TransactionClient, scope: Scope, first: Shot | null, second: Shot) {
  const render = await timelineRenderFor(db, scope.gameId, scope.hideId);
  const candidates = [first && await verifiedNoticeable(db, scope, first), await verifiedNoticeable(db, scope, second)];
  return candidates.flatMap(candidate => candidate ? [candidate] : []).sort((a, b) =>
    (render ? a.renderPenalty - b.renderPenalty : 0) || a.faults - b.faults || a.shot.attempt - b.shot.attempt)[0] ?? null;
}

function selectedReceipt(winner: NonNullable<Awaited<ReturnType<typeof choose>>>, selection: z.infer<typeof choiceSchema>) {
  return JSON.stringify({ ...winner.receipt, playerArtPair: hash(selection) });
}

export async function choosePlayerArtPair(db: Prisma.TransactionClient, scope: Scope, row: TargetVariantAsset, judgeJson: string) {
  const current = shotOf(row, judgeJson);
  if (!current) return null;
  if (current.attempt === 1) {
    if (await verifiedNoticeable(db, scope, current)) await store(db, scope, PLAYER_ART_FIRST_SHOT, current);
    return null;
  }
  const retained = await dataOf(db, scope, PLAYER_ART_FIRST_SHOT);
  const first = retained === undefined ? null : shotSchema.parse(retained);
  if (first && (first.attempt !== 1 || !JSON.parse(row.rejectedAssetIdsJson ?? "[]").includes(first.assetId) ||
    first.assetId === current.assetId)) return null;
  const choice = await choose(db, scope, first, current);
  if (!choice) return null;
  const { assetId, rectJson, hitRectJson, headAnchorJson } = choice.shot;
  const selection = { first, second: current, selectedAttempt: choice.shot.attempt };
  await store(db, scope, PLAYER_ART_PAIR_CHOICE, selection);
  return { assetId, rectJson, hitRectJson, headAnchorJson, judgeJson: selectedReceipt(choice, selection),
    imageSha256: choice.proof.imageSha256, geometrySha256: choice.proof.geometrySha256 };
}

/** Re-derive the selected ordinal during publication. The row still records
 * two attempts, while the paid image proof uses the selected picture's ordinal. */
export async function playerArtPairAttempt(db: Prisma.TransactionClient, input: LocalPatchPublicationBinding): Promise<1 | 2 | null> {
  if (input.attempts !== 2) return null;
  const selection = choiceSchema.parse(await dataOf(db, input, PLAYER_ART_PAIR_CHOICE));
  if (selection.second.attempt !== 2 ||
    !match(selection.first ?? undefined, await dataOf(db, input, PLAYER_ART_FIRST_SHOT))) return null;
  const winner = await choose(db, input, selection.first, selection.second);
  return winner && selection.selectedAttempt === winner.shot.attempt && input.assetId === winner.shot.assetId &&
    input.geometrySha256 === winner.proof.geometrySha256 && input.imageSha256 === winner.proof.imageSha256 &&
    input.judgeJson === selectedReceipt(winner, selection) ? winner.shot.attempt : null;
}
