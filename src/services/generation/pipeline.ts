import { timelineRenderFor } from "./time-travel-runtime";
import { timeEntry } from "../../../content/time-travel/registry";
import { retryDatabaseWrite, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { firstIdentityAttempt } from "./paid-photo-restart";
import { IMAGE26 } from "../../domain/generation/planner/image26";
import { localPatchFamilyForVersion } from "../../domain/scene/local-patch-family";
import { DETECTIVES_SCENE_VERSION, isRefreshedCollectionVersion } from "../../domain/scene/local-patch-versions";
import { dailyGenerationSpend } from "./daily-generation-spend";
import { newId } from "@/lib/ids";
import { env, flag, spendGuard } from "@/lib/env";
import { engineEnvironment } from "@/lib/engine-env";
import { QA_WIZARD_MOCK_STYLE } from "@/domain/generation/qa-wizard-mock";
import { isAgeBodyPromptRelease } from "./local-patch-prompt";
import { productionPaidOrder, spendAllowedFor, underDailyCeiling, verifiedRetryOrder } from "@/domain/spend-policy";
import { canTransition, type GameStatus } from "@/domain/order-state";
import { BOARDS_PER_WORLD } from "@/domain/package";
import { GameConfigSchema } from "@/domain/game/config";
import type { CropBox } from "@/infra/generation/types";
import type { Container } from "../container";
import { readAssetBuffer, storeAsset } from "../asset.service";
import { GameStatusConflict, statusOf, transitionGame } from "../game-status";
import { sceneBySlug } from "../scene-catalog.service";
import { SYSTEM, audit } from "../audit.service";
import { persistGameConfig } from "./scene-composer";
import { publishGame } from "../publish.service";
import { sendAdminAlert } from "../admin-alert.service";
import { generateSlotPatch, SLOT_PURCHASE_PENDING, slotOf, spotsOutstanding, spotsUnjudged, type PatchOutcome, type Variant } from "./slot-patches";
import { styleReference } from "./patch";
import { loadSceneArt } from "./scene-art";
import { CHARACTER_PROMPT_VERSION, qaCharacterPromptVersion } from "@/infra/generation/character-prompt";
import { isFixedWorldStyle } from "./fixed-world-stage-record";
import { BOARD_WIZARD_STYLE, GenerationPaused, boardWizardEnabled, enrollBoardConditionedWizard, runBoardConditionedWizardSlice, preflightBoardConditionedWizard, reserveBoardWizardIdentity } from "./board-conditioned-wizard";
import { sha256Bytes } from "./fixed-sprite";
import { generateBoardWizardIdentity, holdBoardWizardIdentity, withBoardWizardIdentityClaim, recoveredFirstAttempt, type BoardWizardIdentityClaim } from "./board-wizard-identity-lifecycle";
import { identitySourceReleaseOf } from "./identity-source-release";
import { FACE_CROP, FACE_IDENTITY26 } from "../../domain/generation/child-image-policy";
import { buildBoardWizardIdentityStyle } from "./board-wizard-identity-style";
import { identityProvenanceSchema, reviewBoardWizardIdentity, identityReceiptReadyForPublication } from "./board-wizard-identity-gate";
import { avatarDisplayFromSheet } from "../../infra/generation/avatar-cut";
import { isLocalPatchAdvisoryVersion } from "../../domain/scene/local-patch-catalog";
import { boardWizardBudget } from "./board-wizard-budget";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { LOCAL_PATCH_STYLE, LOCAL_PATCH_QUALITY_FAILED, localPatchPainterForGame, runLocalPatchWorldSlice } from "./local-patch-world";
import { LOCAL_PATCH_CEILING_CLOSED } from "../../domain/generation/kingdom-ceiling";
import { finishLocalPatchIdentity, preflightLocalPatchIdentity, requireLocalPatchIdentityTime, LocalPatchIdentityDeferred, type LocalPatchIdentityPreflightProof } from "./local-patch-identity";
import { identityDispatch } from "./image26-dispatch";
import { fundedIdentityCapacityAtWake, type IdentityCapacityBinding } from "./local-patch-image-capacity";
import { worldForBoard } from "../world-catalog.service";
import type { IdentityArtCache } from "./collection-art";

/**
 * Background generation. Every step is idempotent and resumable:
 *   avatar → targets → compose → qa
 * Re-running the pipeline after a crash or a "regenerate" skips finished work.
 */
type StepName = "avatar" | "targets" | "compose" | "qa";
type StepRecord = { status: "done" | "failed" | "running"; startedAt: string; finishedAt?: string; error?: string };

/** States the pipeline can pick up and carry forward — the queue asks the same question. */
/**
 * How long a run may go quiet before another may take over. Longer than one
 * slice, so a healthy run is never interrupted; short enough that a crashed one
 * does not strand the game.
 */
export const LEASE_MS = 6 * 60_000;

export const RESUMABLE_STATUSES: readonly GameStatus[] = ["PAID", "AVATAR_GENERATING", "TARGETS_GENERATING", "SCENES_COMPOSING", "NEEDS_REGENERATION", "GENERATION_FAILED"];

/**
 * The most a single world may spend before a human is asked to look.
 *
 * Retrying until every spot is out of attempts is right when spots fail one at a
 * time, and ruinous when the model is having a bad day: 27 spots x 6 attempts is
 * around eleven dollars against a world that sells for about ten. A world costs
 * roughly three dollars when things go well and the worst real one so far cost
 * $5.18, so this is a ceiling on the pathological case, not a target — a game
 * that reaches it stops and goes to MANUAL_REVIEW with whatever it has.
 */
const MAX_CENTS_PER_WORLD = () => env().GENERATION_WORLD_CENTS;

export interface PipelineOptions {
  /**
   * Stop after the hiding spot that is running when this passes, leaving the job
   * RUNNING so the next tick picks it up.
   *
   * A real generation is ~55s per hiding spot and a three-world game is nine of
   * them, which no serverless request will survive. The steps were always
   * resumable; this makes stopping deliberate instead of a timeout.
   */
  deadlineAt?: number;
  /**
   * The request's hard limit. No pass (painting, pass two, judging) starts
   * that cannot finish before it; a spot cut short keeps what it paid for and
   * resumes on the next tick. `deadlineAt` is only when to stop starting spots.
   */
  hardDeadlineAt?: number;
}

/**
 * image26-production/v1: the admission of a world with no QA trial on this deployment. Only a production enrollment
 * on the face crop whose authority holds on this container's runtime is admitted. A production enrollment whose
 * authority does not hold is a named, resumable hold: nothing is claimed or spent, and the next tick after the
 * grant returns carries on. Any other world is not an image26 production world and is left as before.
 */
async function productionAdmission(c: Container, gameId: string) {
  const { image26EnrollmentOf } = await import("./image26-enrollment");
  const { PRODUCTION_AUTHORITY_HOLD, productionAuthorityLive, productionEnrollment } = await import("./image26-financial");
  const pin = productionEnrollment(await image26EnrollmentOf(c.db, gameId));
  if (!pin || pin.source !== FACE_CROP) return null;
  if (productionAuthorityLive(pin, { paymentId: c.payment.id, storageId: c.storage.id })) return pin;
  // Enrollment step 9: the minute watch (production-holds.ts) records this hold and alerts once per episode.
  console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} - leaving the job untouched until the authority returns`);
  return null;
}

export async function runGenerationPipeline(c: Container, gameId: string, options: PipelineOptions = {}): Promise<void> {
  // The kill switch. Spend is the one thing here that cannot be undone by a
  // rollback, so stopping it must not need a deploy: flipping GENERATION_ENABLED
  // leaves every job exactly where it is, and the next tick picks them up when
  // it goes back on.
  if (env().GENERATION_ENABLED === "off") {
    console.warn(`[generate] ${gameId}: GENERATION_ENABLED=off — leaving the job for later`);
    return;
  }
  const game = await c.db.game.findUnique({ where: { id: gameId }, include: { childProfile: true, scenes: { include: { targets: true }, orderBy: { orderIndex: "asc" } } } });
  if (!game || !game.childProfile) return;
  const mockWizard = game.styleVersion === QA_WIZARD_MOCK_STYLE;
  if (mockWizard !== (env().QA_WIZARD_MOCK === "on") || (mockWizard && c.avatars.id !== "mock")) return;
  const localPatch = game.styleVersion === LOCAL_PATCH_STYLE;
  // QA, or a production that launched the engine (engine-launch/v1). Anything else never paints a local-patch world.
  if (localPatch && !engineEnvironment()) return;
  const trial = env().QA_IMAGE26_TRIAL;
  // image26-production/v1: without a trial, the image26 provider paints only a production enrollment whose
  // authority holds on this runtime. Anything else is left exactly where it is.
  const production = c.avatars?.requiresImage26 && !trial && localPatch && env().APP_ENV === "production" ? await productionAdmission(c, gameId) : null;
  if (c.avatars?.requiresImage26 && !trial && !production) return;
  if (trial) {
    // A direct job can bypass queue selection. Refuse before creating a job
    // or entering the legacy wizard, including when a ready avatar skips identity.
    if (!localPatch) return;
    const { image26EnrollmentOf } = await import("./image26-enrollment");
    const admission = await image26EnrollmentOf(c.db, gameId);
    if (admission?.trial !== trial || c.avatars?.requiresImage26 && admission.source !== FACE_CROP) return;
    // A direct invocation has the same stop and deadline checks as discovery.
    // Refuse a frozen seat before creating a job or starting another turn.
    const { qaTrialPurchasesOpen } = await import("./qa-trial-stop");
    if (!await qaTrialPurchasesOpen(c.db, trial, gameId)) return;
  }
  const localPatchStep = localPatch ? (await c.db.generationJob.findUnique({ where: { id: `job_${gameId}` }, select: { currentStep: true } }))?.currentStep : null;
  // A quality stop, or a v6 world closed at its ceiling, is never re-entered through the identity stage.
  if (localPatchStep === LOCAL_PATCH_QUALITY_FAILED || localPatchStep === LOCAL_PATCH_CEILING_CLOSED) return;
  if (localPatch && game.status === "TARGETS_GENERATING") {
    const painter = await localPatchPainterForGame(c, gameId, game.scenes[0]?.sceneVersion);
    if (painter) await runLocalPatchWorldSlice(c, painter, gameId, { hardDeadlineAt: options.hardDeadlineAt, respectSchedule: true });
    return;
  }
  // This engine only borrows the identity stage. No local-patch game may ever
  // reach legacy sprite generation, composition, or automatic publication.
  if (localPatch && !["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"].includes(game.status)) return;
  if (game.styleVersion === BOARD_WIZARD_STYLE) { await runBoardConditionedWizardSlice(c, gameId); return; }
  // Fixed worlds only accept a complete qualified import. Legacy ticks must
  // never paint, replace the frozen config, or apply automatic approval.
  if (isFixedWorldStyle(game.styleVersion)) return;
  const status = statusOf(game);
  if (!RESUMABLE_STATUSES.includes(status)) return; // nothing to do (idempotent)

  // The last gate before the model is paid. Checkout and the sandbox till check
  // the same rule; this one is for anything that reaches PAID some other way.
  const guard = spendGuard();
  if (guard.appEnv === "qa" && guard.realGeneration) {
    const owner = game.ownerId ? await c.db.user.findUnique({ where: { id: game.ownerId }, select: { email: true } }) : null;
    if (!spendAllowedFor(guard, owner?.email)) {
      console.warn(`[generate] ${gameId}: the owner is not a listed QA tester — leaving the job untouched`);
      return;
    }
  }
  const jobId = `job_${gameId}`;
  const enrolledIdentity = localPatch && !!(trial || production);
  // Target generation has its own scheduler and claim. This date belongs to
  // the enrolled avatar stage and cannot gate any earlier or later stage.
  const avatarSchedule = enrolledIdentity && game.status === "AVATAR_GENERATING";
  const ceiling = env().GENERATION_DAILY_CENTS, spent = await spentTodayCents(c);
  let heldIdentity: IdentityCapacityBinding | undefined;
  if (!underDailyCeiling(spent, ceiling)) {
    if (avatarSchedule && ceiling > 0 && spent === ceiling) {
      const queued = await c.db.generationJob.findFirst({ where: { id: jobId, status: "QUEUED",
        nextEligibleAt: { lte: new Date() } }, select: { nextEligibleAt: true } });
      if (queued?.nextEligibleAt) heldIdentity = await fundedIdentityCapacityAtWake(c.db, gameId,
        game.childProfile.identityAssetId, queued.nextEligibleAt);
    }
    if (!heldIdentity) {
      console.warn(`[generate] ${gameId}: today's spending ceiling (${ceiling} cents) is reached — leaving the job for tomorrow`);
      return;
    }
  }

  // One job row per game, at a deterministic id: two runners racing to create
  // one cannot end up with two, and two rows would mean two leases and no
  // mutual exclusion at all.
  const job =
    (await c.db.generationJob.findUnique({ where: { id: jobId } })) ??
    (await retryDatabaseWrite(() => c.db.generationJob.create({ data: { id: jobId, gameId } })).catch(() => c.db.generationJob.findUniqueOrThrow({ where: { id: jobId } })));
  if (avatarSchedule && (job.nextEligibleAt?.getTime() ?? 0) > Date.now()) return;

  // Claim the lease. The page nudges this on every poll and a cron nudges it
  // every five minutes, so concurrent runs are normal, not exceptional — and
  // without this each one saw "no avatar yet" and drew its own, which cost real
  // money three times over on the first live game.
  const claimJob = (client: Pick<typeof c.db, "generationJob">) => client.generationJob.updateMany({
    where: { id: jobId, attempts: job.attempts, ...(enrolledIdentity ? { nextEligibleAt: job.nextEligibleAt } : {}),
      OR: [{ status: { not: "RUNNING" } }, { updatedAt: { lt: new Date(Date.now() - LEASE_MS) } }] },
    data: { status: "RUNNING", attempts: { increment: 1 }, lastError: null, ...(enrolledIdentity ? { nextEligibleAt: null } : {}) },
  });
  const claimed = !localPatch || !trial && !production ? await retryDatabaseWrite(() => claimJob(c.db)) : await withTransactionRetry(c.db, async tx => {
    const { image26EnrollmentOf } = await import("./image26-enrollment");
    const pin = await image26EnrollmentOf(tx, gameId);
    if (trial) {
      if (!pin || pin.trial !== trial || env().APP_ENV !== "qa" || c.payment.id !== "mock" ||
        !verifiedRetryOrder(await tx.order.findMany({ where: { gameId }, include: { events: true } }), game.ownerId, "mock"))
        return { count: 0 };
      // The independent clock can stop this seat after the initial scan.
      const { qaTrialStopped } = await import("./qa-trial-stop");
      if (await qaTrialStopped(tx, trial, gameId)) return { count: 0 };
    } else {
      // image26-production/v1: the same claim, under the enrolled authority and the webhook's PayPlus sale
      // (a declined card then a paid order holds). No seat and no QA stop ledger.
      const { PRODUCTION_AUTHORITY_HOLD, productionAuthorityLive, productionEnrollment } = await import("./image26-financial");
      const enrolled = productionEnrollment(pin);
      if (!enrolled || !productionAuthorityLive(enrolled, { paymentId: c.payment.id, storageId: c.storage.id })) {
        console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} at the claim - leaving the job for later`);
        return { count: 0 };
      }
      if (!productionPaidOrder(await tx.order.findMany({ where: { gameId }, include: { events: true } }), game.ownerId)) {
        console.warn(`[generate] ${gameId}: no verified PayPlus sale at the claim - leaving the job for later`);
        return { count: 0 };
      }
    }
    const claimed = await claimJob(tx);
    if (!claimed.count) return claimed;
    const wallet = gameId + ":board-wizard";
    if (job.attempts === 0) {
      if (game.status !== "PAID" || game.childProfile?.identityAssetId || game.childProfile?.avatarAssetId)
        throw Error("IMAGE26: first identity claim requires a fresh paid game");
      await PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, wallet);
    } else if (!await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(wallet)) {
      throw Error("IMAGE26: missing prior ledger, refusing to reset the wallet");
    }
    return claimed;
  }, { isolationLevel: "Serializable", timeout: 15_000 });
  if (claimed.count === 0) return; // someone else is already working on this game
  // Fixed games are enrolled before dispatch. Defensively recheck after the
  // claim too: a stale caller must return its lease without rewriting a fixed
  // capsule. The stager refuses RUNNING jobs after this recheck.
  const leasedGame = await c.db.game.findUnique({ where: { id: gameId }, select: { styleVersion: true } });
  if (leasedGame && isFixedWorldStyle(leasedGame.styleVersion)) {
    await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: { id: jobId, status: "RUNNING", attempts: job.attempts + 1 }, data: { status: "DONE", currentStep: null } }));
    return;
  }
  // A game that failed and is being retried must not keep wearing the old error:
  // a finished game carrying one makes "did this succeed?" impossible to answer.
  if (game.lastError) {
    const lastError = game.lastError;
    await retryDatabaseWrite(() => c.db.game.updateMany({ where: { id: gameId, lastError, deletedAt: null,
      jobs: { some: { id: jobId, status: "RUNNING", attempts: job.attempts + 1 } } }, data: { lastError: null } }));
  }
  const steps: Record<string, StepRecord> = JSON.parse(job.stepsJson || "{}");
  if (status === "PAID") c.analytics.track("generation_started", { gameId });

  class LostGenerationClaim extends Error {}
  const mark = async (name: StepName, rec: Partial<StepRecord>) => {
    steps[name] = { ...(steps[name] ?? { status: "running", startedAt: new Date().toISOString() }), ...rec };
    const stepsJson = JSON.stringify(steps);
    const saved = await retryDatabaseWrite(() => c.db.generationJob.updateMany({
      where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1 }, data: { currentStep: name, stepsJson },
    }));
    if (!saved.count) throw new LostGenerationClaim();
  };

  let qaIdentityClaim: BoardWizardIdentityClaim | null = null;
  let canonicalReuseClaim = false;
  let identityArtCache: IdentityArtCache | undefined;
  let identityPreflightProof: LocalPatchIdentityPreflightProof | undefined;
  try {
    // Resolve every pinned version before any billable identity/patch work.
    // A missing historical definition must never silently use today's board.
    for (const gs of game.scenes) sceneBySlug(gs.sceneSlug, gs.sceneVersion);
    const contentVersion = localPatch ? game.scenes[0]?.sceneVersion : undefined;
    if (localPatch && localPatchFamilyForVersion(contentVersion)?.capabilities.refreshedIdentity) identityArtCache = new Map();
    const preflightIdentity = async () => {
      if (localPatch) identityPreflightProof = await preflightLocalPatchIdentity(c, gameId, undefined, identityArtCache,
        identityPreflightProof, heldIdentity);
      else await preflightBoardConditionedWizard(c, gameId);
    };
    if (localPatch || boardWizardEnabled()) await preflightIdentity();
    // ── Step 1: avatar ──
    await mark("avatar", { status: "running", startedAt: new Date().toISOString() });
    const child = await c.db.childProfile.findUniqueOrThrow({ where: { id: game.childProfile.id } });
    if (localPatch && (contentVersion === 8 || contentVersion === 9)) {
      const { requireCanonicalIdentityReuse, finishCanonicalIdentityReuse } = await import("./local-patch-identity-reuse");
      canonicalReuseClaim = true;
      const reused = await requireCanonicalIdentityReuse(c, { gameId, allowPendingAgeReview: true });
      if (reused) {
        await finishCanonicalIdentityReuse(c, { gameId, jobId: job.id, jobAttempt: job.attempts + 1 }, { deadlineAt: options.hardDeadlineAt });
        return; // Reused portrait; v9 buys its own corrected-age review, never another portrait.
      }
      canonicalReuseClaim = false;
    }
    if ((localPatch || boardWizardEnabled()) && game.ownerId) qaIdentityClaim = {
      gameId, jobId: job.id, jobAttempt: job.attempts + 1, styleVersion: game.styleVersion, ownerId: game.ownerId,
      childId: child.id, photoAssetId: child.originalPhotoAssetId ?? "", avatarAssetId: child.avatarAssetId, identityAssetId: child.identityAssetId,
      childName: child.displayName, ageYears: child.ageYears,
    };
    // Current deployment-owned original people are mandatory for QA identity.
    // Missing/corrupt references hold this route; never substitute boardStyle's
    // legacy optional HTTP crop or a generic portrait prompt.
    // An interrupted identity/review keeps the exact original style recipe.
    // Upgrading the default must not replace a purchased v1 atlas with v2 pixels.
    const sourceRelease = qaIdentityClaim && localPatch ? await identitySourceReleaseOf(c.db, gameId) : null;
    if (sourceRelease && !localPatchFamilyForVersion(contentVersion)?.capabilities.fullSourceIdentity) throw Error("Full-source identity requires a qualified pinned collection");
    if (contentVersion === DETECTIVES_SCENE_VERSION && !sourceRelease) throw Error("Detective identity requires its pinned full-source contract");
    let retainedIdentityStyleVersion;
    if (qaIdentityClaim && child.identityAssetId) {
      const retained = await c.db.auditLog.findFirst({ where: { action: "sheet:painted", entityId: child.identityAssetId, entityType: "Asset" }, orderBy: { createdAt: "desc" } });
      retainedIdentityStyleVersion = identityProvenanceSchema.parse(JSON.parse(retained?.metaJson ?? "{}").identityProvenance).style.version;
    }
    const identityWorld = localPatch && contentVersion && timeEntry(contentVersion, game.scenes[0]!.sceneSlug) ? "time-travel" : localPatch && worldForBoard(game.scenes[0]!.sceneSlug)?.slug === "kingdom" ? "kingdom" : "journey";
    const render = qaIdentityClaim && identityWorld === "time-travel"
      ? await timelineRenderFor(c.db, gameId, game.scenes[0]!.sceneSlug) : undefined;
    let identityStyle: Awaited<ReturnType<typeof buildBoardWizardIdentityStyle>> | null = null;
    try {
      // A new v12 identity takes the chosen prompt release: v16/v17 draw the sheet's
      // hair from the photograph (v5) instead of v4's default broad dark curls.
      if (qaIdentityClaim) identityStyle = await buildBoardWizardIdentityStyle(undefined, retainedIdentityStyleVersion ?? (sourceRelease ? "board-matched-identity/v6" : contentVersion === 12
        ? isAgeBodyPromptRelease(env().LOCAL_PATCH_PROMPT_RELEASE) ? "board-matched-identity/v5" : "board-matched-identity/v4"
        : isRefreshedCollectionVersion(contentVersion) ? "board-matched-identity/v3" : undefined), identityWorld, identityArtCache,
        contentVersion === DETECTIVES_SCENE_VERSION || (contentVersion === 12 && identityWorld === "time-travel")
          ? { sceneVersion: contentVersion, render } : undefined);
    } finally {
      // Release the full public masters before reading private reference photos
      // or dispatching providers. Later preflights revalidate without retaining.
      identityArtCache?.clear(); identityArtCache = undefined;
    }
    const initialIdentityAttempt = localPatch && steps.firstIdentityRetry && !steps.paidPhotoRestart
      ? await recoveredFirstAttempt(c, gameId, child.originalPhotoAssetId ?? "", steps.firstIdentityRetry)
      : localPatch ? firstIdentityAttempt(steps, child.originalPhotoAssetId ?? "") : 1;
    const avatarValid = child.avatarAssetId ? (await c.db.asset.findUnique({ where: { id: child.avatarAssetId } }))?.status === "READY" : false;
    if (!avatarValid) {
      if (status !== "AVATAR_GENERATING") await transitionGame(c, gameId, "AVATAR_GENERATING", SYSTEM);
      if (!child.originalPhotoAssetId) {
        await transitionGame(c, gameId, "NEEDS_NEW_PHOTO", SYSTEM, { reason: "no original photo" });
        await mark("avatar", { status: "failed", error: "no original photo", finishedAt: new Date().toISOString() });
        await sendAdminAlert(c, { gameId, kind: "needs-new-photo", error: "no original photo" }).catch((e: unknown) => console.error(`[admin-alert] ${gameId}:`, e));
        await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1 }, data: { status: "FAILED", lastError: "no original photo" } }));
        return;
      }
      const original = await c.db.asset.findUniqueOrThrow({ where: { id: child.originalPhotoAssetId } });
      const photo = await readAssetBuffer(c, original.id);
      const crop = child.photoCropJson ? (JSON.parse(child.photoCropJson) as CropBox) : null;
      const qaStyleContract = identityStyle ? { version: identityStyle.version, catalogSha256: identityStyle.catalogSha256, atlasSha256: identityStyle.atlasSha256, ...(render ? { render } : {}) } : undefined;
      const request = { originalPhoto: photo, mimeType: original.mimeType, crop, childName: child.displayName, ageYears: child.ageYears,
        styleRef: identityStyle?.png ?? (mockWizard ? undefined : await boardStyle(c, game.scenes)), qaStyleContract,
        ...(localPatch && options.hardDeadlineAt !== undefined ? { deadlineAt: options.hardDeadlineAt - 25_000 } : {}) };
      if (qaIdentityClaim && !c.avatars.createCharacter) throw new Error("QA identity requires the board-matched character provider; avatar fallback is forbidden");
      if (c.avatars.createCharacter) {
        if (qaIdentityClaim) {
          if (localPatch) requireLocalPatchIdentityTime(options.hardDeadlineAt, 175_000);
          const provenance = identityProvenanceSchema.parse({ promptVersion: (trial || production) && env().LOCAL_PATCH_IDENTITY_SOURCE === FACE_CROP
            ? FACE_IDENTITY26.prompt : qaCharacterPromptVersion(qaStyleContract!.version), quality: "medium", photoAssetId: original.id,
            photoSha256: sha256Bytes(photo), crop, ageYears: child.ageYears, style: qaStyleContract });
          const dispatch = await identityDispatch(c, qaIdentityClaim, provenance, photo, initialIdentityAttempt,
            { childId: child.id, name: child.displayName });
          const persisted = await generateBoardWizardIdentity(c, qaIdentityClaim, {
            model: dispatch.model,
            fingerprint: dispatch.fingerprint,
            attempt: initialIdentityAttempt,
            reserve: () => reserveBoardWizardIdentity(c, gameId, dispatch.fingerprint, initialIdentityAttempt),
            generate: async () => {
              const character = await c.avatars.createCharacter!({ ...request, ...dispatch.input,
                ...(dispatch.model === IMAGE26 ? { deferCapacity: true } : {}) });
              if (!isLocalPatchAdvisoryVersion(contentVersion)) return character;
              return { ...character, avatarPng: await avatarDisplayFromSheet(character.sheetPng, character.sheetWidth), avatarWidth: 512, avatarHeight: 512 };
            },
            provenance,
          });
          if (!persisted) return; // Held/deleted/stale identity must never reach legacy retries.
        } else {
        // One drawing of the child in the worlds own style, from several angles:
        // the reference every hiding spot is painted from, which is what keeps
        // her the same child in nine worlds. The cover avatar is cut from it.
        const character = await c.avatars.createCharacter(request);
        const sheet = await storeAsset(c, {
          ownerId: child.ownerId,
          type: "IDENTITY_SHEET",
          visibility: "PRIVATE",
          buffer: character.sheetPng,
          mimeType: "image/png",
          width: character.sheetWidth,
          height: character.sheetHeight,
          provider: c.avatars.id,
          providerRequestId: character.providerRequestId,
          costCents: character.costCents,
        });
        // The sheet's exact charge, usage and unknown-charge state live in the
        // audit log: Asset has no usage column and a migration is not on the
        // table. An answer without usage is an unknown charge, not a free one.
        await audit(c, SYSTEM, "sheet:painted", "Asset", sheet.id, {
          gameId,
          promptVersion: CHARACTER_PROMPT_VERSION,
          ageYears: child.ageYears,
          costCents: character.costCents,
          costUnknown: character.costUnknown ?? undefined,
          usage: character.usage ?? null,
          model: character.model,
          requestId: character.providerRequestId ?? null,
        });
        const avatarAsset = await storeAsset(c, {
          ownerId: child.ownerId,
          type: "AVATAR",
          visibility: "GAME",
          buffer: character.avatarPng,
          mimeType: "image/png",
          width: character.avatarWidth,
          height: character.avatarHeight,
          provider: c.avatars.id,
          providerRequestId: character.providerRequestId,
          costCents: 0,
        });
        await retryDatabaseWrite(() => c.db.childProfile.update({ where: { id: child.id }, data: { avatarAssetId: avatarAsset.id, identityAssetId: sheet.id } }));
        }
      } else {
        const out = await c.avatars.createAvatar(request);
        const avatarAsset = await storeAsset(c, {
          ownerId: child.ownerId,
          type: "AVATAR",
          visibility: "GAME",
          buffer: out.png,
          mimeType: "image/png",
          width: out.width,
          height: out.height,
          provider: c.avatars.id,
          providerRequestId: out.providerRequestId,
          costCents: out.costCents,
        });
        await retryDatabaseWrite(() => c.db.childProfile.update({ where: { id: child.id }, data: { avatarAssetId: avatarAsset.id } }));
      }
    } else if (!qaIdentityClaim && (status === "PAID" || status === "NEEDS_NEW_PHOTO" || status === "GENERATION_FAILED")) {
      await transitionGame(c, gameId, "AVATAR_GENERATING", SYSTEM);
    }
    if (!qaIdentityClaim) await mark("avatar", { status: "done", finishedAt: new Date().toISOString() });

    if (qaIdentityClaim) {
      const current = await c.db.childProfile.findUniqueOrThrow({ where: { id: child.id } });
      if (!current.identityAssetId || !current.avatarAssetId || !identityStyle) throw new Error("QA identity is not ready for review");
      const publicationClaim = { ...qaIdentityClaim, identityAssetId: current.identityAssetId, avatarAssetId: current.avatarAssetId };
      if (localPatch && (contentVersion === 9 || contentVersion === 10 || isRefreshedCollectionVersion(contentVersion) || contentVersion === DETECTIVES_SCENE_VERSION)) {
        const { selectBestIdentity } = await import("./identity-best-of-two");
        const selected = await selectBestIdentity(c, publicationClaim, { atlas: identityStyle.png, contentVersion, render,
          deadlineAt: options.hardDeadlineAt, preflight: preflightIdentity, initialIdentityAttempt });
        if (selected) await finishLocalPatchIdentity(c, selected, identityStyle.catalogSha256);
        return;
      }
      const painted = await c.db.auditLog.findFirst({ where: { action: "sheet:painted", entityId: current.identityAssetId, entityType: "Asset" }, orderBy: { createdAt: "desc" } });
      const provenance = identityProvenanceSchema.parse(JSON.parse(painted?.metaJson ?? "{}").identityProvenance);
      const gate = await reviewBoardWizardIdentity({ db: c.db, apiKey: env().OPENAI_API_KEY!,
        budget: boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(c.db))),
        beforeDispatch: async () => {
          await preflightIdentity();
          await withBoardWizardIdentityClaim(c, publicationClaim, async () => undefined);
          if (localPatch) requireLocalPatchIdentityTime(options.hardDeadlineAt, 115_000);
        },
        write: work => withBoardWizardIdentityClaim(c, publicationClaim, work),
      }, { gameId, identityAssetId: current.identityAssetId, sheet: await readAssetBuffer(c, current.identityAssetId),
        photo: await readAssetBuffer(c, current.originalPhotoAssetId!), atlas: identityStyle.png, provenance, contentVersion,
        ...(localPatch && options.hardDeadlineAt !== undefined ? { deadlineAt: options.hardDeadlineAt } : {}) });
      if (!identityReceiptReadyForPublication(gate, contentVersion)) { await holdBoardWizardIdentity(c, publicationClaim, "identity-style-review-required"); return; }
      if (localPatch) await finishLocalPatchIdentity(c, publicationClaim, identityStyle.catalogSha256);
      else await enrollBoardConditionedWizard(c, gameId, job.id, qaIdentityClaim.jobAttempt);
      return; // The resumable QA queue owns the frozen board path from here.
    }

    // ── Step 2: targets ──
    await mark("targets", { status: "running", startedAt: new Date().toISOString() });
    const current = statusOf(await c.db.game.findUniqueOrThrow({ where: { id: gameId }, select: { status: true } }));
    if (current === "AVATAR_GENERATING" || current === "NEEDS_REGENERATION") await transitionGame(c, gameId, "TARGETS_GENERATING", SYSTEM);
    const refreshedChild = await c.db.childProfile.findUniqueOrThrow({ where: { id: game.childProfile.id } });
    const avatarPng = await readAssetBuffer(c, refreshedChild.avatarAssetId as string);

    // Painting the child into a world needs the identity sheet, not the round avatar.
    const canPatch = Boolean(c.avatars.editSlotCrop) && Boolean(refreshedChild.identityAssetId);
    const reference = canPatch ? await readAssetBuffer(c, refreshedChild.identityAssetId as string) : null;
    const variants: Variant[] = flag("GENERATION_BOTH_VARIANTS") ? ["A", "B"] : ["A"];
    const outcomes: PatchOutcome[] = [];
    // A legacy worker could have stopped between dispatch and its result.
    // Reconcile that marker before starting work on any other variant.
    if (canPatch && await c.db.targetVariantAsset.findFirst({
      where: { targetInstance: { gameScene: { gameId } }, status: { notIn: ["GENERATED", "APPROVED"] },
        variant: { in: variants }, lastError: SLOT_PURCHASE_PENDING }, select: { id: true },
    })) throw new Error(SLOT_PURCHASE_PENDING);

    // Spend already booked to this game, across every tick that has run.
    const spentSoFar = (await c.db.targetVariantAsset.aggregate({ where: { targetInstance: { gameScene: { gameId } } }, _sum: { costCents: true } }))._sum.costCents ?? 0;
    const budgetCents = MAX_CENTS_PER_WORLD() * Math.max(1, game.scenes.length / BOARDS_PER_WORLD);
    let overBudget = spentSoFar >= budgetCents;

    let ranOutOfTime = false;
    // Every unfinished hiding spot of every world, painted `GENERATION_CONCURRENCY`
    // at a time. The provider's rate limiter paces the image calls; the budget
    // and the deadline are checked before each spot starts, so a pool of four
    // never starts more than the slice can pay for or finish.
    const work: Array<{ gs: (typeof game.scenes)[number]; def: ReturnType<typeof sceneBySlug>; target: ReturnType<typeof sceneBySlug>["targets"][number] }> = [];
    for (const gs of game.scenes) {
      const def = sceneBySlug(gs.sceneSlug, gs.sceneVersion);
      for (const target of def.targets) work.push({ gs, def, target });
    }
    const spentNow = () => spentSoFar + outcomes.reduce((n, o) => n + o.newCostCents, 0);
    const paintOne = async ({ gs, def, target }: (typeof work)[number]) => {
      if (ranOutOfTime || overBudget) return;
      if (options.deadlineAt && Date.now() > options.deadlineAt) { ranOutOfTime = true; return; }
      const row =
        gs.targets.find((t) => t.targetId === target.id) ??
        (await retryDatabaseWrite(() => c.db.targetInstance.create({
          data: { id: newId("tgt"), gameSceneId: gs.id, targetId: target.id, targetType: target.targetType, slotAId: target.slots[0].id, slotBId: target.slots[1].id },
        })));
      if (row.status === "GENERATED" || row.status === "APPROVED") return;
      if (canPatch && reference) {
        let spent = 0;
        let ok = 0;
        const mine: PatchOutcome[] = [];
        for (const variant of variants) {
          if (stop) return;
          // Cheap first, careful on the retry. Most hiding spots land on the
          // first roll, and at low quality that roll costs 2 cents instead of
          // 7; the ones that do not are exactly the awkward spots, and those
          // get the better model. Measured over one world: 26 of 27 spots at
          // low for $1.01, against $4.5 at medium — but a visible minority of
          // low patches come out soft or fragmentary, which is what the
          // retry is for.
          const quality = env().GENERATION_PATCH_RETRY_QUALITY && row.attempts > 0 ? env().GENERATION_PATCH_RETRY_QUALITY : undefined;
          const outcome = await generateSlotPatch(c, { targetInstanceId: row.id, scene: def, target, variant, reference, childName: refreshedChild.displayName, ageYears: refreshedChild.ageYears, ownerId: refreshedChild.ownerId, quality, matteQuality: env().GENERATION_MATTE_QUALITY, deadlineAt: options.hardDeadlineAt });
          outcomes.push(outcome);
          mine.push(outcome);
          spent += outcome.newCostCents;
          if (outcome.status === "GENERATED" || outcome.alreadyGenerated) ok++;
          // A pass deferred for lack of time ends the slice: the lease goes
          // back and the next tick resumes from what was kept.
          if (outcome.deferred) ranOutOfTime = true;
        }
        // One good hiding spot is a playable target; none is one a human must look at.
        const deferredOnly = mine.every((o) => o.deferred);
        await retryDatabaseWrite(() => c.db.targetInstance.update({
          where: { id: row.id },
          data: { spriteKind: "image", status: ok > 0 ? "GENERATED" : "NEEDS_REGENERATION", attempts: { increment: deferredOnly ? 0 : 1 }, costCents: { increment: Math.round(spent) } },
        }));
        // Heartbeat: a minute of painting must not let the lease go stale.
        await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: { id: jobId, status: "RUNNING", attempts: job.attempts + 1 }, data: { currentStep: "targets" } }));
        if (spentNow() >= budgetCents) overBudget = true;
        return;
      }
      const out = await c.avatars.createTargetSprite({ avatarPng, sceneSlug: def.slug, targetType: target.targetType, bodyTemplate: target.bodyTemplate, childName: refreshedChild.displayName });
      if (out.kind === "composed") {
        await retryDatabaseWrite(() => c.db.targetInstance.update({ where: { id: row.id }, data: { spriteKind: "composed", spriteAssetId: null, status: "GENERATED", attempts: { increment: 1 } } }));
      } else {
        const sprite = await storeAsset(c, { ownerId: refreshedChild.ownerId, type: "TARGET_SPRITE", visibility: "GAME", buffer: out.png, mimeType: "image/png", width: out.width, height: out.height, provider: c.avatars.id, providerRequestId: out.providerRequestId, costCents: out.costCents });
        await retryDatabaseWrite(() => c.db.targetInstance.update({ where: { id: row.id }, data: { spriteKind: "image", spriteAssetId: sprite.id, status: "GENERATED", attempts: { increment: 1 }, costCents: { increment: out.costCents } } }));
      }
    };
    const width = Math.max(1, env().GENERATION_CONCURRENCY);
    let next = 0, stop = false;
    // Drain any paid answers already arriving before recording a failure.
    // No sibling starts another item after the first failed persistence.
    const workers = await Promise.allSettled(Array.from({ length: Math.min(width, work.length) }, async () => {
      while (!stop && next < work.length) {
        const item = work[next++]!;
        try { await paintOne(item); }
        catch (error) { stop = true; throw error; }
      }
    }));
    for (const worker of workers) if (worker.status === "rejected") throw worker.reason;
    // Only once every hiding spot in a world landed. Marking the world
    // GENERATED with a target still missing is what let a board ship with the
    // child absent from it.
    if (!ranOutOfTime && !overBudget) {
      for (const gs of game.scenes) {
        const left = await c.db.targetInstance.count({ where: { gameSceneId: gs.id, status: { notIn: ["GENERATED", "APPROVED"] } } });
        await retryDatabaseWrite(() => c.db.gameScene.update({ where: { id: gs.id }, data: { generationStatus: left === 0 ? "GENERATED" : "NEEDS_REGENERATION" } }));
      }
    }
    if (outcomes.length > 0) {
      // Count what happened, not what is left over. A SKIPPED spot is one this
      // slice did not touch — counting it as generated made a slice that painted
      // nothing report a full board, and hid the failures underneath.
      const spent = outcomes.reduce((n, o) => n + o.newCostCents, 0);
      const generated = outcomes.filter((o) => o.status === "GENERATED").length;
      const failed = outcomes.filter((o) => o.status === "FAILED");
      const skipped = outcomes.filter((o) => o.status === "SKIPPED").length;
      console.log(
        `[generate] ${gameId}: ${generated} painted, ${failed.length} failed, ${skipped} skipped, ${(spent / 100).toFixed(2)} USD, ${Math.round(outcomes.reduce((n, o) => n + o.durationMs, 0) / 1000)}s`,
      );
      for (const f of failed) console.warn(`[generate] ${gameId}: ${f.sceneSlug}/${f.targetId}/${f.variant} failed${f.capped ? " (out of attempts)" : ""} - ${f.error}`);
      c.analytics.track("patches_generated", { generated, failed: failed.length, skipped, costCents: Math.round(spent) });
    }
    if (ranOutOfTime) {
      // Hand the lease back. Leaving it RUNNING would make the next tick wait
      // for the lease to go stale, so a game would advance one slice every six
      // minutes instead of continuously. Nothing is lost: the next tick resumes
      // at the next unfinished hiding spot.
      await mark("targets", { status: "running" });
      await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1 }, data: { status: "QUEUED", currentStep: "targets" } }));
      console.log(`[generate] ${gameId}: out of time, ${outcomes.length} hiding spots done this slice`);
      return;
    }
    // A spot that failed this slice but has attempts left is unfinished work, not
    // a result. Composing here is what shipped a world with a child missing.
    const outstanding = canPatch ? await spotsOutstanding(c, gameId, variants) : { retryable: 0, capped: 0 };
    if (overBudget) {
      const spent = spentSoFar + outcomes.reduce((n, o) => n + o.newCostCents, 0);
      console.warn(`[generate] ${gameId}: stopped at ${(spent / 100).toFixed(2)} USD (ceiling ${(budgetCents / 100).toFixed(2)}), ${outstanding.retryable + outstanding.capped} hiding spots unfinished`);
    } else if (outstanding.retryable > 0) {
      await mark("targets", { status: "running" });
      await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1 }, data: { status: "QUEUED", currentStep: "targets" } }));
      console.log(`[generate] ${gameId}: ${outstanding.retryable} hiding spots still to retry, handing back for the next tick`);
      return;
    }
    await mark("targets", { status: "done", finishedAt: new Date().toISOString(), error: outstanding.capped > 0 ? `${outstanding.capped} hiding spots out of attempts` : undefined });

    // ── Step 3: compose ──
    await mark("compose", { status: "running", startedAt: new Date().toISOString() });
    await transitionGame(c, gameId, "SCENES_COMPOSING", SYSTEM);
    const config = await persistGameConfig(c, gameId);
    await mark("compose", { status: "done", finishedAt: new Date().toISOString() });

    // ── Step 4: automated QA ──
    await mark("qa", { status: "running", startedAt: new Date().toISOString() });
    // automatedQa checks the shapes it is given; it cannot know a target fell back
    // to a procedural sprite because the painter gave up on it. That is exactly
    // the case a human has to see, so it is added here where the count is known.
    const unfinished = overBudget ? outstanding.retryable + outstanding.capped : outstanding.capped;
    const unjudged = canPatch ? await spotsUnjudged(c, gameId) : 0;
    const problems = [
      ...automatedQa(config),
      ...(unfinished > 0 ? [`${unfinished} hiding spots could not be painted and fell back to a drawn sprite${overBudget ? " (the world reached its spending ceiling)" : ""}`] : []),
      ...(unjudged > 0 ? [`${unjudged} hiding spots were never checked against the child — nothing confirmed the picture is her`] : []),
    ];
    if (problems.length > 0) await retryDatabaseWrite(() => c.db.game.update({ where: { id: gameId }, data: { lastError: problems.join("; ") } }));
    await transitionGame(c, gameId, "QA_PENDING", SYSTEM, problems.length > 0 ? { problems } : undefined);
    await mark("qa", problems.length > 0 ? { status: "done", finishedAt: new Date().toISOString(), error: problems.join("; ") } : { status: "done", finishedAt: new Date().toISOString() });
    const auto = c.autoApprove ?? flag("QA_AUTO_APPROVE");
    // A clean game may go out on its own anywhere. A game with problems goes
    // out on its own only where the buyers are the testers: the container's
    // deliverWithProblems requires a SEPARATE explicit diagnostic opt-in on QA.
    // By default even QA waits for a person, and that person is told.
    if (auto && (problems.length === 0 || c.deliverWithProblems)) {
      await audit(c, SYSTEM, "qa:auto-approved", "Game", gameId, problems.length > 0 ? { problems } : undefined);
      await publishGame(c, gameId, SYSTEM);
      if (problems.length > 0) await sendAdminAlert(c, { gameId, kind: "delivered-with-problems", problems });
    } else if (problems.length > 0) {
      await transitionGame(c, gameId, "MANUAL_REVIEW", SYSTEM, { problems });
      await sendAdminAlert(c, { gameId, kind: "held-for-review", problems });
    }
    await retryDatabaseWrite(() => c.db.generationJob.updateMany({ where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1 }, data: { status: "DONE", currentStep: null } }));
  } catch (err) {
    // Losing the status CAS is not a failed image. In particular, never let
    // this stale invocation mark the replacement worker's game/job FAILED.
    // Release only our own lease; the next tick re-reads eligibility normally.
    if (err instanceof LostGenerationClaim) return;
    if (err instanceof GameStatusConflict) {
      await retryDatabaseWrite(() => c.db.generationJob.updateMany({
        where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1 },
        data: { status: "QUEUED", currentStep: null },
      }));
      return;
    }
    // A pause is not a failure, at any stage.
    //
    // The enrolled board slice already knew that, but the identity stage did
    // not: a ceiling reached AFTER a paid identity sheet, on the way into review
    // or enrolment, arrived here and was written down as
    // `identity-enrollment-failed` - which holds the identity and parks the game
    // in MANUAL_REVIEW. The sheet was already bought and nothing had gone wrong
    // with it, so lifting the ceiling should carry on rather than need a person.
    if (err instanceof GenerationPaused || err instanceof LocalPatchIdentityDeferred) {
      console.warn(`[generate] ${gameId}: ${err.message} - leaving the job for the next tick`);
      // Fenced on the attempt THIS invocation claimed. Matching on the id alone
      // let a worker whose lease had already been taken put the replacement
      // worker's live job back in the queue on its way out, and the replacement
      // then failed its own RUNNING fence on the next write. `stepsJson` is
      // deliberately not part of the fence: the outer pipeline rewrites it
      // legitimately while it works.
      const released = await retryDatabaseWrite(() => c.db.generationJob.updateMany({
        where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1 },
        data: { status: "QUEUED", currentStep: null, lastError: err.message },
      }));
      if (!released.count) console.warn(`[generate] ${gameId}: paused, but the job belongs to another worker now - left alone`);
      return;
    }
    if (canonicalReuseClaim) {
      // Reuse returns before qaIdentityClaim exists. Its provider may finish
      // after takeover, so neither the failure row nor the game transition may
      // fall through to the legacy, unfenced catch below.
      const message = err instanceof Error ? err.message : String(err);
      const recorded = await withTransactionRetry(c.db, async tx => {
        const failed = await tx.generationJob.updateMany({ where: {
          id: job.id, gameId, status: "RUNNING", attempts: job.attempts + 1, currentStep: "avatar",
          game: { deletedAt: null, ownerId: game.ownerId, childProfileId: game.childProfile!.id,
            styleVersion: LOCAL_PATCH_STYLE, status: { in: ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"] } },
        }, data: { status: "FAILED", lastError: message } });
        if (!failed.count) return false;
        await tx.game.update({ where: { id: gameId }, data: { lastError: message } });
        const tc = { ...c, db: tx as Container["db"] };
        const current = statusOf(await tx.game.findUniqueOrThrow({ where: { id: gameId }, select: { status: true } }));
        if (canTransition(current, "GENERATION_FAILED")) await transitionGame(tc, gameId, "GENERATION_FAILED", SYSTEM, { error: message });
        else if (current === "PAID") await transitionGame(tc, gameId, "MANUAL_REVIEW", SYSTEM, { error: message });
        return true;
      });
      if (!recorded) { console.warn(`[generate] ${gameId}: canonical identity worker lost its claim; replacement left untouched`); return; }
      c.analytics.track("generation_failed", { gameId, reason: message.slice(0, 80) });
      await sendAdminAlert(c, { gameId, kind: "generation-failed", error: message }).catch((e: unknown) => console.error(`[admin-alert] ${gameId}:`, e));
      return;
    }
    if (qaIdentityClaim) {
      await holdBoardWizardIdentity(c, qaIdentityClaim, "identity-enrollment-failed");
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(`generation pipeline failed for ${gameId}:`, err);
    // A stale worker may report an error after a lease takeover. The status,
    // the error and its audit must belong to this exact claim or none do.
    const recorded = await withTransactionRetry(c.db, async tx => {
      const failed = await tx.generationJob.updateMany({ where: {
        id: job.id, gameId, status: "RUNNING", attempts: job.attempts + 1,
        game: { deletedAt: null, status: { notIn: ["READY", "DELIVERED", "DELETED"] } },
      }, data: { status: "FAILED", lastError: message } });
      if (!failed.count) return false;
      const now = statusOf(await tx.game.update({ where: { id: gameId }, data: { lastError: message }, select: { status: true } }));
      if (canTransition(now, "GENERATION_FAILED")) await transitionGame(c, gameId, "GENERATION_FAILED", SYSTEM, { error: message }, tx);
      else if (now === "PAID") await transitionGame(c, gameId, "MANUAL_REVIEW", SYSTEM, { error: message }, tx);
      return true;
    });
    if (!recorded) return;
    c.analytics.track("generation_failed", { gameId, reason: message.slice(0, 80) });
    // The admins hear about a crash even when nobody is watching the admin page.
    await sendAdminAlert(c, { gameId, kind: "generation-failed", error: message }).catch((e: unknown) => console.error(`[admin-alert] ${gameId}:`, e));
  } finally {
    identityArtCache?.clear();
  }
}

/** Every cent the painter and the judge put on the account since midnight UTC. */
async function spentTodayCents(c: Container): Promise<number> {
  return (await dailyGenerationSpend(c.db)).totalCents;
}

/**
 * A piece of the child's first world, as the style her drawing has to match.
 *
 * Described only in words the model drew a soft, nearly photographic child, who
 * then had to be painted into saturated gouache: she looked pasted on, and the
 * inpaints were rejected for it. Showing it one board fixes both. Never fatal —
 * a missing board file must not stop a paid game, it only costs the guidance.
 */
async function boardStyle(c: Container, scenes: Array<{ sceneSlug: string; sceneVersion: number }>): Promise<Buffer | undefined> {
  const first = scenes[0];
  if (!first) return undefined;
  try {
    const def = sceneBySlug(first.sceneSlug, first.sceneVersion);
    const target = def.targets[0];
    if (!target) return undefined;
    const art = await loadSceneArt(c.appUrl, def.art.base, def.art.sha256);
    return await styleReference(art, { width: def.art.width, height: def.art.height }, slotOf(target, "A"));
  } catch (err) {
    console.warn("[generate] no style reference for the character sheet:", err instanceof Error ? err.message : err);
    return undefined;
  }
}

/** Cheap structural checks — a human still looks before READY unless auto-approve is on. */
export function automatedQa(config: unknown): string[] {
  const parsed = GameConfigSchema.safeParse(config);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  const problems: string[] = [];
  for (const scene of parsed.data.scenes) {
    if (scene.targets.length !== 3) problems.push(`${scene.slug}: expected 3 targets`);
    for (const t of scene.targets) {
      for (const s of t.slots) {
        if (s.x < 0.02 || s.x > 0.98 || s.y < 0.02 || s.y > 0.98) problems.push(`${scene.slug}/${t.id}: slot ${s.id} too close to the edge`);
      }
      // Check every sprite that can actually be drawn, not just the default:
      // a per-variant slot patch belongs to one hiding spot (spriteByVariant).
      const drawn: [string, typeof t.sprite][] = [["sprite", t.sprite]];
      if (t.spriteByVariant?.A) drawn.push(["variant A", t.spriteByVariant.A]);
      if (t.spriteByVariant?.B) drawn.push(["variant B", t.spriteByVariant.B]);
      for (const [label, sprite] of drawn) {
        if (sprite.kind !== "image") continue;
        if (!sprite.url) problems.push(`${scene.slug}/${t.id}: ${label} has no url`);
        if (!sprite.rect) continue;
        const r = sprite.rect;
        if (r.x + r.w > 1.0001 || r.y + r.h > 1.0001) problems.push(`${scene.slug}/${t.id}: ${label} patch extends outside the scene`);
        // Without these a tap on the child's head misses (see target-geometry).
        if (!sprite.hitRect) problems.push(`${scene.slug}/${t.id}: ${label} patch has no hitRect`);
        if (!sprite.anchor) problems.push(`${scene.slug}/${t.id}: ${label} patch has no head anchor`);
        const hit = sprite.hitRect;
        if (hit && (hit.x < r.x - 0.001 || hit.y < r.y - 0.001 || hit.x + hit.w > r.x + r.w + 0.001 || hit.y + hit.h > r.y + r.h + 0.001)) {
          problems.push(`${scene.slug}/${t.id}: ${label} hitRect is not inside the patch`);
        }
        const a = sprite.anchor;
        if (a && hit && (a.x < hit.x - 0.001 || a.x > hit.x + hit.w + 0.001 || a.y < hit.y - 0.001 || a.y > hit.y + hit.h + 0.001)) {
          problems.push(`${scene.slug}/${t.id}: ${label} head anchor is outside the hitRect`);
        }
      }
    }
  }
  if (!parsed.data.child.avatarUrl) problems.push("missing avatar");
  return problems;
}
