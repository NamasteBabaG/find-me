import type { Prisma, TargetVariantAsset } from "@prisma/client";
import { z } from "zod";
import { localPatchContinuityPersonDisposition, localPatchRuntimeContinuityVerdict } from "../../domain/scene/local-patch-body-continuity";
import { LOCAL_PATCH_CROP } from "../../domain/scene/local-patch-hides";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { assessOwnerArt, OWNER_ART_OPEN } from "../../domain/generation/owner-art-open";
import { targetHeadReturnDecision } from "../../domain/generation/target-head-return";
import { isStructuredMediumPolicy } from "../../domain/generation/visual-review-policy";
import { sunburstPaintRequiredCapacity } from "../../domain/generation/sunburst-painter";
import { productionPaidOrder } from "../../domain/spend-policy";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { hasIllustratedPlayerArtFace, PLAYER_ART_FINAL_CHOICE_V3, usesPlayerArtDetails } from "../../domain/generation/player-art-faults";
import { NO_LOCAL_PATCH_STALL } from "../../domain/generation/local-patch-stall";
import { QA_PLANNER_NO_PATH } from "../../domain/generation/qa-generation-watch";
import { env } from "../../lib/env";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import type { Container } from "../container";
import { readPlayerArtReviewPin } from "./identity-source-release";
import { image26EnrollmentOf } from "./image26-enrollment";
import { image26Runtime, productionAuthorityLive } from "./image26-financial";
import { image26PublicationAllowed } from "./image26-publication";
import { qaTrialStopped } from "./qa-trial-stop";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { identityRevisionPending } from "./identity-source-revision-state";
import { subjectUpgradeOf } from "./subject-enrollment";
import { allowedDualSubject } from "./local-patch-dual-publication";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { qualityStageRaw, qualityStageReader, readContinuityStage, readQualityStage,
  readSourceNeighborQualityStage, structuredStageComplete, subjectStageRaw, verifiedDualStage, visualStageReadable, type DualReviewProof } from "./local-patch-dual-evidence";
import { answerFaultRows, INTEGRATED_REQUIRED_CHECKS, JUDGE_CHECKS, localPatchQualityDisposition, parseLocalPatchVerdict } from "./local-patch-judge";
import { localPatchPublicationGeometryHash, recordLocalPatchPublicationPolicy, type LocalPatchPublicationBinding } from "./local-patch-publication-policy";
import { readFinalArtShot, readOwnerArtShot, type FinalArtScope, type OwnerArtShot } from "./player-art-final-receipt";
import { sha256Bytes } from "./fixed-sprite";
import { OWNER_ART_ACTION, OWNER_ART_LIFETIME_MS, OWNER_ART_STEP, ownerArtCheckpoint, ownerArtId,
  claimOwnerArtRequestAttempt, grantOwnerArtRetry, OWNER_ART_MAX_ATTEMPTS, ownerArtIsPending, reopenOwnerArtRequest, ownerArtProof, ownerArtRecord, ownerArtTokenMatches, parseOwnerArtAudit, parseOwnerArtToken,
  storeOwnerArtRequest, updateOwnerArtRequest, verifyOwnerArtToken, type OwnerArtAction, type OwnerArtCandidate, type OwnerArtChoice } from "./owner-art-choice-record";

type Db = Prisma.TransactionClient;
type OwnerOperation = FinalArtScope & { sceneVersion: 12 | 13 };
type OwnerTarget = Omit<OwnerOperation, "identitySha256">;
const visualFinish = new Set<string>(["styleMatch", "lightingMatch"]);
const png = Buffer.from("89504e470d0a1a0a", "hex");
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Mail approval only resolves visual finish. It cannot manufacture a missing
 * review or waive a face, body, visibility, placement or continuity decision. */
export function readOwnerArtQualityStage(proof: Pick<DualReviewProof, "quality" | "continuity" | "version">, hideId: string, version: number) {
  const stage = proof.quality, anatomy = proof.continuity;
  if (stage.playerArtContext !== PLAYER_ART_FINAL_CHOICE_V3 || !hasIllustratedPlayerArtFace(qualityStageRaw(stage), hideId) ||
      readSingleVisualReview(stage.raw)?.doubt !== false || anatomy?.playerArtContext !== stage.playerArtContext ||
      anatomy.requestKey !== stage.requestKey || anatomy.fingerprint !== stage.fingerprint || anatomy.raw !== stage.raw) return null;
  const continuity = readContinuityStage(anatomy, hideId, proof.version, stage);
  if (!continuity || localPatchRuntimeContinuityVerdict(continuity).disposition !== "pass") return null;
  const reviewed = readQualityStage(stage, hideId, version, true, true) ?? readQualityStage(stage, hideId, version);
  if (!reviewed || reviewed.downgraded.length || reviewed.contradicted.length || reviewed.unclassified.length) return null;
  if (reviewed.verdict === "pass") return reviewed;
  const faults = answerFaultRows(reviewed.faults);
  const checks = reviewed as Record<string, unknown>;
  if (!faults.length || faults.some(f => !visualFinish.has(f.check)) ||
      INTEGRATED_REQUIRED_CHECKS.some(check => !visualFinish.has(check) && checks[check] !== "pass")) return null;
  const wire = Object.fromEntries(Object.entries(reviewed).filter(([key]) =>
    !["claimedVerdict", "verdictOverridden", "downgraded", "contradicted", "unclassified"].includes(key)));
  const approved = parseLocalPatchVerdict({ ...wire, styleMatch: "pass", lightingMatch: "pass",
    faults: [], verdict: "pass", reason: "Owner reviewed the visual finish." }, version, qualityStageReader(stage) ?? undefined);
  return localPatchQualityDisposition(approved, version, { hideId }).state === "acceptable" ? approved : null;
}

/** Under the open rule the owner may approve anything the review doubted. Only
 * a wrong child, a lost or photographic face, a broken body or an answer that
 * is not wholly about this picture stays closed (owner-art-open.ts). */
export function readOpenOwnerArt(proof: Pick<DualReviewProof, "quality" | "continuity" | "version"> & { subject?: DualReviewProof["subject"] | DualReviewProof["quality"] },
    hideId: string, version: number, ageYears?: number) {
  const stage = proof.quality, { continuity: anatomy, subject } = proof;
  if (stage.playerArtContext !== PLAYER_ART_FINAL_CHOICE_V3 || !isStructuredMediumPolicy(stage.policy) || !visualStageReadable(stage) ||
      !structuredStageComplete(stage, hideId) || !subject || anatomy?.playerArtContext !== stage.playerArtContext ||
      [anatomy, subject].some(role => role.requestKey !== stage.requestKey || role.fingerprint !== stage.fingerprint || role.raw !== stage.raw)) return null;
  const continuity = readContinuityStage(anatomy, hideId, proof.version, stage);
  const neighbors = readSourceNeighborQualityStage(stage);
  const assessment = assessOwnerArt({ hideId, ageYears, quality: qualityStageRaw(stage, true),
    subject: subjectStageRaw({ ...stage, ...stage.subjectBundle, combined: stage.subjectBundle!.version }, true),
    people: continuity?.ok ? continuity.people.map(person => ({ role: person.role,
      disposition: localPatchContinuityPersonDisposition(person, continuity.crowd) })) : null,
    doubt: readSingleVisualReview(stage.raw)?.doubt !== false,
    repeatedLook: "collectionRefusal" in subject && subject.collectionRefusal !== undefined,
    neighboursPreserved: !neighbors || neighbors.ok && neighbors.sourceNeighbors.disposition === "pass",
    headWhole: targetHeadReturnDecision(stage.raw, stage.headEvidence).disposition === "pass" });
  if (!assessment.approvable) return null;
  const pass = { status: "pass", observation: "The owner looked at this edge and approved the picture." };
  const quality = parseLocalPatchVerdict({ ...Object.fromEntries(JUDGE_CHECKS.map(check => [check, "pass"])),
    ...Object.fromEntries(INTEGRATED_REQUIRED_CHECKS.map(check => [check, "pass"])),
    integrationEvidence: { style: "The owner looked at the picture.", lighting: "The owner looked at the picture.", neighbors: "The owner looked at the picture." },
    boundaryIntegrity: { left: pass, top: pass, right: pass, bottom: pass },
    faults: [], verdict: "pass", reason: "The owner looked at the picture and approved it." }, version, qualityStageReader(stage) ?? undefined);
  return quality && localPatchQualityDisposition(quality, version, { hideId }).state === "acceptable"
    ? { quality, reason: assessment.concerns[0] ?? "unsure" as const } : null;
}

/** A single configured operator and explicit recipient scope. No fallback to
 * customer mail, a list of admins, or a mock provider that logs the pictures. */
export function ownerArtSettings(c: Container) {
  const settings = env();
  const to = settings.GENERATION_RECOVERY_OWNER_EMAIL?.trim().toLowerCase();
  const secret = settings.SESSION_SECRET;
  if (settings.LOCAL_PATCH_OWNER_ART_CHOICE === "off" || !z.email().safeParse(to).success ||
      !to || !secret || secret.length < 32 || c.email?.id !== "resend" ||
      !(c.alertEmails ?? []).some(address => address.trim().toLowerCase() === to)) return null;
  return { to, secret, recipientSha256: hash(to), ...(settings.LOCAL_PATCH_OWNER_ART_CHOICE === "v2" ? { open: OWNER_ART_OPEN } : {}) };
}

export async function ownerArtGame(c: Container, db: Db, scope: OwnerTarget & { identitySha256?: string }) {
  const artContext = (await readPlayerArtReviewPin(db, scope.gameId))?.context;
  if (!usesPlayerArtDetails(artContext) || await identityRevisionPending(db, scope.gameId)) return null;
  const game = await db.game.findUnique({ where: { id: scope.gameId }, include: {
    childProfile: true, orders: { include: { events: true } },
  } });
  if (!game?.ownerId || game.styleVersion !== "local-patch-world-v1" || game.status !== "TARGETS_GENERATING" ||
      !game.paidAt || game.deletedAt || game.readyAt || game.configJson || !game.childProfile?.identityAssetId ||
      game.childProfile.deletedAt || game.childProfile.ownerId !== game.ownerId) return null;
  const identity = await subjectUpgradeOf(db, scope.gameId);
  if (!identity || identity.ownerId !== game.ownerId || identity.identityAssetId !== game.childProfile.identityAssetId ||
      scope.identitySha256 !== undefined && identity.identitySha256 !== scope.identitySha256) return null;
  const enrollment = await image26EnrollmentOf(db, scope.gameId);
  if (!enrollment || enrollment.version !== scope.sceneVersion) return null;
  if (enrollment.authority.kind === "production") {
    if (!productionAuthorityLive(enrollment, image26Runtime(c)) || !productionPaidOrder(game.orders, game.ownerId)) return null;
  } else if (await qaTrialStopped(db, enrollment.trial, scope.gameId) ||
      !await image26PublicationAllowed(c, db, scope.gameId, { kind: "publish", ownerId: game.ownerId })) return null;
  return { ...game, ownerId: game.ownerId, identity, artContext, trial: enrollment.trial };
}

export async function ownerArtBytes(db: Db, gameId: string, ownerId: string, selected: OwnerArtCandidate) {
  const asset = await db.asset.findUnique({ where: { id: selected.assetId } });
  if (!asset || asset.ownerId !== ownerId || asset.status !== "READY" || asset.deletedAt ||
      asset.visibility !== "GAME" || asset.type !== "TARGET_SPRITE" || asset.provider !== "local-patch" ||
      asset.providerRequestId !== gameId || asset.mimeType !== "image/png" ||
      asset.width !== LOCAL_PATCH_CROP.width || asset.height !== LOCAL_PATCH_CROP.height) return null;
  const shot = await db.fileBlob.findUnique({ where: { key: asset.storagePath }, select: { data: true } });
  if (!shot || shot.data.length > 4_000_000) return null;
  const bytes = Buffer.from(shot.data);
  return bytes.subarray(0, png.length).equals(png) && sha256Bytes(bytes) === selected.imageSha256 ? bytes : null;
}

function selectedReceipt(shot: OwnerArtShot, choice: OwnerArtChoice, quality: NonNullable<ReturnType<typeof readOwnerArtQualityStage>>) {
  return JSON.stringify({ ...JSON.parse(shot.judgeJson), verdict: quality,
    qualityDisposition: localPatchQualityDisposition(quality, choice.sceneVersion, { hideId: choice.hideId }),
    ownerArtChoice: ownerArtProof(choice) });
}

export async function verifiedOwnerArtCandidate(db: Db, scope: OwnerOperation, game: NonNullable<Awaited<ReturnType<typeof ownerArtGame>>>,
    shot: OwnerArtShot, spareChoiceSha256?: string, open = false) {
  if (game.artContext !== PLAYER_ART_FINAL_CHOICE_V3) return null;
  const receipt = JSON.parse(shot.judgeJson);
  const proof = receipt?.boardReview?.dual as DualReviewProof | undefined;
  if (!proof?.quality || !proof.continuity || !proof.subject || proof.single !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION ||
      receipt.wireFault !== null || receipt.renderFault || receipt.reviewState !== "board-review-complete" ||
      !["retry", ...(open ? ["unresolved"] : [])].includes(receipt.qualityDisposition?.state) || proof.hideId !== scope.hideId ||
      proof.identitySha256 !== scope.identitySha256 || proof.imageSha256 !== receipt.judgedSha256 ||
      receipt.geometrySha256 !== proof.geometrySha256 || proof.geometrySha256 !== localPatchPublicationGeometryHash(shot) ||
      receipt.spareChoiceSha256 !== (shot.attempt >= 3 ? spareChoiceSha256 : undefined) ||
      ![proof.subject, proof.continuity].every(p => p.requestKey === proof.quality.requestKey &&
        p.fingerprint === proof.quality.fingerprint && p.raw === proof.quality.raw)) return null;
  const offered = open ? readOpenOwnerArt(proof, scope.hideId, scope.sceneVersion, game.identity.ageYears) : null;
  const quality = open ? offered?.quality : readOwnerArtQualityStage(proof, scope.hideId, scope.sceneVersion);
  if (!quality || !await allowedDualSubject(db, scope.gameId + ":board-wizard", game.identity, proof, {
    ...scope, attempts: shot.attempt, imageSha256: proof.imageSha256, geometrySha256: proof.geometrySha256,
    assetId: shot.assetId, identityAssetId: game.identity.identityAssetId, judgeJson: shot.judgeJson,
  }, true, true, shot.attempt >= 3 ? undefined : spareChoiceSha256, open) || !await verifiedDualStage(db, scope.gameId + ":board-wizard", proof.quality, "scene-quality", {
    allowLean: true, allowSingle: true, authoredReviewBinding: authoredLocalPatchReviewBinding(proof),
  })) return null;
  const verdict = readQualityStage(proof.quality, scope.hideId, scope.sceneVersion);
  const checks = new Set(answerFaultRows(verdict?.faults ?? []).map(fault => fault.check));
  const reason = offered ? offered.reason : checks.size === 1 && checks.has("styleMatch") ? "style"
    : checks.size === 1 && checks.has("lightingMatch") ? "lighting" : "composition";
  const candidate: OwnerArtCandidate = { attempt: shot.attempt, assetId: shot.assetId, imageSha256: proof.imageSha256,
    geometrySha256: proof.geometrySha256, shotSha256: hash(shot), reason };
  const bytes = await ownerArtBytes(db, scope.gameId, game.ownerId, candidate);
  return bytes ? { candidate, quality, bytes } : null;
}

/** A game asked under the open rule keeps every reviewed painting for its owner. */
export const shotFor = (db: Db, choice: Pick<OwnerArtChoice, "gameId" | "variantId" | "open">, attempt: number): Promise<OwnerArtShot | null> =>
  choice.open ? readOwnerArtShot(db, choice, attempt) : readFinalArtShot(db, choice, attempt as 1 | 2 | 3);

/** Called only after the planner has exhausted the applicable primary/spare
 * path. Persist the immutable list before the worker lets go of its claim. */
type StoppedArt = Pick<TargetVariantAsset, "id" | "attempts" | "status" | "assetId" | "judgeJson" | "rejectedAssetIdsJson">;
const OWNER_ART_PREPARE_MS = 15_000;
export async function requestOwnerArtChoice(c: Container, scope: OwnerTarget, stopped: StoppedArt,
    fence: (tx: Db) => Promise<void>, spareChoiceSha256?: string, deadlineAt = Infinity) {
  const config = ownerArtSettings(c);
  if (!config || stopped.status !== "FAILED" || !Number.isSafeInteger(stopped.attempts) ||
      stopped.attempts < 0 || stopped.attempts > (config.open ? OWNER_ART_MAX_ATTEMPTS : 3) ||
      spareChoiceSha256 && (config.open ? stopped.attempts < 3 : stopped.attempts !== 3)) return "ineligible" as const;
  if (deadlineAt - Date.now() <= OWNER_ART_PREPARE_MS) return "short-slice" as const;
  const checkpoint = ownerArtCheckpoint(stopped);
  const claim = await withTransactionRetry(c.db, async tx => {
    await fence(tx);
    const current = await tx.targetVariantAsset.findUnique({ where: { id: scope.variantId } });
    if (!current || ownerArtCheckpoint(current) !== checkpoint) return "ineligible" as const;
    const existing = await ownerArtRecord(tx, ownerArtId(scope));
    if (existing && ownerArtIsPending(existing.choice) && existing.choice.stoppedShotSha256 === checkpoint) return "queued" as const;
    // Under the open rule a hide that is refused again is asked about again. Only a stop is final.
    if (existing && (!config.open || !existing.choice.open || existing.choice.decision?.action === "stop")) return "ineligible" as const;
    if (deadlineAt - Date.now() <= OWNER_ART_PREPARE_MS) return "short-slice" as const;
    return claimOwnerArtRequestAttempt(tx, scope, checkpoint, Date.now());
  }).then(state => state === "exhausted" && config.open
    // Building the evidence kept failing. The owner is still asked, without a picture, rather than the world stopping.
    ? "unreadable" as const : state).catch(() => {
    // The database wrapper already retries transient contention. Without a
    // durable claim, do not schedule another uncounted turn for this request.
    console.warn("[owner-art-choice] cannot secure a request claim");
    return "exhausted" as const;
  });
  if (claim !== "claimed" && claim !== "unreadable") return claim;
  return prepareOwnerArtChoice(c, scope, stopped, checkpoint, config, fence, spareChoiceSha256, claim === "claimed").catch(() => {
    // The claim is already durable, so the next turn must count this attempt.
    console.warn("[owner-art-choice] claimed request needs another attempt");
    return "deferred" as const;
  });
}

async function prepareOwnerArtChoice(c: Container, target: OwnerTarget, stopped: StoppedArt, checkpoint: string,
    { recipientSha256, open }: Pick<NonNullable<ReturnType<typeof ownerArtSettings>>, "recipientSha256" | "open">, fence: (tx: Db) => Promise<void>, spareChoiceSha256?: string, readable = true) {
  const game = await ownerArtGame(c, c.db, target);
  if (!game) return "ineligible" as const;
  const scope = { ...target, identitySha256: game.identity.identitySha256 };
  const row = await c.db.targetVariantAsset.findUnique({ where: { id: stopped.id } });
  if (!row || row.id !== scope.variantId || ownerArtCheckpoint(row) !== checkpoint) return "ineligible" as const;
  const retained: unknown = JSON.parse(row.rejectedAssetIdsJson ?? "[]");
  if (!Array.isArray(retained)) return "ineligible" as const;
  const candidates: OwnerArtCandidate[] = [];
  for (let attempt = 1; readable && attempt <= stopped.attempts; attempt++) {
    try {
      const shot = await shotFor(c.db, { ...scope, open }, attempt);
      if (!shot || !retained.includes(shot.assetId) && shot.assetId !== row.assetId) continue;
      const verified = await verifiedOwnerArtCandidate(c.db, scope, game, shot, spareChoiceSha256, !!open);
      if (verified) candidates.push(verified.candidate);
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError ||
        error instanceof Error && error.message.startsWith("PLAYER_ART:"))) throw error;
      // One unreadable set of pixels is neither a selectable illustration nor
      // a reason to discard a peer's authenticated paint.
    }
  }
  return withTransactionRetry(c.db, async tx => {
    await fence(tx);
    const current = await tx.targetVariantAsset.findUnique({ where: { id: row.id } });
    if (!current || ownerArtCheckpoint(current) !== checkpoint) return "ineligible" as const;
    const request: OwnerArtChoice = { ...scope, attempts: stopped.attempts,
      ...(spareChoiceSha256 ? { spareChoiceSha256 } : {}), stoppedShotSha256: checkpoint,
      recipientSha256, issuedAt: Date.now(), ...(open ? { open } : {}), candidates };
    const choice = open && await ownerArtRecord(tx, ownerArtId(scope)) ? await reopenOwnerArtRequest(tx, request)
      : await storeOwnerArtRequest(tx, request);
    return choice && ownerArtIsPending(choice.choice) ? "queued" as const : "ineligible" as const;
  });
}

/** A press whose painting no longer fits the world's budget buys nothing. The same question goes back to the owner. */
export async function withdrawOwnerArtRetry(c: Container, scope: Pick<OwnerTarget, "gameId" | "variantId">, fence: (tx: Db) => Promise<void>) {
  await withTransactionRetry(c.db, async tx => {
    await fence(tx);
    const saved = await ownerArtRecord(tx, ownerArtId(scope));
    const row = await tx.targetVariantAsset.findUnique({ where: { id: scope.variantId } });
    if (saved?.choice.decision?.action !== "retry" || !row) return;
    if (row.status === "FAILED" && ownerArtCheckpoint(row) === saved.choice.stoppedShotSha256) {
      const { decision: _decision, noticeAt: _noticeAt, noticeCount: _noticeCount, ...choice } = saved.choice;
      await reopenOwnerArtRequest(tx, { ...choice, issuedAt: Date.now() }, true);
    } else if (row.status === "PENDING" && row.attempts === saved.choice.grants!.at(-1)!.attempt) {
      // Started, and refused by the reservation itself. It ends without a picture, and the owner is asked again.
      await tx.targetVariantAsset.update({ where: { id: row.id }, data: { status: "FAILED", lastError: "owner-retry: no room left for this painting" } });
    }
  });
}

export async function pendingOwnerArtChoices(db: Pick<Db, "auditLog">, gameId: string) {
  const rows = await db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId,
    action: OWNER_ART_ACTION } });
  return rows.flatMap(row => {
    const parsed = parseOwnerArtAudit(row);
    return parsed && ownerArtIsPending(parsed.choice) ? [parsed.choice] : [];
  });
}

export type OwnerArtPickView = {
  state: "pending" | "approved" | "retrying" | "stopped" | "expired" | "superseded" | "no-room"; locale: "he" | "en";
  action: OwnerArtAction; gameId: string; resumed?: boolean;
  /** The most one more try may take from the world's budget: its painting and that painting's review. */
  costMicroUsd?: number;
};
const RETRY_COST_MICRO_USD = sunburstPaintRequiredCapacity(0);

function ownerView(choice: OwnerArtChoice, action: OwnerArtAction, locale: string): OwnerArtPickView {
  const state = choice.decision ? choice.decision.action === "stop" ? "stopped" : choice.decision.action === "retry" ? "retrying" : "approved"
    : choice.open || Date.now() < choice.issuedAt + OWNER_ART_LIFETIME_MS ? "pending" : "expired";
  return { state, locale: locale === "he" ? "he" : "en", action, gameId: choice.gameId,
    ...(action === "retry" ? { costMicroUsd: RETRY_COST_MICRO_USD } : {}) };
}

async function authorizedChoice(c: Container, token: string) {
  const config = ownerArtSettings(c);
  const parsed = parseOwnerArtToken(token);
  if (!config || !parsed || !verifyOwnerArtToken(parsed, config.secret)) return null;
  const record = await ownerArtRecord(c.db, parsed.id);
  if (record?.choice.recipientSha256 !== config.recipientSha256) return null;
  const current = ownerArtTokenMatches(record.choice, parsed, config.secret);
  // A genuine older link of an open request explains itself instead of failing. It can never decide.
  return current || record.choice.open ? { ...record, ...parsed, current } : null;
}

/** One more try fits only under the world's own ceiling. The reservation checks it again. */
async function retryFits(c: Container, gameId: string) {
  const { boardWizardBudgetOf, boardWizardWorldId } = await import("./board-conditioned-wizard");
  const room = await boardWizardBudgetOf(c).audit(boardWizardWorldId(gameId));
  return room.remainingMicroUsd >= RETRY_COST_MICRO_USD;
}

export async function readOwnerArtChoice(c: Container, token: string): Promise<OwnerArtPickView | null> {
  const authorized = await authorizedChoice(c, token);
  if (!authorized) return null;
  const { choice, action } = authorized;
  const game = await c.db.game.findUnique({ where: { id: choice.gameId }, select: { locale: true, deletedAt: true } });
  if (!game || game.deletedAt) return null;
  const view = ownerView(choice, action, game.locale);
  if (view.state !== "pending") return view;
  if (!authorized.current) return { ...view, state: "superseded" };
  const active = await ownerArtGame(c, c.db, choice);
  const row = await c.db.targetVariantAsset.findUnique({ where: { id: choice.variantId } });
  if (!active || !row || ownerArtCheckpoint(row) !== choice.stoppedShotSha256) return null;
  if (action === "retry") return await retryFits(c, choice.gameId) ? view : { ...view, state: "no-room" };
  return action === "stop" || active.artContext === PLAYER_ART_FINAL_CHOICE_V3 &&
    choice.candidates.some(candidate => candidate.attempt === action) ? view : null;
}

export async function decideOwnerArtChoice(c: Container, token: string): Promise<OwnerArtPickView | null> {
  const authorized = await authorizedChoice(c, token);
  if (!authorized) return null;
  const { id, action } = authorized;
  if (!authorized.current) return readOwnerArtChoice(c, token);
  const room = action !== "retry" || await retryFits(c, authorized.choice.gameId);
  return withTransactionRetry(c.db, async tx => {
    await fenceLocalPatchImages(tx, authorized.choice.gameId);
    const record = await ownerArtRecord(tx, id);
    const config = ownerArtSettings(c);
    if (!config || !record || record.choice.recipientSha256 !== config.recipientSha256 ||
        !ownerArtTokenMatches(record.choice, authorized, config.secret)) return null;
    const choice = record.choice;
    const game = await tx.game.findUniqueOrThrow({ where: { id: choice.gameId }, select: { locale: true } });
    const view = ownerView(choice, action, game.locale);
    if (view.state !== "pending") return view;
    const active = await ownerArtGame(c, tx, choice);
    const row = await tx.targetVariantAsset.findUnique({ where: { id: choice.variantId } });
    if (!active || !row || ownerArtCheckpoint(row) !== choice.stoppedShotSha256) return null;
    const jobId = "job_" + choice.gameId;
    const parked = await tx.generationJob.findFirst({ where: { id: jobId, gameId: choice.gameId,
      status: "QUEUED", currentStep: OWNER_ART_STEP }, select: { updatedAt: true } });
    const at = Date.now();
    if (!choice.open && at >= choice.issuedAt + OWNER_ART_LIFETIME_MS) return ownerView(choice, action, game.locale);
    if (!room) return { ...view, state: "no-room" as const };
    const waitStartedAt = parked && action !== "stop" ? parked.updatedAt.getTime() : undefined;
    const next = action === "retry" ? grantOwnerArtRetry(choice, at, waitStartedAt)
      : { ...choice, decision: { action, at, ...(waitStartedAt === undefined ? {} : { waitStartedAt }) } };
    if (!await updateOwnerArtRequest(tx, record.metaJson, next)) return null;
    if (action === "stop") {
      await tx.generationJob.update({ where: { id: jobId }, data: {
        status: "FAILED", currentStep: active.trial ? QA_PLANNER_NO_PATH : "local-patch:recovery-exhausted",
        nextEligibleAt: null, lastError: "The operator explicitly stopped this game from the artwork decision.",
      } });
      return ownerView(next, action, game.locale);
    }
    // A running turn can finish its sibling. A waiting turn has a durable wake
    // even when launching the named cloud worker fails after this commit.
    await tx.generationJob.updateMany({ where: { id: jobId, status: "QUEUED", currentStep: OWNER_ART_STEP },
      data: { currentStep: "local-patch", nextEligibleAt: null, lastError: null, ...NO_LOCAL_PATCH_STALL } });
    // The painting itself is bought by the world's next turn, under this grant alone.
    if (action === "retry") return { ...ownerView(next, action, game.locale), resumed: true };
    const selected = choice.candidates.find(c => c.attempt === action);
    const shot = await shotFor(tx, choice, action);
    const eligible = shot && selected && hash(shot) === selected.shotSha256
      ? await verifiedOwnerArtCandidate(tx, choice, active, shot, choice.spareChoiceSha256, !!choice.open) : null;
    if (!shot || !selected || !eligible || !same(selected, { ...eligible.candidate, reason: selected.reason })) {
      throw Error("The selected artwork is no longer eligible");
    }
    const judgeJson = selectedReceipt(shot, next, eligible.quality);
    const retained = new Set<string>(JSON.parse(row.rejectedAssetIdsJson ?? "[]"));
    if (row.assetId) retained.add(row.assetId);
    retained.delete(shot.assetId);
    await tx.targetVariantAsset.update({ where: { id: row.id }, data: {
      status: "GENERATED", assetId: shot.assetId, rectJson: shot.rectJson, hitRectJson: shot.hitRectJson, headAnchorJson: shot.headAnchorJson,
      judgeJson, lastError: null, rejectedAssetIdsJson: JSON.stringify([...retained]),
    } });
    await tx.targetInstance.update({ where: { id: row.targetInstanceId }, data: { status: "GENERATED", spriteKind: "image", spriteAssetId: shot.assetId } });
    await recordLocalPatchPublicationPolicy(tx, { ...choice, identityAssetId: active.identity.identityAssetId,
      assetId: shot.assetId, imageSha256: selected.imageSha256, geometrySha256: selected.geometrySha256, judgeJson });
    return { ...ownerView(next, action, game.locale), resumed: true };
  }, { timeout: 30_000 });
}

/** Only the actual operator selection can accompany the checked image through
 * the normal subject, composition, settlement and whole-game publication gate. */
export async function ownerArtPublicationAttempt(db: Db, input: LocalPatchPublicationBinding) {
  const record = await ownerArtRecord(db, ownerArtId(input));
  const choice = record?.choice;
  const attempt = choice?.decision?.action;
  if (!choice || typeof attempt !== "number" || choice.hideId !== input.hideId || choice.sceneVersion !== input.sceneVersion ||
      choice.identitySha256 !== input.identitySha256 || choice.attempts !== input.attempts) return null;
  const selected = choice.candidates.find(c => c.attempt === attempt);
  const shot = await shotFor(db, choice, attempt);
  if (!selected || !shot || hash(shot) !== selected.shotSha256 || selected.imageSha256 !== input.imageSha256 ||
      shot.assetId !== input.assetId || selected.geometrySha256 !== input.geometrySha256) return null;
  const proof = JSON.parse(shot.judgeJson).boardReview.dual as DualReviewProof;
  const quality = choice.open ? readOpenOwnerArt(proof, choice.hideId, choice.sceneVersion)?.quality
    : readOwnerArtQualityStage(proof, choice.hideId, choice.sceneVersion);
  return quality && selectedReceipt(shot, choice, quality) === input.judgeJson ? { attempt, quality, open: !!choice.open } : null;
}
