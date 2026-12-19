import { pendingSparsePublication } from "../../domain/generation/head-return-worker-recovery";
import { sourceBodyGapSchema } from "../../domain/generation/source-body-gap";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../domain/generation/single-visual-review";
import type { Container } from "../container";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { prepareLocalPatchBoardReview } from "./local-patch-board-review";
import { qualityStageReader, verifiedDualStage } from "./local-patch-dual-evidence";
import { buyDualLocalPatchReview } from "./local-patch-dual-review";
import { localPatchQualityDisposition } from "./local-patch-judge";

/** A timeout rolls back the proposed receipt. Prove the exact pending
 * selection and already settled play-view answer before scheduling the
 * ordinary worker. This path has no write or dispatch authority. It never
 * grants publication: all original checks run again in the writer. */
export async function canResumeSparsePublication(c: Container, gameId: string): Promise<boolean> {
  try {
    const rows = await c.db.targetVariantAsset.findMany({ where: {
      variant: "A", status: "GENERATED", attempts: 3, assetId: { startsWith: "ast_bgp_" },
      targetInstance: { gameScene: { gameId, sceneVersion: 13 } },
    }, include: { targetInstance: { select: { gameSceneId: true } } } });
    const pending = rows.filter(r => pendingSparsePublication(gameId, r));
    if (pending.length !== 1) return false;
    const row = pending[0]!, sceneId = row.targetInstance.gameSceneId;
    const marker = sourceBodyGapSchema.parse(JSON.parse(row.judgeJson!).sourceBodyGapFill);
    const log = await c.db.auditLog.findUnique({ where: { id: marker.auditId }, select: { metaJson: true } });
    if (JSON.parse(log?.metaJson ?? "null")?.selection?.missing?.attempt !== 1) return false;
    // Preparation reconstructs and authenticates the marker, original
    // inventory and paid images against the current pinned world.
    const prepared = await prepareLocalPatchBoardReview(c, { gameId, sceneId }, {}, {
      playerReview: true, includePlayerCandidates: true, skipApprovedEvidence: true, onlyHideId: marker.hideId,
    });
    if (!prepared.ready || !prepared.entries.some(e => e.row.id === row.id && e.row.judgeJson === row.judgeJson
      && e.row.assetId === row.assetId && e.imageSha256 === marker.candidateSha256)) return false;
    const result = await buyDualLocalPatchReview(c, prepared, {
      fence: async () => { throw Error("No writes during retained answer diagnosis"); },
    }, undefined, { replayOnly: "diagnose" });
    if (result.kind !== "reviewed" || !result.bought.replayed || result.newCostCents !== 0) return false;
    const { proof } = result, stage = proof.quality;
    const reader = qualityStageReader(stage), verdict = result.verdicts[marker.hideId];
    if (proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || proof.hideId !== marker.hideId
      || proof.imageSha256 !== marker.candidateSha256 || !stage.scaleReading
      || stage.scaleReading.selectionSha256 !== marker.selectionSha256 || !reader || !verdict
      || localPatchQualityDisposition(verdict, 13, { hideId: marker.hideId, reader }).state !== "acceptable") return false;
    const bill = await verifiedDualStage(c.db, prepared.worldId, stage, "scene-quality", {
      allowSingle: true, authoredReviewBinding: authoredLocalPatchReviewBinding(proof) ?? undefined,
    });
    return !!bill && bill.bytes.equals(result.bought.bytes);
  } catch { return false; }
}
