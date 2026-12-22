import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { BACKGROUND_REVIEW_TRANSPORT } from "../../domain/generation/background-review-round";
import { SUBJECT_POLICY_VERSION, subjectPlanCanonical, subjectPlansForBoard } from "../../domain/generation/subject-policy";
import { resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { localPatchBoardForVersion } from "../../domain/scene/local-patch-catalog";
import { validChildAge } from "../../domain/child-appearance";
import { IDENTITY26, IMAGE26 } from "../../domain/generation/planner/image26";
import { productionPaidOrder, verifiedRetryOrder } from "../../domain/spend-policy";
import { env } from "../../lib/env";
import { image26EnrollmentOf, image26Selection, permittedSyntheticSource, type Image26Enrollment } from "./image26-enrollment";
import { readIdentitySourcePin } from "./identity-source-release";
import { worldsOwned } from "../world-catalog.service";
import { sha256Bytes } from "./fixed-sprite";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import { LOCAL_PATCH_LEAN_RELEASE, leanReleaseOf } from "./lean-release";
import { DUAL_VISUAL_REVIEW_V3, dualVisualReviewVersion } from "./visual-review-release";
import { SUBJECT_REVIEW_RECOVERY, SUBJECT_UPGRADE_ACTION, SUBJECT_UPGRADE_VERSION, SYSTEM_ENROLLMENT_OPERATOR, subjectUpgradeAuditId,
  subjectUpgradeOf, subjectUpgradeReceiptSchema, type SubjectUpgradeReceipt } from "./subject-enrollment";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export const LEAN_ENROLLMENT_VERSION = "lean-subject-enrollment/v1" as const;

export type LeanEnrollment = { readonly state: "not-lean" | "enrolled" } | { readonly state: "refused"; readonly reason: string };

/** The allowlist can contain several QA photos. Bind this game's owned photo to the exact v6 sheet
 * it produced. Re-evaluate under the enrollment transaction and again before each paid painting. */
export async function trialSubjectMatches(tx: Prisma.TransactionClient, pin: Image26Enrollment, subject: SubjectUpgradeReceipt,
  rt?: { paymentId: string; storageId: string }) {
  const e = env(), gameId = pin.gameId;
  // image26-production/v1: a production enrollment binds its real family photo under its live authority and the
  // webhook's PayPlus sale, never beside a QA trial and never against the trial's synthetic list. QA is unchanged.
  const production = pin.authority.kind === "production";
  if (production ? e.QA_IMAGE26_TRIAL || !rt || !(await import("./image26-financial")).productionAuthorityLive(pin, rt)
      : e.APP_ENV !== "qa" || e.QA_IMAGE26_TRIAL !== pin.trial || e.PAYMENT_PROVIDER !== "mock") return false;
  if (e.GENERATION_ENABLED !== "on" ||
      e.GENERATION_PROVIDER !== "openai" || e.GENERATION_MODEL !== IMAGE26 ||
      e.LOCAL_PATCH_PAINTER !== "sunburst-v1" || subject.gameId !== gameId ||
      JSON.stringify(await image26EnrollmentOf(tx, gameId)) !== JSON.stringify(pin)) return false;
  const game = await tx.game.findUnique({ where: { id: gameId }, include: { childProfile: true,
    orders: { include: { events: true } }, scenes: { select: { sceneSlug: true, sceneVersion: true } } } });
  const child = game?.childProfile;
  if (!game || game.deletedAt || !game.paidAt || game.readyAt || game.deliveredAt || game.configJson ||
      game.styleVersion !== "local-patch-world-v1" || game.status !== "TARGETS_GENERATING" || game.ownerId !== subject.ownerId ||
      !child || child.deletedAt || child.ownerId !== subject.ownerId || child.originalPhotoAssetId !== subject.photoAssetId ||
      child.identityAssetId !== subject.identityAssetId || child.ageYears !== subject.ageYears ||
      !(production ? productionPaidOrder(game.orders, subject.ownerId) : verifiedRetryOrder(game.orders, subject.ownerId, "mock"))) return false;
  const selection = image26Selection(game.scenes, game.searchLevel);
  if (selection.world !== pin.world || selection.level !== pin.level) return false;
  const assets = await tx.asset.findMany({ where: { id: { in: [subject.photoAssetId, subject.identityAssetId] },
    ownerId: subject.ownerId, visibility: "PRIVATE", status: "READY", deletedAt: null } });
  const photo = assets.find(a => a.id === subject.photoAssetId && a.type === "ORIGINAL_PHOTO");
  const sheet = assets.find(a => a.id === subject.identityAssetId && a.type === "IDENTITY_SHEET");
  if (!photo || !sheet?.providerRequestId) return false;
  const proofs = await tx.auditLog.findMany({ where: { action: "sheet:painted", entityType: "Asset",
    entityId: sheet.id, actorType: "SYSTEM", actorId: null }, select: { metaJson: true }, take: 2 });
  if (proofs.length !== 1 || !proofs[0]?.metaJson) return false;
  let proof;
  try { proof = JSON.parse(proofs[0].metaJson); } catch { return false; }
  const { identityProvenanceSchema } = await import("./board-wizard-identity-gate");
  const provenance = identityProvenanceSchema.safeParse(proof?.identityProvenance).data;
  const { FACE_CROP, FACE_IDENTITY26 } = await import("../../domain/generation/child-image-policy");
  if ((pin.source === FACE_CROP) !== (provenance?.promptVersion === FACE_IDENTITY26.prompt) ||
      pin.source === FACE_CROP && (e.LOCAL_PATCH_IDENTITY_SOURCE !== FACE_CROP ||
        JSON.stringify(provenance?.crop) !== child.photoCropJson)) return false;
  if (proof?.gameId !== gameId || proof.model !== IMAGE26 || proof.costUnknown !== false ||
      proof.requestId !== sheet.providerRequestId || provenance?.style?.version !== IDENTITY26.style ||
      provenance.photoAssetId !== photo.id || provenance.photoSha256 !== subject.photoSha256 ||
      provenance.ageYears !== subject.ageYears) return false;
  const original = await tx.fileBlob.findUnique({ where: { key: photo.storagePath }, select: { data: true } });
  const identity = await tx.fileBlob.findUnique({ where: { key: sheet.storagePath }, select: { data: true } });
  return !!original && (production || permittedSyntheticSource(original.data)) && sha256Bytes(Buffer.from(original.data)) === subject.photoSha256 &&
    !!identity && sha256Bytes(Buffer.from(identity.data)) === subject.identitySha256;
}

/**
 * A lean world (local-patch-lean/v1) enrolls itself in the subject policy before its first painting: the
 * same immutable receipt an owner's enrollment writes (subject-upgrade.ts), bound to the same live private
 * photograph, identity, age and plan, with the release as its SYSTEM operator. Called inside the world's
 * claimed slice, under its fence; idempotent. Refused, with its reason and nothing written, when any binding
 * is missing or any painting was already bought (a lean world never paints outside its subject policy).
 */
export async function enrollLeanWorld(c: Container, gameId: string, fence: (tx: Prisma.TransactionClient) => Promise<void>): Promise<LeanEnrollment> {
  const release = await leanReleaseOf(c.db, gameId);
  if (!release) return { state: "not-lean" };
  if (await subjectUpgradeOf(c.db, gameId)) return { state: "enrolled" };
  const refused = (reason: string): LeanEnrollment => ({ state: "refused", reason: `local-patch-lean: the world cannot enroll in its subject policy: ${reason}. Nothing was painted or bought; a service decision is required.` });
  const game = await c.db.game.findUnique({ where: { id: gameId }, include: { scenes: true, orders: true, childProfile: true } });
  if (!game || game.status !== "TARGETS_GENERATING" || game.deletedAt || game.configJson || game.readyAt || !game.ownerId
    || game.styleVersion !== "local-patch-world-v1") return refused("the world is not a live local-patch world in generation");
  const sceneVersion = game.scenes[0]?.sceneVersion;
  if (game.scenes.length !== 9 || !hasLocalPatchCapability(sceneVersion, "subjectEnrollment") || game.scenes.some(s => s.sceneVersion !== sceneVersion) || worldsOwned(game.scenes.map(s => s.sceneSlug)).length !== 1)
    return refused("the world is not one complete supported nine-board world");
  if (!game.orders.some(o => o.userId === game.ownerId && o.paymentStatus === "PAID" && o.paidAt && !o.refundedAt)
    || game.orders.some(o => o.paymentStatus === "REFUNDED" || o.refundedAt)) return refused("there is no confirmed, unrefunded payment by the owner");
  if (await dualVisualReviewVersion(c.db, gameId) !== DUAL_VISUAL_REVIEW_V3) return refused("the world is not pinned to dual review v3");
  if (!c.backgroundReview) return refused("the background review transport is not configured");
  const child = game.childProfile;
  if (!child || child.deletedAt || child.ownerId !== game.ownerId || !validChildAge(child.ageYears) || !child.identityAssetId || !child.originalPhotoAssetId)
    return refused("the child profile, its age, identity or photograph is not live");
  const [identity, photo] = await Promise.all([c.db.asset.findUnique({ where: { id: child.identityAssetId } }), c.db.asset.findUnique({ where: { id: child.originalPhotoAssetId } })]);
  if (!identity || identity.ownerId !== game.ownerId || identity.type !== "IDENTITY_SHEET" || identity.visibility !== "PRIVATE" || identity.status !== "READY" || identity.deletedAt)
    return refused("the original identity is not a live private asset of this owner");
  if (!photo || photo.ownerId !== game.ownerId || photo.type !== "ORIGINAL_PHOTO" || photo.visibility !== "PRIVATE" || photo.status !== "READY" || photo.deletedAt)
    return refused("the privately owned original photograph is not available");
  if (await c.db.targetVariantAsset.findFirst({ where: { targetInstance: { gameScene: { gameId } }, attempts: { gt: 0 } } }))
    return refused("a painting was started before the enrollment");
  const placements = sceneVersion === 13 ? await resolveLocalPatchBoardsForGame(c.db, gameId, sceneVersion) : null;
  const boards = game.scenes.map(scene => placements ? placements.boards.find(board => board.board === scene.sceneSlug) : localPatchBoardForVersion(scene.sceneSlug, 12));
  if (boards.some(board => !board) || boards.some(board => board!.hides.length !== 3)) return refused("a board has no complete authored placements");
  const receipt = subjectUpgradeReceiptSchema.parse({ version: SUBJECT_UPGRADE_VERSION, gameId, ownerId: game.ownerId,
    subjectPolicy: SUBJECT_POLICY_VERSION, continuityTransport: BACKGROUND_REVIEW_TRANSPORT, reviewRecovery: SUBJECT_REVIEW_RECOVERY,
    dualReviewRelease: DUAL_VISUAL_REVIEW_V3, photoAssetId: photo.id, photoSha256: sha256Bytes(await c.storage.get(photo.storagePath)),
    identityAssetId: identity.id, identitySha256: sha256Bytes(await c.storage.get(identity.storagePath)), ageYears: child.ageYears,
    operatorId: SYSTEM_ENROLLMENT_OPERATOR, actorType: "SYSTEM",
    authorizationSha256: sha(JSON.stringify({ version: LEAN_ENROLLMENT_VERSION, release: LOCAL_PATCH_LEAN_RELEASE, gameId })),
    planSha256: sha(JSON.stringify(boards.map(board => subjectPlansForBoard(board!).map(subjectPlanCanonical)))),
    enrolledAt: new Date().toISOString() });
  const source = await readIdentitySourcePin(c.db, gameId);
  const trial = source?.trial;
  // image26-production/v1: a production-pinned world binds the same subject receipt under its enrolled authority
  // (its live grant on PayPlus and durable storage); a withdrawn authority writes nothing and is a resumable hold.
  const production = source?.authority?.kind === "production";
  const pin = trial || production ? await image26EnrollmentOf(c.db, gameId) : null;
  // Read the runtime ids only for a production pin: an unpinned or QA world keeps its old path, where they may be absent.
  const rt = production ? { paymentId: c.payment.id, storageId: c.storage.id } : undefined;
  if (production && rt) {
    const { PRODUCTION_AUTHORITY_HOLD, productionAuthorityLive } = await import("./image26-financial");
    if (!pin || pin.authority.kind !== "production" || env().QA_IMAGE26_TRIAL || !productionAuthorityLive(pin, rt)) {
      console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} - no subject enrollment`);
      throw new (await import("./board-conditioned-wizard")).GenerationPaused("production-authority");
    }
  }
  if (trial && (!pin || pin.trial !== trial || c.storage.id !== "db" || c.payment.id !== "mock"))
    return refused("the current QA trial is unavailable");
  try {
    const accepted = await withTransactionRetry(c.db, async tx => {
      await fenceLocalPatchImages(tx, gameId); await fence(tx);
      if (sceneVersion === 13) {
        const pinned = await resolveLocalPatchBoardsForGame(tx, gameId, sceneVersion);
        const actual = game.scenes.map(scene => pinned.boards.find(board => board.board === scene.sceneSlug));
        if (actual.some(board => !board) || sha(JSON.stringify(actual.map(board => subjectPlansForBoard(board!).map(subjectPlanCanonical)))) !== receipt.planSha256)
          throw Error("LEAN_ENROLLMENT: Detective source family or subject plans changed before enrollment");
      }
      const current = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
      const live = await tx.asset.findMany({ where: { id: { in: [receipt.photoAssetId, receipt.identityAssetId] }, ownerId: receipt.ownerId,
        visibility: "PRIVATE", status: "READY", deletedAt: null } });
      if (current.status !== "TARGETS_GENERATING" || current.childProfile?.ageYears !== receipt.ageYears
        || current.childProfile.originalPhotoAssetId !== receipt.photoAssetId || current.childProfile.identityAssetId !== receipt.identityAssetId || live.length !== 2
        || await tx.targetVariantAsset.findFirst({ where: { targetInstance: { gameScene: { gameId } }, attempts: { gt: 0 } } }))
        throw Error("LEAN_ENROLLMENT: the world, child or private evidence changed while enrolling; nothing was written");
      if (pin && !await trialSubjectMatches(tx, pin, receipt, production ? rt : undefined)) return false;
      await tx.auditLog.create({ data: { id: subjectUpgradeAuditId(gameId), actorType: "SYSTEM", actorId: SYSTEM_ENROLLMENT_OPERATOR,
        action: SUBJECT_UPGRADE_ACTION, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(receipt) } });
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
    if (!accepted) return refused("the synthetic source or its identity provenance changed");
  } catch (error) {
    // Another worker's enrollment of the same world is this one.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
  }
  return await subjectUpgradeOf(c.db, gameId) ? { state: "enrolled" } : refused("the enrollment could not be read back");
}
