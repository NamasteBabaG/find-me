import { timelineRenderFor } from "./time-travel-runtime";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import type { Container } from "../container";
import type { IdentitySendProof } from "../../infra/generation/types";
import type { BoardWizardIdentityClaim } from "./board-wizard-identity-lifecycle";
import type { IdentityProvenance } from "./board-wizard-identity-gate";
import { env, spendGuard } from "../../lib/env";
import { verifiedRetryOrder, spendAllowedFor, productionPaidOrder } from "../../domain/spend-policy";
import { IDENTITY26, IMAGE26, identity26Route } from "../../domain/generation/planner/image26";
import { FACE_CROP, FACE_IDENTITY26, validFaceSelection } from "../../domain/generation/child-image-policy";
import { PRODUCTION_AUTHORITY_HOLD, productionAuthorityLive, productionEnrollment, productionSpendConfirmed, trialSpendConfirmed } from "./image26-financial";
import { requireQaTrialSend } from "./qa-trial-stop";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";
import { image26EnrollmentOf, image26Selection, permittedSyntheticSource, type Image26Enrollment } from "./image26-enrollment";
import { boardConditioningHash } from "./board-conditioned-source";
import { GenerationPaused } from "./board-conditioned-wizard";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

function demand(value: unknown): asserts value {
  if (!value) throw Error("IMAGE26: stale or unauthorised identity purchase");
}
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** The same identity contract is used on the first attempt, replacement and likeness repair.
 * No external I/O occurs while holding a transaction. The provider calls the second fence
 * after pacing, immediately before its single POST. */
export async function identityDispatch(c: Container, claim: BoardWizardIdentityClaim, provenance: IdentityProvenance,
  photo: Buffer, attempt: number, fields: Record<string, unknown>) {
  const gameId = claim.gameId;
  const pin = claim.styleVersion === "local-patch-world-v1" ? await image26EnrollmentOf(c.db, gameId) : null;
  // image26-production/v1: a production enrollment takes its own route, never a trial's, and never beside a trial.
  if (productionEnrollment(pin) && !env().QA_IMAGE26_TRIAL) return productionIdentityDispatch(c, claim, provenance, photo, attempt, fields, pin!);
  if (c.avatars?.requiresImage26 || env().QA_IMAGE26_TRIAL || env().GENERATION_MODEL === IMAGE26)
    demand(pin && pin.trial === env().QA_IMAGE26_TRIAL);
  if (!pin) return { model: "gpt-image-2" as const, input: {} as { beforeImageSend?: never; imageModel?: never;
    faceCrop26?: never; allowFullSource26?: never }, fingerprint: { ...fields, provenance, model: "gpt-image-2", attempts: 1 } };
  const face = pin.source === FACE_CROP;
  const contract = face ? FACE_IDENTITY26 : IDENTITY26;
  const fingerprint = { ...fields, provenance, model: pin.model, attempts: 1, contract, enrollment: pin };
  async function check(dispatch: boolean) {
    demand(pin && pin.trial === env().QA_IMAGE26_TRIAL && env().APP_ENV === "qa" && env().PAYMENT_PROVIDER === "mock" &&
      env().GENERATION_PROVIDER === "openai" && env().GENERATION_MODEL === IMAGE26 && env().GENERATION_ENABLED === "on" && env().GENERATION_QUALITY === "medium" &&
      c.payment.id === "mock" && c.storage.id === "db" && permittedSyntheticSource(photo) &&
      pin.contract === contract.version && pin.source === env().LOCAL_PATCH_IDENTITY_SOURCE &&
      face === (provenance.promptVersion === FACE_IDENTITY26.prompt) &&
      (!face || validFaceSelection(provenance.crop)) &&
      provenance.style.version === IDENTITY26.style && provenance.photoAssetId === claim.photoAssetId &&
      sha(photo) === provenance.photoSha256 && provenance.ageYears === claim.ageYears);
    const g = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, include: {
      owner: { select: { email: true } }, orders: { include: { events: true } }, childProfile: true,
      scenes: { select: { sceneSlug: true, sceneVersion: true } },
    } });
    const child = g.childProfile;
    demand(!g.deletedAt && g.paidAt && !g.readyAt && !g.deliveredAt && !g.configJson && g.ownerId === claim.ownerId &&
      g.styleVersion === claim.styleVersion && g.status === "AVATAR_GENERATING" && child && !child.deletedAt &&
      child.id === claim.childId && child.ownerId === claim.ownerId && child.originalPhotoAssetId === claim.photoAssetId &&
      child.identityAssetId === claim.identityAssetId && child.avatarAssetId === claim.avatarAssetId &&
      child.ageYears === claim.ageYears && child.displayName === claim.childName &&
      boardConditioningHash(JSON.parse(child.photoCropJson ?? "null")) === boardConditioningHash(provenance.crop) &&
      spendAllowedFor({ ...spendGuard(), realGeneration: true }, g.owner?.email) && verifiedRetryOrder(g.orders, claim.ownerId, "mock"));
    const selection = image26Selection(g.scenes, g.searchLevel);
    demand(provenance.style.render === await timelineRenderFor(c.db, gameId, g.scenes[0]?.sceneSlug ?? ""));
    const asset = await c.db.asset.findUniqueOrThrow({ where: { id: claim.photoAssetId } });
    demand(asset.ownerId === claim.ownerId && asset.type === "ORIGINAL_PHOTO" && asset.status === "READY" &&
      asset.visibility === "PRIVATE" && sha((await c.db.fileBlob.findUniqueOrThrow({ where: { key: asset.storagePath } })).data) === provenance.photoSha256);
    demand(selection.world === pin.world && selection.level === pin.level && await worldCeilingMicroUsdOf(c.db, gameId) === 6_000_000 &&
      identity26Route({ ...selection, source: "synthetic", trial: "authorized-copy", worldId: gameId, epoch: claim.jobAttempt,
        ...(face && validFaceSelection(provenance.crop) ? { face: provenance.crop } : {}),
        version: pin.version, kingdomRelease: pin.kingdomRelease ?? undefined, verified: true, permitted: true, modelAvailable: true,
        artworkPin: pin.model, identityPin: pin.contract, identityModel: pin.model, prior: null,
        atlas: provenance.style.atlasSha256, catalog: provenance.style.catalogSha256 }) === "CREATE");
    if (!dispatch) return;
    await withTransactionRetry(c.db, async tx => {
      demand(JSON.stringify(await image26EnrollmentOf(tx, gameId)) === JSON.stringify(pin));
      const job = await tx.generationJob.findUnique({ where: { id: claim.jobId } });
      demand(job && job.gameId === gameId && job.status === "RUNNING" && job.currentStep === "avatar" && job.attempts === claim.jobAttempt);
      demand(await trialSpendConfirmed(tx, gameId, "AVATAR_GENERATING", { requestKey: "wizard:identity:" + attempt,
        scope: "identity", reserveMicroUsd: IDENTITY26.holdMicroUsd, operationFingerprint: boardConditioningHash(fingerprint) }));
    }, { isolationLevel: "Serializable", timeout: 15_000 });
  }
  await check(false);
  const beforeImageSend = async (proof?: IdentitySendProof) => {
    if (face) demand(proof && proof.sourceSha256 === provenance.photoSha256 &&
      boardConditioningHash(proof.crop) === boardConditioningHash(provenance.crop) && proof.ageYears === provenance.ageYears &&
      proof.atlasSha256 === provenance.style.atlasSha256 && proof.catalogSha256 === provenance.style.catalogSha256 && proof.render === provenance.style.render &&
      proof.repair === !!provenance.repair);
    await check(true);
    await requireQaTrialSend(c.db, pin.trial, gameId);
  };
  return { model: IMAGE26, fingerprint, input: { imageModel: IMAGE26,
    ...(face ? { faceCrop26: FACE_CROP } as const : { allowFullSource26: true } as const), beforeImageSend } as const };
}

/**
 * image26-production/v1: the identity sheet of a production world, on gpt-image-2.6 from the face crop only (the
 * grant never covers the full photo). The same contract, claim, ownership and photo fences as the trial's; in place
 * of the trial's: the enrolled authority on this runtime (a resumable GenerationPaused when it does not hold, so a
 * withdrawn grant holds the world instead of failing it), the webhook's PayPlus sale (`productionPaidOrder`), the
 * family route of `identity26Route`, and `productionSpendConfirmed` in the final transaction. No synthetic-photo
 * check, no trial seat and no QA stop ledger.
 */
async function productionIdentityDispatch(c: Container, claim: BoardWizardIdentityClaim, provenance: IdentityProvenance,
  photo: Buffer, attempt: number, fields: Record<string, unknown>, pin: Image26Enrollment) {
  const gameId = claim.gameId;
  const rt = { paymentId: c.payment.id, storageId: c.storage.id };
  const contract = FACE_IDENTITY26;
  const fingerprint = { ...fields, provenance, model: pin.model, attempts: 1, contract, enrollment: pin };
  async function check(dispatch: boolean) {
    if (!productionAuthorityLive(pin, rt)) {
      console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} - no identity purchase`);
      throw new GenerationPaused("production-authority");
    }
    demand(env().GENERATION_PROVIDER === "openai" && env().GENERATION_MODEL === IMAGE26 && env().GENERATION_QUALITY === "medium" &&
      pin.source === FACE_CROP && pin.contract === contract.version && pin.source === env().LOCAL_PATCH_IDENTITY_SOURCE &&
      provenance.promptVersion === FACE_IDENTITY26.prompt && validFaceSelection(provenance.crop) &&
      provenance.style.version === IDENTITY26.style && provenance.photoAssetId === claim.photoAssetId &&
      sha(photo) === provenance.photoSha256 && provenance.ageYears === claim.ageYears);
    const g = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, include: {
      orders: { include: { events: true } }, childProfile: true, scenes: { select: { sceneSlug: true, sceneVersion: true } },
    } });
    const child = g.childProfile;
    demand(!g.deletedAt && g.paidAt && !g.readyAt && !g.deliveredAt && !g.configJson && g.ownerId === claim.ownerId &&
      g.styleVersion === claim.styleVersion && g.status === "AVATAR_GENERATING" && child && !child.deletedAt &&
      child.id === claim.childId && child.ownerId === claim.ownerId && child.originalPhotoAssetId === claim.photoAssetId &&
      child.identityAssetId === claim.identityAssetId && child.avatarAssetId === claim.avatarAssetId &&
      child.ageYears === claim.ageYears && child.displayName === claim.childName &&
      boardConditioningHash(JSON.parse(child.photoCropJson ?? "null")) === boardConditioningHash(provenance.crop) &&
      productionPaidOrder(g.orders, claim.ownerId));
    const selection = image26Selection(g.scenes, g.searchLevel);
    demand(provenance.style.render === await timelineRenderFor(c.db, gameId, g.scenes[0]?.sceneSlug ?? ""));
    const asset = await c.db.asset.findUniqueOrThrow({ where: { id: claim.photoAssetId } });
    demand(asset.ownerId === claim.ownerId && asset.type === "ORIGINAL_PHOTO" && asset.status === "READY" &&
      asset.visibility === "PRIVATE" && sha((await c.db.fileBlob.findUniqueOrThrow({ where: { key: asset.storagePath } })).data) === provenance.photoSha256);
    demand(selection.world === pin.world && selection.level === pin.level && await worldCeilingMicroUsdOf(c.db, gameId) === 6_000_000 &&
      validFaceSelection(provenance.crop) && identity26Route({ ...selection, source: "family", trial: "production", worldId: gameId,
        epoch: claim.jobAttempt, face: provenance.crop, version: pin.version, kingdomRelease: pin.kingdomRelease ?? undefined,
        verified: true, permitted: true, modelAvailable: true, artworkPin: pin.model, identityPin: pin.contract, identityModel: pin.model,
        prior: null, atlas: provenance.style.atlasSha256, catalog: provenance.style.catalogSha256 }) === "CREATE");
    if (!dispatch) return;
    await withTransactionRetry(c.db, async tx => {
      demand(isDeepStrictEqual(await image26EnrollmentOf(tx, gameId), pin));
      const job = await tx.generationJob.findUnique({ where: { id: claim.jobId } });
      demand(job && job.gameId === gameId && job.status === "RUNNING" && job.currentStep === "avatar" && job.attempts === claim.jobAttempt);
      demand(await productionSpendConfirmed(tx, gameId, "AVATAR_GENERATING", { requestKey: "wizard:identity:" + attempt,
        scope: "identity", reserveMicroUsd: IDENTITY26.holdMicroUsd, operationFingerprint: boardConditioningHash(fingerprint) }, rt));
    }, { isolationLevel: "Serializable", timeout: 15_000 });
  }
  await check(false);
  const beforeImageSend = async (proof?: IdentitySendProof) => {
    demand(proof && proof.sourceSha256 === provenance.photoSha256 &&
      boardConditioningHash(proof.crop) === boardConditioningHash(provenance.crop) && proof.ageYears === provenance.ageYears &&
      proof.atlasSha256 === provenance.style.atlasSha256 && proof.catalogSha256 === provenance.style.catalogSha256 && proof.render === provenance.style.render &&
      proof.repair === !!provenance.repair);
    await check(true);
  };
  return { model: IMAGE26, fingerprint, input: { imageModel: IMAGE26, faceCrop26: FACE_CROP, beforeImageSend } as const };
}
