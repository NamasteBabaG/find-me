import type { GenerationJob, Prisma } from "@prisma/client";
import sharp from "sharp";
import { GIZA_FOOTWEAR_AUTHORING, GIZA_FOOTWEAR_AUTHORING_SHA256 } from "../../../content/detectives/giza-footwear-return-v1";
import { TOKYO_SPARE_HIDE } from "../../../content/detectives/tokyo-spare-window-v1";
import { composeGizaFootwearReturn, GIZA_FOOTWEAR_HIDE, GIZA_FOOTWEAR_RETURN, readGizaFootwearRefusal } from "../../domain/generation/giza-footwear-return";
import { PLAYER_ART_FINAL_CHOICE_V3 } from "../../domain/generation/player-art-faults";
import { QA_PLANNER_NO_PATH } from "../../domain/generation/qa-generation-watch";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { auditWorldBudget, getMatchingUnknownContinuationApproval } from "../../domain/generation/world-budget";
import { authoredLocalPatchReturnContract } from "../../domain/scene/local-patch-return-region";
import { sourcePlacementSha256 as digest } from "../../domain/scene/source-placement-release";
import { productionPaidOrder } from "../../domain/spend-policy";
import { propagateWriteConflict, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { DbStorage } from "../../infra/storage/db";
import { env } from "../../lib/env";
import type { Container } from "../container";
import { backgroundRoundOfKey } from "./continuity-background";
import { sha256Bytes as sha } from "./fixed-sprite";
import { gizaFootwearReceipt, readGizaFootwearReceipt, storeGizaFootwearReceipt, type GizaFootwearReceipt } from "./giza-footwear-record";
import { image26EnrollmentOf } from "./image26-enrollment";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { readContinuityStage, qualityStageRaw, readQualityStage, verifiedDualStage, type DualReviewProof } from "./local-patch-dual-evidence";
import { localPatchGeometry } from "./local-patch-geometry";
import { readShippedBoardArt } from "./local-patch-hide";
import { localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { continuationRecorded } from "./local-patch-review-interruption-recovery";
import { readFinalArtShot, type FinalArtScope } from "./player-art-final-receipt";
import { readSettledTargetRaw } from "./single-review-head-evidence";
import { gizaFootwearPrimary, resolveLocalPatchBoardsForGame, selectedSpare } from "./source-placement-release";
import { pinUnstartedTokyoSpareWindow } from "./tokyo-spare-window";
import { verifiedClosedSpareReview } from "./spare-choice";
import { subjectUpgradeOf } from "./subject-enrollment";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";

const sceneVersion = GIZA_FOOTWEAR_AUTHORING.sceneVersion;
const reason = "NO_PATH SPARE_ALREADY_REJECTED " + GIZA_FOOTWEAR_HIDE;
const active = {
  status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1", deletedAt: null, paidAt: { not: null },
  readyAt: null, deliveredAt: null, configJson: null,
} satisfies Prisma.GameWhereInput;
type Hold = Pick<GenerationJob, "id" | "gameId" | "status" | "currentStep" | "lastError" | "updatedAt" | "attempts">;
const enabled = () => env().APP_ENV === "production" && !env().QA_IMAGE26_TRIAL && env().GENERATION_ENABLED === "on";
const same = (a: unknown, b: unknown) => digest(a) === digest(b);
const artKey = (gameId: string, pixelHash: string) => "ast_giza_" + digest([gameId, pixelHash]).slice(0, 24);

export function gizaFootwearHold(job: Pick<Hold, "status" | "currentStep" | "lastError"> | undefined) {
  return job?.status === "FAILED" && job.currentStep === QA_PLANNER_NO_PATH && job.lastError === reason;
}

// Screen the immutable verdict in discovery without loading the paid RAW or
// locking a game. Admission still checks the receipts and pixels in its transaction.
async function primaryRefusal(db: Prisma.TransactionClient, scope: FinalArtScope) {
  const shot = await readFinalArtShot(db, scope, 2);
  if (!shot) return null;
  const old = JSON.parse(shot.judgeJson), proof = old.boardReview?.dual as DualReviewProof | undefined;
  if (old.hide !== GIZA_FOOTWEAR_HIDE || old.wireFault !== null || old.reviewState !== "board-review-complete" ||
      old.qualityDisposition?.state !== "retry" || old.spareChoiceSha256 !== undefined ||
      proof?.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION || proof.sceneVersion !== sceneVersion || proof.hideId !== scope.hideId ||
      proof.imageSha256 !== old.judgedSha256 || proof.identitySha256 !== scope.identitySha256 ||
      proof.geometrySha256 !== old.geometrySha256 || localPatchPublicationGeometryHash(shot) !== proof.geometrySha256 ||
      !proof.continuity || !proof.subject || proof.subject.failedChecks?.length || proof.subject.collectionRefusal ||
      proof.quality.playerArtContext !== PLAYER_ART_FINAL_CHOICE_V3 || readSingleVisualReview(proof.quality.raw)?.doubt !== false) return null;
  const quality = readQualityStage(proof.quality, scope.hideId, sceneVersion);
  const anatomy = readContinuityStage(proof.continuity, scope.hideId, proof.version, proof.quality);
  const located = readGizaFootwearRefusal(qualityStageRaw(proof.quality), anatomy);
  if (!quality || quality.verdict !== "fail" || !located || quality.contradicted.length || quality.downgraded.length ||
      quality.unclassified.some(fault => !located.locatedBoundary.includes(fault))) return null;
  return { shot, old, proof, continuity: proof.continuity, subject: proof.subject };
}

async function verifiedPrimary(db: Prisma.TransactionClient, scope: FinalArtScope, ownerId: string) {
  const refusal = await primaryRefusal(db, scope);
  if (!refusal) return null;
  const { shot, old, proof, continuity, subject } = refusal;
  const options = { allowSingle: true, authoredReviewBinding: authoredLocalPatchReviewBinding(proof) };
  const worldId = scope.gameId + ":board-wizard";
  const [q, anatomyBill, subjectBill] = await Promise.all([
    verifiedDualStage(db, worldId, proof.quality, "scene-quality", options),
    verifiedDualStage(db, worldId, continuity, "head-continuity", options),
    verifiedDualStage(db, worldId, subject, "scene-quality", options),
  ]);
  if (!q || !anatomyBill?.bytes.equals(q.bytes) || !subjectBill?.bytes.equals(q.bytes)) return null;
  const identity = await subjectUpgradeOf(db, scope.gameId);
  if (!identity || identity.ownerId !== ownerId || identity.identitySha256 !== scope.identitySha256 ||
      !await (await import("./local-patch-dual-publication")).allowedDualSubject(db, worldId, identity, proof, {
        ...scope, attempts: 2, identityAssetId: identity.identityAssetId, assetId: shot.assetId, imageSha256: proof.imageSha256,
        geometrySha256: proof.geometrySha256, judgeJson: shot.judgeJson,
      }, true, true)) return null;
  const asset = await db.asset.findUnique({ where: { id: shot.assetId } });
  if (!asset || asset.ownerId !== ownerId || asset.providerRequestId !== scope.gameId || asset.provider !== "local-patch" ||
      asset.type !== "TARGET_SPRITE" || asset.visibility !== "GAME" || asset.status !== "READY" || asset.deletedAt ||
      asset.mimeType !== "image/png" || asset.width !== 512 || asset.height !== 768) return null;
  return { shot, old, proof, asset, identity };
}

function historicalPrimary(context: Awaited<ReturnType<typeof resolveLocalPatchBoardsForGame>>) {
  const primary = gizaFootwearPrimary(context);
  return primary && same(primary.entry.effective.returnRect, GIZA_FOOTWEAR_AUTHORING.parentReturn) ? primary : null;
}

async function calculate(db: Prisma.TransactionClient, scope: FinalArtScope, ownerId: string,
  context: Awaited<ReturnType<typeof resolveLocalPatchBoardsForGame>>, beforePng?: Buffer) {
  const primary = historicalPrimary(context);
  const hide = primary?.board.hides.find(h => h.id === scope.hideId);
  const source = primary?.entry.source;
  const baseline = primary && hide && source ? await verifiedPrimary(db, scope, ownerId) : null;
  if (!baseline || !primary || !hide || !source || !context.manifestSha256) return null;
  const manifestSha256 = primary.manifestSha256;
  const author = authoredLocalPatchReturnContract({ contentVersion: sceneVersion, boardId: primary.board.board,
    hideId: scope.hideId, source, crop: primary.entry.effective.crop, child: primary.entry.effective.child,
    authored: primary.entry.effective.returnRect, sourcePlacement: { manifestSha256, basePlacementSha256: primary.entry.basePlacementSha256 } });
  const before = beforePng ?? await readShippedBoardArt(primary.board.art, source.sha256);
  if (!same(author, baseline.old.authoredReturn) || primary.body.sourceSha256 !== source.sha256 ||
      sha(before) !== baseline.old.sourceBodyComposition?.sourcePngSha256) return null;
  const { kept, normalized, wire } = await readSettledTargetRaw(db, scope.gameId, scope.hideId + ":" + hide.pose + ":render:2");
  const head = baseline.proof.quality.headEvidence;
  if (!head || head.sourceRequestKey !== kept.requestKey || head.sourceFingerprint !== kept.operationFingerprint ||
      head.sourcePayloadSha256 !== kept.payloadSha256 || head.normalizedRawSha256 !== sha(normalized) ||
      !same(wire.authoredReturn, author) || !same(wire.sourceBodyBirth, baseline.old.sourceBodyBirth)) return null;
  const shipping = await new DbStorage(db).get(baseline.asset.storagePath);
  if (sha(shipping) !== baseline.proof.imageSha256) return null;
  const pixels = (image: Buffer) => sharp(image).ensureAlpha().raw().toBuffer();
  const [sourcePixels, shippingPixels, rawPixels] = await Promise.all([
    sharp(before).extract(primary.entry.effective.crop).ensureAlpha().raw().toBuffer(), pixels(shipping), pixels(normalized),
  ]);
  const composed = composeGizaFootwearReturn(sourcePixels, shippingPixels, rawPixels);
  if (!composed.changed) return null;
  const png = await sharp(composed.pixels, { raw: { width: 512, height: 768, channels: 4 } }).png().toBuffer();
  const measured = await localPatchGeometry({ hide, boardPng: before, board: source, patchPng: png, contentVersion: sceneVersion,
    gizaFootwear: true });
  const geometry = { rectJson: JSON.stringify(measured.geometry.rect), hitRectJson: JSON.stringify(measured.geometry.hitRect),
    headAnchorJson: JSON.stringify(measured.geometry.anchor) };
  return { ...baseline, png, author, hide, geometry, measured, rawSha256: sha(normalized), sourceArtSha256: source.sha256,
    sourcePurchaseSha256: kept.payloadSha256 };
}

async function usableCapacity(db: Prisma.TransactionClient, gameId: string, gizaId: string) {
  const worldId = gameId + ":board-wizard";
  const stored = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (!stored || await worldCeilingMicroUsdOf(db, gameId) !== 6_000_000) return false;
  const budget = auditWorldBudget(stored.snapshot, 6_000_000);
  if (budget.pendingRequestKeys.length || budget.overCapMicroUsd || budget.conflictRequestKeys.length ||
      budget.overrunRequestKeys.length || budget.remainingMicroUsd <= 0) return false;
  for (const key of budget.unknownRequestKeys) {
    const round = await backgroundRoundOfKey(db, gameId, worldId, key);
    const continuation = getMatchingUnknownContinuationApproval(stored.snapshot, key);
    if (!round || round.intent.binding.variantId === gizaId ||
        continuation?.version !== "world-automatic-review-recovery/v5" ||
        !await continuationRecorded({ db: db as Container["db"] }, gameId, continuation)) return false;
    const closed = await db.targetVariantAsset.findFirst({ where: { id: round.intent.binding.variantId,
      variant: "A", status: { in: ["APPROVED", "GENERATED"] }, targetInstance: { gameScene: { gameId } } },
      select: { judgeJson: true } });
    const approved = JSON.parse(closed?.judgeJson ?? "null");
    if (approved?.hide !== round.intent.binding.hideId || approved?.reviewState !== "board-review-complete" ||
        approved.qualityDisposition?.state !== "acceptable") return false;
  }
  return true;
}

export async function scheduledGizaFootwearGames(c: Container): Promise<string[]> {
  if (!enabled() || c.storage.id !== "db") return [];
  const jobs = await c.db.generationJob.findMany({ where: { game: active, status: "FAILED", currentStep: QA_PLANNER_NO_PATH,
    lastError: reason }, select: { gameId: true } });
  const matches = await Promise.allSettled(jobs.map(async ({ gameId }) => {
    const context = await resolveLocalPatchBoardsForGame(c.db, gameId, sceneVersion);
    const spare = context.spares?.find(item => item.release.profile.hideId === GIZA_FOOTWEAR_HIDE && !item.restoredPrimary)?.choice;
    if (!spare || !historicalPrimary(context)) return null;
    const scope = { gameId, variantId: spare.second.rowId, hideId: GIZA_FOOTWEAR_HIDE, sceneVersion,
      identitySha256: spare.second.identitySha256 };
    return await primaryRefusal(c.db, scope) && await usableCapacity(c.db, gameId, scope.variantId) ? gameId : null;
  }));
  return matches.flatMap(result => result.status === "fulfilled" && result.value ? [result.value] : []);
}

/** Attach one derived candidate, returning the exact hold to ordinary review.
 * No new image or review is bought by maintenance. */
export async function resumeGizaFootwear(c: Container, hold: Hold, deadlineAt: number): Promise<boolean> {
  if (!enabled() || c.storage.id !== "db" || !gizaFootwearHold(hold) || deadlineAt - Date.now() < 20_000) return false;
  const { gameId, id, status, currentStep, lastError, updatedAt, attempts } = hold;
  if (id !== "job_" + gameId) return false;
  const observed = { gameId, id, status, currentStep, lastError, updatedAt, attempts };
  return withTransactionRetry(c.db, async tx => {
    const game = await tx.game.findFirst({ where: { id: gameId, ...active }, select: { ownerId: true, updatedAt: true,
      childProfile: { select: { deletedAt: true, ownerId: true, identityAssetId: true } }, orders: { include: { events: true } } } });
    if (!game?.ownerId || game.childProfile?.deletedAt !== null || game.childProfile.ownerId !== game.ownerId ||
        !productionPaidOrder(game.orders, game.ownerId) || (await image26EnrollmentOf(tx, gameId))?.authority.kind !== "production") return false;
    const lock = await tx.game.updateMany({ where: { id: gameId, ...active, updatedAt: game.updatedAt }, data: { updatedAt: game.updatedAt } });
    if (lock.count !== 1 || !await tx.generationJob.findFirst({ where: observed, select: { id: true } })) return false;
    const context = await resolveLocalPatchBoardsForGame(tx, gameId, sceneVersion);
    const spare = context.spares?.find(item => item.release.profile.hideId === GIZA_FOOTWEAR_HIDE && !item.restoredPrimary)?.choice;
    if (!spare || await readGizaFootwearReceipt(tx, { gameId, variantId: spare.second.rowId })) return false;
    const row = await tx.targetVariantAsset.findFirst({ where: { id: spare.second.rowId, status: "FAILED", attempts: 3,
      variant: "A", targetInstance: { gameScene: { gameId, sceneVersion, sceneSlug: "giza" } } },
      include: { targetInstance: { select: { gameSceneId: true } } } });
    const spent = JSON.parse(row?.judgeJson ?? "null"), rejected: unknown = JSON.parse(row?.rejectedAssetIdsJson ?? "[]");
    if (!row?.assetId || !Array.isArray(rejected) || !rejected.every(id => typeof id === "string") ||
        spent?.hide !== GIZA_FOOTWEAR_HIDE || spent.spareChoiceSha256 !== spare.choiceSha256 ||
        spent.qualityDisposition?.state !== "retry" || !await verifiedClosedSpareReview(tx, gameId, row) ||
        !await usableCapacity(tx, gameId, row.id)) return false;
    const scope = { gameId, variantId: row.id, hideId: GIZA_FOOTWEAR_HIDE, sceneVersion, identitySha256: spare.second.identitySha256 };
    const image = await calculate(tx, scope, game.ownerId, context);
    if (!image || !rejected.includes(image.shot.assetId) || game.childProfile.identityAssetId !== image.identity.identityAssetId) return false;
    const tokyo = selectedSpare(context, TOKYO_SPARE_HIDE);
    if (tokyo?.choice && await pinUnstartedTokyoSpareWindow(tx, { gameId, ownerId: game.ownerId,
      identitySha256: scope.identitySha256, selected: tokyo.release, choice: tokyo.choice })) {
      const projected = selectedSpare(await resolveLocalPatchBoardsForGame(tx, gameId, sceneVersion), TOKYO_SPARE_HIDE);
      if (!projected?.projected) throw Error("TOKYO_SPARE_WINDOW: wake did not resolve its corrected placement");
    }
    const newImageSha256 = sha(image.png), assetId = artKey(gameId, newImageSha256);
    const proof: GizaFootwearReceipt = {
      policy: GIZA_FOOTWEAR_RETURN, authoritySha256: GIZA_FOOTWEAR_AUTHORING_SHA256, gameId, variantId: row.id,
      hideId: GIZA_FOOTWEAR_HIDE, sourceAttempt: 2, attempts: 3, spareChoiceSha256: spare.choiceSha256,
      oldShotSha256: digest(image.shot), sourceArtSha256: image.sourceArtSha256, sourceRawSha256: image.rawSha256,
      sourcePurchaseSha256: image.sourcePurchaseSha256, oldImageSha256: image.proof.imageSha256, newImageSha256,
      geometrySha256: localPatchPublicationGeometryHash(image.geometry), identitySha256: scope.identitySha256, assetId,
    };
    const storagePath = "game/" + assetId + ".png";
    await storeGizaFootwearReceipt(tx, proof);
    await tx.asset.create({ data: { id: assetId, ownerId: game.ownerId, type: "TARGET_SPRITE", visibility: "GAME",
      status: "READY", storagePath, mimeType: "image/png", width: 512, height: 768, bytes: image.png.length, costCents: 0,
      provider: "local-patch", providerRequestId: gameId } });
    await new DbStorage(tx).put(storagePath, image.png, "image/png");
    const pending = {
      hide: GIZA_FOOTWEAR_HIDE, pose: image.hide.pose, wireFault: null, renderFault: null, verdict: null,
      reviewState: "pending-board-review", compositionVersion: image.old.compositionVersion,
      authoredReturn: image.author, gizaFootwearReturn: proof, judgedSha256: newImageSha256, geometrySha256: proof.geometrySha256,
      headPolicyVersion: image.old.headPolicyVersion, geometryBasis: image.measured.basis,
      measuredFraction: Number(image.measured.measuredFraction.toFixed(4)),
    };
    await tx.targetVariantAsset.update({ where: { id: row.id }, data: {
      status: "GENERATED", assetId, ...image.geometry, lastError: null, judgeJson: JSON.stringify(pending),
      rejectedAssetIdsJson: JSON.stringify([...new Set([...rejected, row.assetId])]),
    } });
    await tx.targetInstance.update({ where: { id: row.targetInstanceId }, data: { status: "GENERATED", spriteKind: "image", spriteAssetId: assetId } });
    await tx.gameScene.update({ where: { id: row.targetInstance.gameSceneId }, data: { generationStatus: "NEEDS_REGENERATION" } });
    if ((await tx.generationJob.updateMany({ where: observed, data: {
      status: "QUEUED", currentStep: "local-patch", lastError: null, nextEligibleAt: null,
    } })).count !== 1) throw Error("Giza footwear hold changed");
    return true;
  }, { timeout: Math.min(45_000, deadlineAt - Date.now() - 5_000) }, { deadlineAt });
}

/** Publication always reproduces the exact new pixels and tap geometry.
 * Eligibility and provenance do not transfer the old visual verdict. */
export async function gizaFootwearMatches(db: Prisma.TransactionClient, gameId: string, receipt: Record<string, unknown>, beforePng?: Buffer) {
  try {
    const p = gizaFootwearReceipt.safeParse(receipt.gizaFootwearReturn);
    if (!p.success || p.data.gameId !== gameId || p.data.newImageSha256 !== receipt.judgedSha256 ||
        p.data.geometrySha256 !== receipt.geometrySha256 || receipt.hide !== GIZA_FOOTWEAR_HIDE) return false;
    const proof = p.data, saved = await readGizaFootwearReceipt(db, proof), row = await db.targetVariantAsset.findUnique({
      where: { id: proof.variantId }, include: { targetInstance: { include: { gameScene: { select: { gameId: true, sceneVersion: true } } } } },
    });
    if (!saved || !same(saved, proof) || row?.assetId !== proof.assetId || row.attempts !== 3 ||
        row.targetInstance.gameScene.gameId !== gameId || row.targetInstance.gameScene.sceneVersion !== sceneVersion ||
        localPatchPublicationGeometryHash(row) !== proof.geometrySha256 || !same(JSON.parse(row.judgeJson ?? "null"), receipt)) return false;
    const context = await resolveLocalPatchBoardsForGame(db, gameId, sceneVersion);
    const spare = context.spares?.find(item => item.release.profile.hideId === GIZA_FOOTWEAR_HIDE && item.restoredPrimary)?.choice;
    const game = await db.game.findUnique({ where: { id: gameId }, select: { ownerId: true, deletedAt: true } });
    if (!game?.ownerId || game.deletedAt || spare?.choiceSha256 !== proof.spareChoiceSha256) return false;
    const image = await calculate(db, { ...proof, sceneVersion }, game.ownerId, context, beforePng);
    const asset = await db.asset.findUnique({ where: { id: proof.assetId } });
    return !!image && same(image.author, receipt.authoredReturn) && digest(image.shot) === proof.oldShotSha256 &&
      image.sourceArtSha256 === proof.sourceArtSha256 && image.rawSha256 === proof.sourceRawSha256 &&
      image.sourcePurchaseSha256 === proof.sourcePurchaseSha256 && image.proof.imageSha256 === proof.oldImageSha256 &&
      localPatchPublicationGeometryHash(image.geometry) === proof.geometrySha256 && sha(image.png) === proof.newImageSha256 &&
      artKey(gameId, proof.newImageSha256) === proof.assetId && !!asset && asset.ownerId === game.ownerId && !asset.deletedAt &&
      asset.status === "READY" && asset.providerRequestId === gameId && asset.provider === "local-patch" &&
      asset.type === "TARGET_SPRITE" && asset.visibility === "GAME" &&
      (await new DbStorage(db).get(asset.storagePath)).equals(image.png);
  } catch (error) { propagateWriteConflict(error); return false; }
}
