import { confirmedLaterReservation } from "./owner-image-interruption";
import { timelineRenderFor } from "./time-travel-runtime";
import type { TimeRender } from "../../domain/generation/time-render";
import type { Prisma, TargetVariantAsset } from "@prisma/client";
import { comparePlayerArtCandidates, gradePlayerArtSeam, hasIllustratedPlayerArtFace, isPlayerArtFinalChoice,
  PLAYER_ART_FINAL_CHOICE_V3, PLAYER_ART_FINAL_FABRIC, playerArtVisibleGrade, usesPlayerArtDetails, type PlayerArtFinalChoice } from "../../domain/generation/player-art-faults";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { localPatchRuntimeContinuityVerdict } from "../../domain/scene/local-patch-body-continuity";
import { LOCAL_PATCH_CROP } from "../../domain/scene/local-patch-hides";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { qualityStageRaw, readContinuityStage, readFinalPlayerArtFabric, readPlayerArtStageDetails, readQualityStage, verifiedDualStage,
  styleReviewMatches, type DualReviewProof } from "./local-patch-dual-evidence";
import { answerFaultRows, localPatchQualityDisposition } from "./local-patch-judge";
import { localPatchPublicationGeometryHash, recordLocalPatchPublicationPolicy, type LocalPatchPublicationBinding } from "./local-patch-publication-policy";
import { readPlayerArtReviewPin } from "./identity-source-release";
import { subjectUpgradeOf } from "./subject-enrollment";
import { sha256Bytes } from "./fixed-sprite";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { sameChargeEvidence } from "./world-budget";
import { localPatchEvidenceRecovery } from "./local-patch-review-recovery";
import {
  finalArtShotOf, readFinalArtDecision, readFinalArtShot, rememberFinalArtShot, storeFinalArtDecision,
  type FinalArtDecision, type FinalArtScope, type FinalArtShot,
} from "./player-art-final-receipt";
import { spareProvenUnavailable, verifiedClosedSpareReview, type SpareChoice } from "./spare-choice";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const rankingMode = (policy: PlayerArtFinalChoice, reason: FinalArtDecision["reason"]) =>
  reason !== "compare-primary-paints" ? true : policy === PLAYER_ART_FINAL_CHOICE_V3 ? "rank-primary-finish" as const : false;
type ChoiceMode = ReturnType<typeof rankingMode> | typeof PLAYER_ART_FINAL_FABRIC;

/** Validate the retained visual evidence before comparing two paid paintings.
 * Payment, identity and exact pixels are still checked at the use site. */
export function readPlayerArtFinalQuality(proof: Pick<DualReviewProof, "quality" | "continuity" | "version">, hideId: string,
    sceneVersion: number, choiceMode: ChoiceMode) {
  if (!proof.continuity || readSingleVisualReview(proof.quality.raw)?.doubt !== false ||
      proof.quality.playerArtContext === PLAYER_ART_FINAL_CHOICE_V3 &&
        !hasIllustratedPlayerArtFace(qualityStageRaw(proof.quality), hideId)) return null;
  const normal = readQualityStage(proof.quality, hideId, sceneVersion);
  const improved = readQualityStage(proof.quality, hideId, sceneVersion, true);
  const fabric = choiceMode === PLAYER_ART_FINAL_FABRIC ? readFinalPlayerArtFabric(proof.quality, hideId) : null;
  if (choiceMode === PLAYER_ART_FINAL_FABRIC && (!fabric || !normal || improved?.verdict === "pass" ||
      localPatchQualityDisposition(normal, sceneVersion, { hideId }).faults.join() !== "neighborsIntact")) return null;
  const playable = !fabric && improved?.verdict === "pass" ? improved
    : choiceMode ? readQualityStage(proof.quality, hideId, sceneVersion, true, choiceMode) : null;
  const continuity = readContinuityStage(proof.continuity, hideId, proof.version, proof.quality);
  if (!normal || normal.verdict === "pass" || !playable ||
      !continuity || localPatchRuntimeContinuityVerdict(continuity).disposition !== "pass") return null;
  const disposition = localPatchQualityDisposition(playable, sceneVersion, { hideId });
  return disposition.state === "acceptable" ? { normal, playable, disposition, fabric, finishOnly: !fabric && improved?.verdict !== "pass" } : null;
}

/** Keep the exact terminal, readable review. No wire error is interpreted as an art finding. */
export async function rememberReviewedFinalArt(tx: Prisma.TransactionClient, scope: FinalArtScope, row: TargetVariantAsset, judgeJson: string) {
  const candidate = finalArtShotOf(row, judgeJson);
  const receipt = JSON.parse(judgeJson);
  const quality = receipt?.boardReview?.dual?.quality;
  if (candidate && receipt.wireFault === null && receipt.qualityDisposition?.state === "retry" &&
    isPlayerArtFinalChoice(quality?.playerArtContext) && !quality.structuredFault)
    await rememberFinalArtShot(tx, scope, candidate);
}

async function rankCandidate(db: Prisma.TransactionClient, scope: FinalArtScope, shot: FinalArtShot, ownerId: string,
  policy: PlayerArtFinalChoice, choiceMode: ChoiceMode, render: TimeRender | undefined, spareChoiceSha256?: string) {
  const receipt = JSON.parse(shot.judgeJson);
  const proof = receipt?.boardReview?.dual as DualReviewProof | undefined;
  const seam = gradePlayerArtSeam(receipt?.seam);
  if (!seam || receipt.wireFault !== null || receipt.renderFault || receipt.playerArtPair || receipt.playerArtFinalChoice ||
    receipt.spareChoiceSha256 !== (shot.attempt === 3 ? spareChoiceSha256 : undefined) ||
    receipt.reviewState !== "board-review-complete" || receipt.qualityDisposition?.state !== "retry" ||
    proof?.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || !proof.continuity || !proof.subject ||
    proof.quality?.playerArtContext !== policy || !styleReviewMatches(proof.quality, render) || !same(seam, proof.quality.playerArtSeam) ||
    proof.continuity.playerArtContext !== (usesPlayerArtDetails(policy) ? policy : undefined) ||
    proof.hideId !== scope.hideId || proof.sceneVersion !== (scope.sceneVersion === 13 ? 13 : undefined) ||
    proof.imageSha256 !== receipt.judgedSha256 || proof.identitySha256 !== scope.identitySha256 ||
    proof.geometrySha256 !== localPatchPublicationGeometryHash(shot) || receipt.geometrySha256 !== proof.geometrySha256 ||
    proof.quality.headEvidence?.sourceBindingVersion ||
    proof.quality.headEvidence?.sourceRequestKey !== [scope.hideId, receipt.pose, "render", shot.attempt].join(":") ||
    proof.subject.failedChecks?.length || proof.subject.readFault || proof.subject.collectionRefusal ||
    ![proof.continuity, proof.subject].every(role => role.requestKey === proof.quality.requestKey &&
      role.fingerprint === proof.quality.fingerprint && role.raw === proof.quality.raw)) return null;

  const reading = readPlayerArtFinalQuality(proof, scope.hideId, scope.sceneVersion, choiceMode);
  if (!reading || !same(reading.normal, receipt.verdict)) return null;
  if (reading.fabric && "replacedSleeve" in reading.fabric && (shot.attempt === 3 || scope.sceneVersion !== 13)) return null;
  const { normal, playable, disposition, finishOnly, fabric } = reading;
  if (policy === PLAYER_ART_FINAL_CHOICE_V3) {
    const identity = await subjectUpgradeOf(db, scope.gameId);
    const { allowedDualSubject } = await import("./local-patch-dual-publication");
    if (!identity || identity.ownerId !== ownerId || !await allowedDualSubject(db, scope.gameId + ":board-wizard", identity, proof, {
      ...scope, identityAssetId: identity.identityAssetId, assetId: shot.assetId, attempts: shot.attempt,
      imageSha256: proof.imageSha256, geometrySha256: proof.geometrySha256, judgeJson: shot.judgeJson,
    }, true, true, shot.attempt === 3 ? undefined : spareChoiceSha256)) return null;
  }
  const visible = usesPlayerArtDetails(policy) ? playerArtVisibleGrade(qualityStageRaw(proof.quality), scope.hideId,
    readPlayerArtStageDetails(proof.quality, scope.hideId)) : undefined;
  if (visible === null) return null;

  const asset = await db.asset.findUnique({ where: { id: shot.assetId } });
  if (!asset || asset.ownerId !== ownerId || asset.deletedAt || asset.status !== "READY" ||
    asset.type !== "TARGET_SPRITE" || asset.visibility !== "GAME" || asset.provider !== "local-patch" ||
    asset.providerRequestId !== scope.gameId || asset.mimeType !== "image/png" ||
    asset.width !== LOCAL_PATCH_CROP.width || asset.height !== LOCAL_PATCH_CROP.height) return null;
  const pixels = await db.fileBlob.findUnique({ where: { key: asset.storagePath }, select: { data: true } });
  if (!pixels || sha256Bytes(Buffer.from(pixels.data)) !== proof.imageSha256 ||
    !await verifiedDualStage(db, scope.gameId + ":board-wizard", proof.quality, "scene-quality", {
      allowSingle: true, authoredReviewBinding: authoredLocalPatchReviewBinding(proof),
    })) return null;

  const fabricDecision: FinalArtDecision["fabric"] = fabric ? {
    policy: PLAYER_ART_FINAL_FABRIC, originalVerdict: "fail", imageSha256: proof.imageSha256,
    severity: fabric.annotation.severity, width: fabric.width, height: fabric.height,
  } : undefined;
  return { shot, proof, seam, policy, visible, finishOnly, fabric: fabricDecision,
    ...(render ? { renderPenalty: Number(normal.styleMatch === "fail") } : {}),
    faults: new Set(answerFaultRows(normal.faults).map(f => f.where)).size,
    receipt: { ...receipt, verdict: playable, qualityDisposition: disposition } };
}

async function rank(db: Prisma.TransactionClient, scope: FinalArtScope, shots: readonly FinalArtShot[],
  reason: FinalArtDecision["reason"], spareChoiceSha256?: string, allowFabric = false) {
  const policy = (await readPlayerArtReviewPin(db, scope.gameId))?.context;
  if (!isPlayerArtFinalChoice(policy)) return null;
  const game = await db.game.findUnique({ where: { id: scope.gameId }, select: { ownerId: true, deletedAt: true } });
  if (!game?.ownerId || game.deletedAt) return null;
  const render = await timelineRenderFor(db, scope.gameId, scope.hideId);
  const best = async (mode: ChoiceMode) => (await Promise.all(shots.map(shot => rankCandidate(db, scope, shot, game.ownerId!, policy,
    mode, render, spareChoiceSha256)))).flatMap(candidate => candidate ? [candidate] : []).sort(comparePlayerArtCandidates)[0] ?? null;
  const normal = await best(rankingMode(policy, reason));
  if (normal || !allowFabric || reason !== "spare-failed" || shots.length !== 3 || policy !== PLAYER_ART_FINAL_CHOICE_V3) return normal;
  return best(PLAYER_ART_FINAL_FABRIC);
}

function selectionReceipt(winner: NonNullable<Awaited<ReturnType<typeof rank>>>, decision: FinalArtDecision) {
  return JSON.stringify({ ...winner.receipt, playerArtFinalChoice: hash(decision), deliveredBestOf: decision.shots.length });
}

/** Called with the image lifecycle and worker claim fenced, in the same
 * transaction as the ordinary board verdict. Selection buys no new work. */
export async function deliverFinalArt(tx: Prisma.TransactionClient, input: FinalArtScope & { identityAssetId: string },
  row: TargetVariantAsset, reason: FinalArtDecision["reason"], spare?: SpareChoice) {
  const { identityAssetId, ...scope } = input;
  if (scope.sceneVersion !== 12 && scope.sceneVersion !== 13 || row.id !== scope.variantId ||
    row.attempts !== (reason === "spare-failed" ? 3 : 2) ||
    (row.attempts === 3) !== !!spare || spare && (spare.second.rowId !== row.id || spare.second.hideId !== scope.hideId ||
      spare.second.identitySha256 !== scope.identitySha256)) return false;

  if (reason === "spare-unavailable") {
    const { resolveLocalPatchBoardsForGame } = await import("./source-placement-release");
    const placement = await resolveLocalPatchBoardsForGame(tx, scope.gameId, scope.sceneVersion);
    if (!await spareProvenUnavailable(tx, scope.gameId, scope.hideId, placement.spares?.map(entry => entry.release) ?? []))
      return false;
  }
  const attempts: (1 | 2 | 3)[] = row.attempts === 3 ? [1, 2, 3] : [1, 2];
  const retained = new Set<string>(JSON.parse(row.rejectedAssetIdsJson ?? "[]"));
  if (row.assetId) retained.add(row.assetId);
  const shots = (await Promise.all(attempts.map(attempt => readFinalArtShot(tx, scope, attempt))))
    .flatMap(shot => shot && retained.has(shot.assetId) ? [shot] : []);
  const winner = await rank(tx, scope, shots, reason, spare?.choiceSha256, true);
  if (!winner) return false;
  const decision: FinalArtDecision = { ...scope, sceneVersion: scope.sceneVersion, policy: winner.policy, reason,
    attempts: row.attempts as 2 | 3, ...(spare ? { spareChoiceSha256: spare.choiceSha256 } : {}),
    selectedAttempt: winner.shot.attempt, shots: shots.map(shot => ({ attempt: shot.attempt, sha256: hash(shot) })),
    ...(winner.fabric ? { fabric: winner.fabric } : {}) };
  await storeFinalArtDecision(tx, decision);
  const { assetId, rectJson, hitRectJson, headAnchorJson } = winner.shot;
  const judgeJson = selectionReceipt(winner, decision);
  retained.delete(assetId);
  await tx.targetVariantAsset.update({ where: { id: row.id }, data: { status: "GENERATED", lastError: null,
    assetId, rectJson, hitRectJson, headAnchorJson, judgeJson, rejectedAssetIdsJson: JSON.stringify([...retained]) } });
  await tx.targetInstance.update({ where: { id: row.targetInstanceId }, data: { status: "GENERATED", spriteKind: "image", spriteAssetId: assetId } });
  await recordLocalPatchPublicationPolicy(tx, { ...scope, attempts: row.attempts, identityAssetId, assetId,
    imageSha256: winner.proof.imageSha256, geometrySha256: winner.proof.geometrySha256, judgeJson });
  return true;
}

export async function playerArtFinalAttempt(db: Prisma.TransactionClient, binding: LocalPatchPublicationBinding) {
  const decision = await readFinalArtDecision(db, binding);
  if (!decision || decision.attempts !== binding.attempts || decision.hideId !== binding.hideId ||
    decision.identitySha256 !== binding.identitySha256 || decision.sceneVersion !== binding.sceneVersion) return null;
  const { resolveLocalPatchBoardsForGame } = await import("./source-placement-release");
  const placement = await resolveLocalPatchBoardsForGame(db, binding.gameId, binding.sceneVersion);
  const spare = placement.spares?.find(s => s.release.profile.hideId === binding.hideId)?.choice;
  if (spare?.choiceSha256 !== decision.spareChoiceSha256) return null;
  if (decision.reason === "spare-unavailable" &&
    !await spareProvenUnavailable(db, binding.gameId, binding.hideId, placement.spares?.map(entry => entry.release) ?? []))
    return null;
  const shots = (await Promise.all(decision.shots.map(async saved => {
    const shot = await readFinalArtShot(db, binding, saved.attempt);
    return shot && hash(shot) === saved.sha256 ? [shot] : [];
  }))).flat();
  if (shots.length !== decision.shots.length) return null;
  const winner = await rank(db, binding, shots, decision.reason, decision.spareChoiceSha256, !!decision.fabric);
  if (!winner || winner.policy !== decision.policy || winner.shot.attempt !== decision.selectedAttempt || winner.shot.assetId !== binding.assetId ||
    winner.proof.imageSha256 !== binding.imageSha256 || winner.proof.geometrySha256 !== binding.geometrySha256 ||
    !same(winner.fabric, decision.fabric) || selectionReceipt(winner, decision) !== binding.judgeJson) return null;
  return { attempt: decision.selectedAttempt, finalChoice: decision.fabric ? PLAYER_ART_FINAL_FABRIC : rankingMode(decision.policy, decision.reason) };
}

/** A malformed spare render or exhausted structured answer can leave no
 * candidate to rank. Previously reviewed primary pictures are still available.
 * Count only fenced terminal evidence here. An unknown bill stays unknown. */
export async function closedUnusableArtSpare(tx: Prisma.TransactionClient, gameId: string, row: TargetVariantAsset, spare: SpareChoice) {
  const receipt = JSON.parse(row.judgeJson ?? "null");
  if (row.status !== "FAILED" || row.attempts !== 3 || spare.second.rowId !== row.id ||
      receipt?.spareChoiceSha256 !== spare.choiceSha256) return false;
  if (localPatchEvidenceRecovery(row)?.exhausted && receipt.boardReview?.dual?.quality)
    return verifiedClosedSpareReview(tx, gameId, row);
  if (typeof receipt.renderFault !== "string" || receipt.hide !== spare.second.hideId || receipt.boardReview) return false;
  const worldId = gameId + ":board-wizard";
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
  const paid = ledger?.snapshot.requests.find(entry => entry.requestKey === spare.requestKey);
  // Its answer was lost: the charge stays reserved, and the interruption record proves there is no picture to wait for.
  if (ledger && paid?.state === "unknown") return confirmedLaterReservation(tx, gameId, ledger.snapshot, spare.requestKey);
  const kept = await new PrismaRetainedPurchaseStore(tx).get(worldId, spare.requestKey);
  return paid?.state === "settled" && paid.scope === "image" && !paid.conflicts.length && !paid.unknownReasons?.length &&
    kept?.scope === "image" && !!kept.evidence && paid.operationFingerprint === kept.operationFingerprint &&
    sameChargeEvidence(kept.evidence, paid.evidence);
}
