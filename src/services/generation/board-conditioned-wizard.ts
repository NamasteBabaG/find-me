import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { readDetectivesCompletionBudget } from "./detectives-completion-budget";
import { readQaCompletionCapacity } from "./qa-completion-capacity";
import { readQaFiveCompletionBudget } from "./qa-five-dollar-completion";
import { readLeanCapacityRecoveryBudget } from "./lean-capacity-recovery";
import { readLeanCompletionBudget } from "./lean-completion-budget";
import { localPatchFamilyForVersion } from "../../domain/scene/local-patch-family";
import { dailyGenerationSpend } from "./daily-generation-spend";
import { qaSandboxTrafficOpen, qaSandboxTrafficRequired } from "./qa-sandbox-traffic";
import type { IdentityCapacityBinding } from "./local-patch-image-capacity";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import sharp from "sharp";
import type { Container } from "../container";
import { env, spendGuard } from "../../lib/env";
import { IMAGE26 } from "../../domain/generation/planner/image26";
import { verifiedRetryOrder, paidOrderPermitsSpend, productionPaidOrder, spendAllowedFor, underDailyCeiling } from "../../domain/spend-policy";
import { engineEnvironment } from "../../lib/engine-env";
import { composeGame, composeScene, composeWorld } from "../../domain/game/compose";
import { GameConfigSchema } from "../../domain/game/config";
import { sceneBySlug } from "../scene-catalog.service";
import { worldBySlug } from "../world-catalog.service";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { PrismaBoardConditionedCheckpointStore, boardConditionedCheckpointKeys } from "../../infra/db/board-conditioned-checkpoints";
import { BudgetedOpenAiFixedSourceProvider, type FixedSourcePolicy } from "../../infra/generation/openai-fixed-source";
import { BudgetedBoardPoseObserver, BoardPoseObservationError, prepareBoardPoseObservation, type BoardPoseObserverPolicy } from "../../infra/generation/board-pose-observer";
import { boardConditionedCatalogSchema, readBoardConditionedCatalog, loadBoardConditionedCatalogBoard } from "./board-conditioned-catalog";
import { boardConditioningHash, prepareBoardConditionedSource } from "./board-conditioned-source";
import { generateBoardConditionedAppearances, type BoardConditionedCheckpointStore } from "./board-conditioned-generation";
import { prepareBoardConditionedPlayerBoard, bindBoardConditionedPlayerGame, type BoardConditionedPrivateAsset } from "./board-conditioned-player";
import { boardWizardBudget, BOARD_WIZARD_CAP_MICRO_USD, type BoardWizardReservationHeadroom } from "./board-wizard-budget";
import { oneHideReservationCap, readOwnerHideBudgetGrant } from "./one-hide-owner-record";
import { type BudgetJson, type WorldBudgetOptions } from "./world-budget";
import { auditWorldBudget } from "../../domain/generation/world-budget";
import { sha256Bytes } from "./fixed-sprite";
import type { Actor } from "../audit.service";
import { purgeAdminAlertNotifications } from "../admin-alert-deletion";
import { deleteAdventureAlbum } from "../adventure-album.service";
import { boardWizardVisualKeys, judgeBoardWizardAppearance } from "./board-wizard-visual-judge";
import { boardWizardContextKey, prepareBoardWizardReviews } from "./board-wizard-review-input";
import { BOARD_WIZARD_IDENTITY_VERSION, normalizeBoardWizardIdentity } from "./board-wizard-identity";
import { needsBoardStandingRemeasurement } from "./board-wizard-remeasurement";
import { needsBoardSourceRemeasurement } from "./board-wizard-source-remeasurement";
import { requireBoardWizardIdentityApproval } from "./board-wizard-identity-gate";
import { readBoardWizardBudgetExtension } from "./board-wizard-budget-extension";
import { readLocalPatchEmergencyBudget } from "./local-patch-budget-recovery";
import { readNewQaWorldBudget } from "./local-patch-qa-budget";
import { readLeanWorldBudget } from "./lean-release";
import { readKingdomGenerationBudget } from './kingdom-generation-release';
import { readWorldCostRuleBudget } from "./world-cost-rule";
import { recoverBoardOccludedUpperBody, type BoardUpperBodyRecoveryRequest } from "./board-upper-body-recovery";
import { prepareBoardUpperBodyRecoveryPlayerBoard, bindBoardUpperBodyRecoveryPlayerGame } from "./board-conditioned-player";

/** Distinct from the admin probe and legacy fixed import: never published automatically. */
export const BOARD_WIZARD_STYLE = "fixed-sprite-board-wizard-v1";
/** Re-evaluate old failed measurements once after a deterministic geometry fix. */
export const BOARD_WIZARD_GEOMETRY_REVISION = "authored-local-upper-body-pocket/v1";
export const BOARD_WIZARD_SOURCE_POLICY: FixedSourcePolicy = { quality: "medium", reserveMicroUsd: 200_000, providerNamespace: "openai:find-me-existing", timeoutMs: 120_000,
  rateCard: { id: "existing-reviewed-image2-5-8-30-microusd-v1", textInput: 5, imageInput: 8, imageOutput: 30 } };
export const BOARD_WIZARD_OBSERVER_POLICY: BoardPoseObserverPolicy = { reserveMicroUsd: 400_000, providerNamespace: "openai:find-me-existing", timeoutMs: 90_000 };
export const boardWizardEnabled = () => env().APP_ENV === "qa" && process.env.QA_BOARD_CONDITIONED_WIZARD === "true";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const visualSchema = z.object({ slotId: z.string(), patchAssetId: z.string(), patchSha256: digest, contextKey: z.string(), contextSha256: digest,
  recipe: z.object({ pose: z.string(), support: z.string(), occlusion: z.string(), occlusionMode: z.enum(["open", "clipped", "layer"]), comparators: z.string() }).strict(),
  state: z.enum(["pending", "pass", "review-required"]), verdict: z.enum(["ok", "bad", "unknown"]).optional(), reason: z.string().optional(), receiptKey: z.string().optional(), fingerprint: digest.optional(),
}).strict();
const progressSchema = z.object({ boardId: z.string(), state: z.enum(["pending", "geometry-ok", "needs-repair"]), reason: z.string().nullable(),
  attempts: z.number().int().min(0).max(2),
  awaitingMeasurement: z.boolean().optional(),
  geometryRevision: z.string().min(1).max(120).optional(),
  selectedSourceAttempt: z.union([z.literal(1), z.literal(2)]).optional(),
  previousSourceReplayed: z.boolean().optional(),
  derivationKey: z.string().min(1).max(240).optional(),
  remeasurements: z.array(z.object({ sourceAttempt: z.union([z.literal(1), z.literal(2)]), state: z.enum(["pending", "done"]),
    kind: z.literal("transport-recovery").optional(), approvalId: z.string().min(1).max(240).optional(),
  }).strict().refine(r => Boolean(r.kind) === Boolean(r.approvalId), "Transport recovery requires its approval identifier")).max(2).optional(),
  contractSha256: digest.optional(), assetIds: z.array(z.string()), playerBindingSha256: digest.optional(), visual: z.array(visualSchema).max(3),
}).strict().superRefine((board, ctx) => {
  const retries = board.remeasurements ?? [];
  if (board.awaitingMeasurement && (board.attempts === 0 || board.state !== "pending" || retries.some(r => r.state === "pending"))) {
    ctx.addIssue({ code: "custom", message: "Retained source measurement must use its existing pending attempt" });
  }
  if (new Set(retries.map(r => r.sourceAttempt)).size !== retries.length
    || retries.some(r => r.sourceAttempt > board.attempts || r.state === "pending" && (r.sourceAttempt !== board.attempts && !(board.previousSourceReplayed && r.sourceAttempt === 1 && board.attempts === 2) || board.state !== "pending"))) {
    ctx.addIssue({ code: "custom", message: "One remeasurement per retained source attempt; pending recovery cannot advance the source" });
  }
  if (board.selectedSourceAttempt !== undefined && (board.selectedSourceAttempt > board.attempts || board.state !== "geometry-ok")) {
    ctx.addIssue({ code: "custom", message: "A selected source must be a paid attempt with successful geometry" });
  }
});
const capsuleSchema = z.object({ version: z.literal("board-conditioned-wizard/v1"), gameId: z.string(), childProfileId: z.string(), ownerId: z.string(),
  identityAssetId: z.string(), identitySha256: digest, identitySourceSha256: digest, identityNormalization: z.literal(BOARD_WIZARD_IDENTITY_VERSION), avatarAssetId: z.string(), ageYears: z.number().int().min(2).max(10), childName: z.string(),
  catalog: boardConditionedCatalogSchema, catalogSha256: digest, capMicroUsd: z.literal(4_000_000), sourcePolicySha256: digest, observerPolicySha256: digest,
  boards: z.array(progressSchema).length(9), state: z.enum(["running", "held", "review-required"]), automaticRelease: z.literal(false),
}).strict().superRefine((record, ctx) => {
  if (new Set(record.boards.map(b => b.boardId)).size !== 9 || record.boards.some(b => !record.catalog.boards.some(c => c.boardId === b.boardId))) ctx.addIssue({ code: "custom", message: "Progress must cover the same nine frozen boards exactly" });
});
type Capsule = z.infer<typeof capsuleSchema>;
function demand(value: unknown, message: string): asserts value { if (!value) throw new Error(`BOARD_WIZARD: ${message}`); }

/**
 * Spend is PAUSED, not broken.
 *
 * The kill switch and the daily ceiling are both temporary and both expected,
 * and they used to arrive at the same catch as a corrupt capsule or a changed
 * identity - which parks the game in MANUAL_REVIEW and marks the capsule `held`.
 * Turning generation back on then did nothing, because a held capsule is not
 * resumed by a tick; somebody had to reconcile a job that had never gone wrong.
 *
 * A pause returns the lease and leaves everything exactly where it was.
 */
export class GenerationPaused extends Error {
  constructor(readonly why: "kill-switch" | "daily-ceiling" | "production-authority" | "qa-traffic-drain") {
    super(`BOARD_WIZARD: generation is paused (${why})`);
    this.name = "GenerationPaused";
  }
}
export function readBoardWizard(raw: string): Capsule {
  const envelope = JSON.parse(raw) as { boardWizard?: unknown };
  const record = capsuleSchema.parse(envelope.boardWizard);
  demand(boardConditioningHash(record.catalog) === record.catalogSha256, "Frozen catalog was changed");
  return record;
}
const scope = (gameId: string) => `${gameId}:board-wizard`;
function trialGameId(worldId: string) {
  const suffix = scope('');
  if (!worldId.endsWith(suffix) || worldId.length === suffix.length) throw Error('QA_TRIAL_PURCHASE_STOPPED');
  return worldId.slice(0, -suffix.length);
}
const assetId = (gameId: string, key: string) => `ast_bcw_${boardConditioningHash([gameId, key])}`;
const assetPath = (id: string) => `private/board-wizard/${id}.png`;
/** Exact authority precedence shared by purchases and display. Only explicitly
 * bound recovery grants raise a lean pin; ordinary defaults never do. */
export async function readBoardWizardBudgetAuthority(c: Container, worldId: string) {
  const kingdomCeiling = await readKingdomGenerationBudget(c.db, worldId);
  if (kingdomCeiling) return kingdomCeiling;
  // The explicit five-dollar completion of one existing game is read first and is
  // exclusive: it throws beside any other completion grant (never a sum or fallback).
  // world-cost-rule/v1 (a new Explorer or Journey Detective world) replaces the lean world's four dollars with its own six.
  return await readQaFiveCompletionBudget(c, worldId) ?? await readQaCompletionCapacity(c, worldId) ?? await readDetectivesCompletionBudget(c, worldId) ?? await readLeanCapacityRecoveryBudget(c, worldId) ?? await readLeanCompletionBudget(c, worldId)
    ?? await readWorldCostRuleBudget(c, worldId) ?? await readLeanWorldBudget(c, worldId)
    ?? await readNewQaWorldBudget(c, worldId) ?? await readLocalPatchEmergencyBudget(c, worldId)
    // The QA-only extension refuses to be read elsewhere; a launched production has none and keeps the default ceiling.
    ?? (env().APP_ENV === "qa" ? readBoardWizardBudgetExtension(c, worldId) : null);
}
type PendingGuard = Parameters<typeof PrismaWorldBudgetStore.withPendingGuard>[1];
/** paint-width/v1, for one new paint: `reservationHeadroom` is checked inside the ledger CAS;
 * `guardDailyCeiling` puts the daily ceiling in the same serializable transaction as the new hold. */
export type BoardWizardPaintGuards = { readonly reservationHeadroom?: BoardWizardReservationHeadroom; readonly guardDailyCeiling?: boolean };
function budgetOf(c: Container, attempt = 1, options: WorldBudgetOptions = {}, ownerBudgetAuthorizationSha256?: string, explicitGuard?: PendingGuard,
  paint: BoardWizardPaintGuards = {}) {
  const ceiling = env().GENERATION_DAILY_CENTS;
  const trial = env().QA_IMAGE26_TRIAL;
  // image26-production/v1: production has no trial seat. Every new pending entry in production is guarded instead
  // by the enrolled authority, the $6 world and the daily ceiling, all inside the same serializable reservation.
  const production = !trial && env().APP_ENV === "production";
  const pendingGuard: PendingGuard | undefined = explicitGuard ?? (paint.guardDailyCeiling && ceiling > 0 ? async () => {} : undefined);
  const store = pendingGuard || trial && (ceiling > 0 || qaSandboxTrafficRequired()) || production
    ? PrismaWorldBudgetStore.withPendingGuard(c.db, async (tx, prior) => {
      // Only a new pending entry passes through this callback. Retention
      // and settlement of already submitted work must remain possible.
      if (trial && !await (await import('./qa-trial-stop')).qaTrialReservationOpen(tx, trial, trialGameId(prior.worldId)))
        throw Error('QA_TRIAL_PURCHASE_STOPPED');
      if (production) await productionReservationOpen(c, tx, prior.worldId);
      if (pendingGuard) await pendingGuard(tx, prior);
      if (ceiling > 0 && (await dailyGenerationSpend(tx)).totalCents > ceiling) throw new GenerationPaused("daily-ceiling");
      // The last check on a new reservation. A refusal here rolls back the
      // ledger entry before any send. Earlier admissions keep their bounded
      // dispatch and retention windows, covered by the meter's drain reserve.
      if (trial && !await qaSandboxTrafficOpen()) throw new GenerationPaused("qa-traffic-drain");
    })
    : new PrismaWorldBudgetStore(c.db);
  return boardWizardBudget(new CasWorldBudgetRepository(store), attempt, options,
    worldId => readBoardWizardBudgetAuthority(c, worldId), async (worldId, request, snapshot) => {
      if (trial && await (await import('./qa-trial-stop')).qaTrialStopped(c.db, trial, trialGameId(worldId)))
        throw Error('QA_TRIAL_PURCHASE_STOPPED');
      return oneHideReservationCap(c.db, worldId, request, snapshot);
    },
    ownerBudgetAuthorizationSha256 === undefined ? undefined : (snapshot, baseCap) => readOwnerHideBudgetGrant(c.db, snapshot, ownerBudgetAuthorizationSha256, baseCap),
    env().APP_ENV === "qa" && env().QA_IMAGE26_TRIAL ? async (snapshot, request) =>
      (await import("./isolated-failures")).countIsolated(c.db, snapshot, request) : undefined,
    paint.reservationHeadroom);
}

/**
 * image26-production/v1, inside the reservation transaction of a new pending entry (the production twin of
 * `qaTrialReservationOpen`, with no seat and no $18 group cap): the world is a production enrollment whose authority
 * holds on this container's runtime, the ledger as written by this transaction is within the $6 world, and today's
 * spend, this entry included, is within GENERATION_DAILY_CENTS as read now (a production must have one: zero is
 * closed, not unlimited). A withdrawn authority or an exhausted or missing ceiling is a pause, so the pending entry
 * rolls back and the world resumes when they return.
 */
async function productionReservationOpen(c: Container, tx: Prisma.TransactionClient, worldId: string) {
  const gameId = trialGameId(worldId);
  const { image26EnrollmentOf } = await import("./image26-enrollment");
  const { PRODUCTION_AUTHORITY_HOLD, productionAuthorityLive, productionEnrollment } = await import("./image26-financial");
  const pin = productionEnrollment(await image26EnrollmentOf(tx, gameId));
  demand(pin && pin.gameId === gameId, "IMAGE26: a production reservation requires a production enrollment");
  if (!productionAuthorityLive(pin, { paymentId: c.payment.id, storageId: c.storage.id })) {
    console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} - reservation refused`);
    throw new GenerationPaused("production-authority");
  }
  const ceiling = env().GENERATION_DAILY_CENTS;
  if (!(ceiling > 0) || (await dailyGenerationSpend(tx)).totalCents > ceiling) throw new GenerationPaused("daily-ceiling");
  const { worldCeilingMicroUsdOf } = await import("./world-cost-rule");
  const written = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
  demand(written && await worldCeilingMicroUsdOf(tx, gameId) === 6_000_000 && !auditWorldBudget(written.snapshot, 6_000_000).overCapMicroUsd,
    "IMAGE26: a production reservation must stay within its $6 world");
  const unknowns = written.snapshot.requests.filter(request => request.state === "unknown");
  if (unknowns.length) {
    const { productionReviewReservesConfirmed } = await import("./structured-server-recovery");
    demand(await productionReviewReservesConfirmed(tx, gameId, unknowns.map(request => request.requestKey)),
      "IMAGE26: a production reservation must retain proof for every unknown review");
  }
}

type PendingSpend = { requestKey: string; operationFingerprint: string; scope?: "image" | "judge" } | IdentityCapacityBinding;

async function spendCheck(c: Container, ownerId: string, engine: "board-wizard" | "local-patch" = "board-wizard", gameId?: string, held?: PendingSpend) {
  demand((engine === "local-patch" ? engineEnvironment() : boardWizardEnabled()) && c.storage.id === "db", "QA generation is not explicitly enabled with durable storage");
  // A pause, not a fault: see GenerationPaused.
  if (env().GENERATION_ENABLED !== "on") throw new GenerationPaused("kill-switch");
  const trial = env().QA_IMAGE26_TRIAL;
  // image26-production/v1: without a trial, a production deployment admits a production enrollment instead.
  const production = !trial && env().APP_ENV === "production" && engine === "local-patch" && gameId
    ? (await import("./image26-financial")).productionEnrollment(await (await import("./image26-enrollment")).image26EnrollmentOf(c.db, gameId)) : null;
  demand(!c.avatars?.requiresImage26 || trial && engine === "local-patch" || production, "Image purchases require an enrolled synthetic trial");
  demand(env().GENERATION_PROVIDER === "openai" && env().GENERATION_MODEL === (trial || production ? IMAGE26 : "gpt-image-2")
    && env().GENERATION_QUALITY === "medium", "The wizard requires its exact enrolled MEDIUM identity model");
  if (production) {
    // The enrolled authority on this container's runtime; a withdrawn grant pauses the world, it never fails it.
    const { PRODUCTION_AUTHORITY_HOLD, productionAuthorityLive } = await import("./image26-financial");
    if (!productionAuthorityLive(production, { paymentId: c.payment.id, storageId: c.storage.id })) {
      console.warn(`[generate] ${gameId}: ${PRODUCTION_AUTHORITY_HOLD} - no spending`);
      throw new GenerationPaused("production-authority");
    }
    // A production has a daily ceiling; zero is closed, not unlimited.
    if (!(env().GENERATION_DAILY_CENTS > 0)) throw new GenerationPaused("daily-ceiling");
    const { image26Selection } = await import("./image26-enrollment");
    const g = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, select: { ownerId: true, deletedAt: true,
      searchLevel: true, scenes: { select: { sceneSlug: true, sceneVersion: true } }, orders: { include: { events: true } } } });
    const selection = image26Selection(g.scenes, g.searchLevel);
    demand(production.world === selection.world && production.level === selection.level &&
      !g.deletedAt && g.ownerId === ownerId && productionPaidOrder(g.orders, ownerId), "IMAGE26: invalid game or payment authority");
  }
  if (trial) {
    demand(env().APP_ENV === "qa" && engine === "local-patch" && gameId && c.payment.id === "mock", "IMAGE26: isolated QA only");
    const { image26EnrollmentOf, image26Selection } = await import("./image26-enrollment");
    const enrolled = await image26EnrollmentOf(c.db, gameId);
    const g = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, select: { ownerId: true, deletedAt: true,
      searchLevel: true, scenes: { select: { sceneSlug: true, sceneVersion: true } }, orders: { include: { events: true } } } });
    const selection = image26Selection(g.scenes, g.searchLevel);
    demand(enrolled && enrolled.trial === trial && enrolled.world === selection.world && enrolled.level === selection.level &&
      !g.deletedAt && g.ownerId === ownerId && verifiedRetryOrder(g.orders, ownerId, "mock"), "IMAGE26: invalid game or payment authority");
  }
  if (engine === "local-patch" && env().APP_ENV !== "qa") {
    // engine-launch/v1: in production the world's own paid, unrefunded order is the permission, never a tester
    // list. A caller that cannot name the world (a QA tool) is refused here.
    const orders = gameId ? await c.db.order.findMany({ where: { gameId }, select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true, paidAt: true, refundedAt: true } }) : [];
    const game = gameId ? await c.db.game.findUnique({ where: { id: gameId }, select: { ownerId: true, deletedAt: true } }) : null;
    demand(gameId && game && !game.deletedAt && game.ownerId === ownerId && paidOrderPermitsSpend(ownerId, orders),
      "The world's owner has no paid, unrefunded order for it");
  } else {
    const user = await c.db.user.findUnique({ where: { id: ownerId }, select: { email: true } });
    demand(user && spendAllowedFor({ ...spendGuard(), realGeneration: true }, user.email), "Owner is not a permitted QA tester");
  }
  if (env().GENERATION_DAILY_CENTS > 0) {
    const { totalCents: cents } = await dailyGenerationSpend(c.db);
    if (underDailyCeiling(cents, env().GENERATION_DAILY_CENTS)) return;
    // At the exact limit the existing pending reservation is already counted.
    // Never grant a *new* request here. The caller's final dispatch fence checks this key again.
    if ((trial || production) && held && gameId && cents === env().GENERATION_DAILY_CENTS) {
      if ("worldId" in held) {
        const { identityCapacityStillFunded } = await import("./local-patch-image-capacity");
        if (await identityCapacityStillFunded(c.db, gameId, held)) return;
      } else {
        const row = await new PrismaWorldBudgetStore(c.db).read(scope(gameId));
        if (row?.snapshot.requests.some(r => r.state === "pending" && r.scope === (held.scope ?? "image") &&
          r.requestKey === held.requestKey && r.operationFingerprint === held.operationFingerprint &&
          !r.unknownReasons.length && !r.conflicts.length)) return;
      }
    }
    throw new GenerationPaused("daily-ceiling");
  }
}

/**
 * The three things about spending that belong to a GAME, not to an engine, made
 * available to the local-patch route.
 *
 * A game has one budget world, one cap and one answer to "may this box spend
 * money right now". The local-patch engine paints into the same game, out of the
 * same wallet, after the same identity approval - so it asks these, rather than
 * growing a second world id whose spending the cap cannot see and a second kill
 * switch somebody has to remember to turn off too.
 */
export const boardWizardWorldId = (gameId: string) => scope(gameId);
export const boardWizardBudgetOf = (c: Container, attempt = 1, options: WorldBudgetOptions = {}, ownerBudgetAuthorizationSha256?: string,
  paint?: BoardWizardPaintGuards) => budgetOf(c, attempt, options, ownerBudgetAuthorizationSha256, undefined, paint);
/** A fresh optional comparison has a second, narrower floor in the same CAS
 * as its pending hold. Real settlements and replays do not re-run it. */
export const trialComparisonBudgetOf = (c: Container, guard: PendingGuard) => budgetOf(c, 1, {}, undefined, guard);
/** `gameId` is required in a launched production (its paid order is the permission); QA keeps the tester list. */
export const assertGenerationSpendAllowed = (c: Container, ownerId: string, gameId?: string, held?: PendingSpend) =>
  spendCheck(c, ownerId, "local-patch", gameId, held);

/** Free route/asset preflight before identity spend. Unsupported worlds never fall through to the old painter. */
export async function preflightBoardConditionedWizard(c: Container, gameId: string) {
  const { catalog } = await readBoardConditionedCatalog();
  const g = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, include: { scenes: true } });
  demand(g.ownerId && !g.deletedAt, "Owned QA game required");
  await spendCheck(c, g.ownerId);
  demand(g.packageTier === "ONE_WORLD" && g.scenes.length === 9 && g.scenes.every(s => catalog.boards.some(b => b.boardId === s.sceneSlug && b.sceneVersion === s.sceneVersion)), "Unsupported world selection for this QA catalog");
  // Verify every static hash before the first model call, not midway through a paid world.
  const dummy = await sharp({ create: { width: 8, height: 8, channels: 4, background: "#557799" } }).png().toBuffer();
  for (const board of catalog.boards) await loadBoardConditionedCatalogBoard(catalog, board.boardId,
    { profileId: "preflight", ageYears: 8, referenceRole: "illustrated-identity", illustratedIdentity: { png: dummy, sha256: sha256Bytes(dummy) } });
}

/** Reserve before the existing identity provider is invoked. A lost response must
 * be reconciled against its saved asset/audit, never bought a second time. */
export async function reserveBoardWizardIdentity(c: Container, gameId: string, fingerprintInput: unknown, attempt: number = 1) {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw Error("Invalid identity attempt");
  if (attempt > 2) {
    const scenes = await c.db.gameScene.findMany({ where: { gameId }, select: { sceneVersion: true } });
    if (scenes.length !== 9 || scenes.some(s => !localPatchFamilyForVersion(s.sceneVersion)?.capabilities.refreshedIdentity)) throw Error("Additional identity attempts require the refreshed collection");
  }
  const result = await budgetOf(c).reserve(scope(gameId), { requestKey: `wizard:identity:${attempt}`, scope: "identity", operationFingerprint: boardConditioningHash(fingerprintInput), reserveMicroUsd: 500_000 });
  demand(result.acquired, "Identity dispatch is already reserved or paid; recover its retained output instead of buying again");
}

/** Called only after the ordinary wizard has created this upload's illustrated identity.
 * No legacy painter may run after this atomic opt-in. Existing operator jobs stay untouched. */
export async function enrollBoardConditionedWizard(c: Container, gameId: string, claimedJobId: string, claimedAttempt?: number) {
  const { catalog, sha256 } = await readBoardConditionedCatalog();
  const g = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true, scenes: { orderBy: { orderIndex: "asc" } } } });
  const child = g.childProfile;
  demand(g.ownerId && child && child.ownerId === g.ownerId && !child.deletedAt && child.identityAssetId && child.avatarAssetId && child.ageYears && !g.deletedAt, "Live owned illustrated identity and avatar are required");
  await spendCheck(c, g.ownerId);
  demand(g.packageTier === "ONE_WORLD" && g.scenes.length === 9 && g.scenes.every(s => catalog.boards.some(b => b.boardId === s.sceneSlug && b.sceneVersion === s.sceneVersion)), "This QA catalog supports exactly the selected nine-board world");
  const identity = await c.db.asset.findUniqueOrThrow({ where: { id: child.identityAssetId } });
  demand(identity.ownerId === g.ownerId && identity.visibility === "PRIVATE" && identity.type === "IDENTITY_SHEET" && identity.status === "READY" && !identity.deletedAt, "Identity asset is not private and owned");
  const image = await c.storage.get(identity.storagePath);
  // Match the pilot's face-only identity role, but with automatic per-child
  // portrait selection. Canonical sheet and exact charge remain unchanged.
  const normalized = await normalizeBoardWizardIdentity(image);
  await requireBoardWizardIdentityApproval(c, budgetOf(c), { gameId, identityAssetId: identity.id, sheetSha256: normalized.sourceSha256,
    catalogSha256: sha256, photoAssetId: child.originalPhotoAssetId, ageYears: child.ageYears, crop: child.photoCropJson ? JSON.parse(child.photoCropJson) : null });
  const record = capsuleSchema.parse({ version: "board-conditioned-wizard/v1", gameId, childProfileId: child.id, ownerId: g.ownerId,
    identityAssetId: identity.id, identitySha256: normalized.sha256, identitySourceSha256: normalized.sourceSha256, identityNormalization: normalized.version, avatarAssetId: child.avatarAssetId, ageYears: child.ageYears, childName: child.displayName,
    catalog, catalogSha256: sha256, capMicroUsd: BOARD_WIZARD_CAP_MICRO_USD, sourcePolicySha256: boardConditioningHash(BOARD_WIZARD_SOURCE_POLICY), observerPolicySha256: boardConditioningHash(BOARD_WIZARD_OBSERVER_POLICY),
    boards: g.scenes.map(s => ({ boardId: s.sceneSlug, state: "pending", reason: null, assetIds: [], visual: [], attempts: 0 })), state: "running", automaticRelease: false });
  const charge = await c.db.auditLog.findFirst({ where: { action: "sheet:painted", entityType: "Asset", entityId: identity.id }, orderBy: { createdAt: "desc" } });
  const receipt = charge?.metaJson ? JSON.parse(charge.metaJson) as { costUnknown?: boolean; costCents?: number; requestId?: string; usage?: BudgetJson; model?: string } : null;
  demand(receipt && !receipt.costUnknown && typeof receipt.costCents === "number" && receipt.costCents > 0 && receipt.requestId && receipt.usage && receipt.model, "Identity cost needs its original known provider receipt; it is never treated as free");
  const budget = budgetOf(c), evidence = { providerNamespace: "openai:find-me-existing", providerRequestId: receipt.requestId, usageId: boardConditioningHash(receipt.usage), rawUsage: receipt.usage,
    model: receipt.model, amountMicroUsd: Math.ceil(receipt.costCents * 10_000), costBasis: "conservative-upper-estimate" as const };
  if (await budget.readRequest(scope(gameId), "wizard:identity:1")) await budget.settle(scope(gameId), "wizard:identity:1", evidence);
  else await budget.importSettled(scope(gameId), { scope: "identity", operationFingerprint: boardConditioningHash([identity.id, record.identitySha256]), evidence });
  await withTransactionRetry(c.db, async tx => {
    const job = await tx.generationJob.findUniqueOrThrow({ where: { id: claimedJobId } });
    const current = await tx.childProfile.findUniqueOrThrow({ where: { id: child.id } });
    demand(current.identityAssetId === identity.id && !current.deletedAt && current.ownerId === record.ownerId, "Child changed during enrollment");
    // Refunds/owner stops can leave the identity job's lease RUNNING. Check the
    // live game status atomically as well: a paid approval is not authority to
    // restart a game stopped between the review and this enrollment commit.
    const changed = await tx.game.updateMany({ where: { id: gameId, ownerId: record.ownerId, childProfileId: child.id, deletedAt: null,
      status: { in: ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"] }, styleVersion: g.styleVersion, configJson: null }, data: { styleVersion: BOARD_WIZARD_STYLE, status: "TARGETS_GENERATING", lastError: null } });
    demand(changed.count === 1 && job.gameId === gameId && job.status === "RUNNING" && (claimedAttempt === undefined || job.attempts === claimedAttempt), "Lost wizard enrollment claim");
    const envelope = JSON.parse(job.stepsJson) as { avatar?: object };
    envelope.avatar = { ...envelope.avatar, status: "done", finishedAt: new Date().toISOString() };
    await tx.generationJob.update({ where: { id: job.id }, data: { status: "DONE", currentStep: null, stepsJson: JSON.stringify({ ...envelope, boardWizard: record }) } });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

async function persistPlayerAsset(tx: Prisma.TransactionClient, record: Capsule, a: BoardConditionedPrivateAsset) {
  const id = assetId(record.gameId, a.key), key = assetPath(id);
  const old = await tx.asset.findUnique({ where: { id } }), blob = await tx.fileBlob.findUnique({ where: { key } });
  if (old || blob) demand(old && blob && old.ownerId === record.ownerId && old.visibility === "PRIVATE" && old.storagePath === key && old.status === "READY" && old.providerRequestId === record.gameId && Buffer.from(blob.data).equals(a.png), "Private player asset changed at its immutable address");
  else {
    await tx.fileBlob.create({ data: { key, contentType: "image/png", data: new Uint8Array(a.png) } });
    await tx.asset.create({ data: { id, ownerId: record.ownerId, visibility: "PRIVATE", type: a.kind === "static-board" ? "BOARD_ART" : "TARGET_SPRITE", mimeType: "image/png", storagePath: key, bytes: a.png.length, width: a.width, height: a.height, provider: "board-conditioned-wizard", providerRequestId: record.gameId, costCents: 0 } });
  }
  return id;
}

/** One independently checkpointed board per tick. A rejected board does not starve the remaining eight. */
export async function runBoardConditionedWizardSlice(c: Container, gameId: string, options: { hardDeadlineAt?: number } = {}) {
  // A fresh tick owns one paid operation; do not start on an almost-expired request.
  if (options.hardDeadlineAt !== undefined && options.hardDeadlineAt - Date.now() < 240_000) return { pending: true };
  const g = await c.db.game.findUnique({ where: { id: gameId }, include: { childProfile: true } });
  demand(g && !g.deletedAt && g.styleVersion === BOARD_WIZARD_STYLE && g.ownerId && g.childProfile, "Live QA wizard game required");
  const job = await c.db.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } }), record = readBoardWizard(job.stepsJson);
  // A refund or operator status stop is a dispatch barrier even if an older
  // capsule still says running. Never resurrect it through a direct tick.
  if (record.state !== "running" || g.status !== "TARGETS_GENERATING") return { pending: false };
  demand(g.ownerId === record.ownerId && g.childProfileId === record.childProfileId && g.childProfile.ageYears === record.ageYears && g.childProfile.displayName === record.childName && g.childProfile.identityAssetId === record.identityAssetId && !g.childProfile.deletedAt, "Uploaded child identity changed; do not use another child's cache");
  const claimed = await c.db.generationJob.updateMany({ where: { id: job.id, stepsJson: job.stepsJson, OR: [{ status: { not: "RUNNING" } }, { updatedAt: { lt: new Date(Date.now() - 6 * 60_000) } }] }, data: { status: "RUNNING", attempts: { increment: 1 }, currentStep: "board-wizard", lastError: null } });
  if (!claimed.count) return { pending: true };
  const write = async <T>(action: (tx: Prisma.TransactionClient) => Promise<T>) => withTransactionRetry(c.db, async tx => {
    const gameFence = await tx.game.updateMany({ where: { id: gameId, status: "TARGETS_GENERATING", deletedAt: null, styleVersion: BOARD_WIZARD_STYLE, ownerId: record.ownerId, childProfileId: record.childProfileId }, data: { styleVersion: BOARD_WIZARD_STYLE } });
    const jobFence = await tx.generationJob.updateMany({ where: { id: job.id, attempts: job.attempts + 1, status: "RUNNING", currentStep: "board-wizard", stepsJson: job.stepsJson }, data: { currentStep: "board-wizard" } });
    demand(gameFence.count === 1 && jobFence.count === 1, "Stale/deleted QA job cannot write child imagery");
    return action(tx);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
  // Review a board's exact composed pixels before purchasing another board.
  // A bad/uncertain visual result is recorded, not a global stop or a repaint.
  const nextVisualBoard = record.boards.find(b => b.state === "geometry-ok" && b.visual.some(v => v.state === "pending"));
  // Among sources, visit untouched boards before retries so one hard hide
  // cannot starve the world. Visual work runs in separate bounded ticks.
  const awaiting = (b: Capsule["boards"][number]) => Boolean(b.awaitingMeasurement || b.remeasurements?.some(r => r.state === "pending"));
  const needsPreviousSourceReplay = (b: Capsule["boards"][number]) => b.state === "needs-repair" && b.attempts === 2 && b.geometryRevision === BOARD_WIZARD_GEOMETRY_REVISION && !b.previousSourceReplayed;
  const needsGeometryReplay = (b: Capsule["boards"][number]) => !awaiting(b) && b.attempts > 0 && (b.geometryRevision !== BOARD_WIZARD_GEOMETRY_REVISION || needsPreviousSourceReplay(b));
  const next = !nextVisualBoard ? [...record.boards].filter(b => b.state === "pending" || b.state === "needs-repair" && needsGeometryReplay(b))
    .sort((a, b) => Number(awaiting(b)) - Number(awaiting(a)) || Number(needsGeometryReplay(b)) - Number(needsGeometryReplay(a)) || a.attempts - b.attempts)[0] : undefined;
  let stagedAssets: BoardConditionedPrivateAsset[] = [];
  let stagedContexts: { key: string; png: Buffer }[] = [];
  let stagedScene: string | null = null;
  let stagedDerivation: { key: string; json: string } | null = null;
  try {
    // These failures must be durably held under this exact job claim, rather
    // than returning a perpetual running/pending capsule before the try block.
    await spendCheck(c, g.ownerId);
    // Existing pre-gate capsules do not acquire approval merely by surviving a
    // deployment. Preserve their paid assets and hold before any further spend.
    await requireBoardWizardIdentityApproval(c, budgetOf(c), { gameId, identityAssetId: record.identityAssetId, sheetSha256: record.identitySourceSha256,
      catalogSha256: record.catalogSha256, photoAssetId: g.childProfile.originalPhotoAssetId, ageYears: record.ageYears,
      crop: g.childProfile.photoCropJson ? JSON.parse(g.childProfile.photoCropJson) : null });
    demand(record.sourcePolicySha256 === boardConditioningHash(BOARD_WIZARD_SOURCE_POLICY) && record.observerPolicySha256 === boardConditioningHash(BOARD_WIZARD_OBSERVER_POLICY), "Paid generation policy changed during the run");
    if (next || nextVisualBoard) {
      const identity = await c.db.asset.findUniqueOrThrow({ where: { id: record.identityAssetId } });
      demand(identity.ownerId === record.ownerId && identity.status === "READY" && !identity.deletedAt && identity.visibility === "PRIVATE", "Identity was removed or changed");
      const normalized = await normalizeBoardWizardIdentity(await c.storage.get(identity.storagePath)), identityPng = normalized.png;
      demand(normalized.sha256 === record.identitySha256 && normalized.sourceSha256 === record.identitySourceSha256, "Identity image bytes changed");
      if (nextVisualBoard) {
        // One final-composite Sol HIGH review per later tick. No repaint or
        // observer is re-bought; persisted exact player pixels are the evidence.
        const v = nextVisualBoard.visual.find(v => v.state === "pending")!;
        demand(nextVisualBoard.playerBindingSha256 && nextVisualBoard.assetIds.includes(v.patchAssetId), "Visual review is not bound to player assets");
        const patch = await c.db.asset.findUniqueOrThrow({ where: { id: v.patchAssetId } });
        const context = await c.db.fileBlob.findUniqueOrThrow({ where: { key: v.contextKey } });
        demand(patch.ownerId === record.ownerId && patch.visibility === "PRIVATE" && patch.status === "READY" && !patch.deletedAt && patch.providerRequestId === gameId, "Review target ownership changed");
        const patchPng = await c.storage.get(patch.storagePath);
        demand(sha256Bytes(patchPng) === v.patchSha256 && context.contentType === "image/png" && sha256Bytes(context.data) === v.contextSha256, "Final player review pixels changed");
        const visualSourceAttempt = nextVisualBoard.selectedSourceAttempt ?? nextVisualBoard.attempts;
        const budget = budgetOf(c, visualSourceAttempt);
        const judged = await judgeBoardWizardAppearance({ db: c.db, budget, apiKey: env().OPENAI_API_KEY!, write,
          beforeDispatch: async () => { await spendCheck(c, record.ownerId); await write(async () => undefined); } },
        { worldId: scope(gameId), boardId: nextVisualBoard.boardId, slotId: v.slotId, attempt: visualSourceAttempt, playerBindingSha256: nextVisualBoard.playerBindingSha256,
          input: { patchPng, boardCrop: Buffer.from(context.data), reference: identityPng, childName: record.childName, ageYears: record.ageYears, label: `${nextVisualBoard.boardId}/${v.slotId}`, recipe: v.recipe } });
        v.state = judged.judgement.verdict === "ok" ? "pass" : "review-required"; v.verdict = judged.judgement.verdict;
        v.reason = judged.judgement.reason; v.receiptKey = judged.receiptKey; v.fingerprint = judged.fingerprint;
        nextVisualBoard.reason = nextVisualBoard.visual.every(v => v.state === "pass") ? "All three final composites passed Sol HIGH; human QA still required" : "Final visual checks recorded; no automatic approval or style reroll";
        if ((await budget.audit(scope(gameId))).held) record.state = "held";
      } else if (next) {
      const input = await loadBoardConditionedCatalogBoard(record.catalog, next.boardId, { profileId: record.childProfileId, ageYears: record.ageYears, referenceRole: "illustrated-identity", illustratedIdentity: { png: identityPng, sha256: record.identitySha256 } });
      const remeasurement = next.remeasurements?.find(r => r.state === "pending");
      // Paid failures from an earlier implementation get one READ-ONLY replay
      // before any replacement image. A missing checkpoint cannot trigger an API.
      const cachedReplay = needsGeometryReplay(next);
      const previousSourceReplay = cachedReplay && needsPreviousSourceReplay(next);
      const attempt = remeasurement ? remeasurement.sourceAttempt : previousSourceReplay ? 1 : next.awaitingMeasurement || cachedReplay ? next.attempts : next.attempts + 1;
      const selectedRemeasurement = remeasurement ?? (cachedReplay ? next.remeasurements?.find(r => r.sourceAttempt === attempt && r.state === "done") : undefined);
      demand(attempt <= 2, "At most two source generations per board");
      const prepared = await prepareBoardConditionedSource(input, BOARD_WIZARD_SOURCE_POLICY), budget = budgetOf(c, attempt), worldId = scope(gameId);
      const checkpointBoard = (boardId: string) => attempt === 1 ? boardId : `${boardId}--attempt-2`;
      const store = new PrismaBoardConditionedCheckpointStore(c.db);
      const checkpoints: BoardConditionedCheckpointStore = { getSource: (w, b) => store.getSource(w, checkpointBoard(b)), getMeasurement: (w, b, a) => store.getMeasurement(w, checkpointBoard(b), a),
        putSource: (w, b, s) => { demand(!cachedReplay, "Cached geometry replay cannot write paid checkpoints"); return write(tx => new PrismaBoardConditionedCheckpointStore(tx).putSource(w, checkpointBoard(b), s)); },
        putMeasurement: (w, b, m, a) => { demand(!cachedReplay, "Cached geometry replay cannot write paid checkpoints"); return write(tx => new PrismaBoardConditionedCheckpointStore(tx).putMeasurement(w, checkpointBoard(b), m, a)); } };
      demand(env().OPENAI_API_KEY, "Existing OpenAI credential is missing");
      const provider = new BudgetedOpenAiFixedSourceProvider(env().OPENAI_API_KEY!, budget, BOARD_WIZARD_SOURCE_POLICY, fetch,
        receipt => write(tx => new PrismaBoardConditionedCheckpointStore(tx).putSourceFailure(worldId, checkpointBoard(next.boardId), receipt)));
      const observer = new BudgetedBoardPoseObserver(env().OPENAI_API_KEY!, budget, BOARD_WIZARD_OBSERVER_POLICY, fetch, { transportTimeoutMs: 180_000 });
      const dispatch = async () => { await spendCheck(c, record.ownerId); await write(async () => undefined); };
      const result = await generateBoardConditionedAppearances({ sourcePolicy: BOARD_WIZARD_SOURCE_POLICY, observerPolicy: BOARD_WIZARD_OBSERVER_POLICY, budget, checkpoints,
        sources: { generate: async request => { demand(!selectedRemeasurement && !cachedReplay, "Observer recovery or cached replay must never purchase a replacement image"); await dispatch(); return provider.generate(request); } },
        measure: async request => { demand(!cachedReplay, "Cached geometry replay cannot purchase an observation"); await dispatch(); const p = await prepareBoardPoseObservation(request, BOARD_WIZARD_OBSERVER_POLICY);
          let result;
          try { result = await observer.observe({ ...request, expectedFingerprint: p.fingerprint }); }
          catch (error) {
            // Keep only the bounded diagnostic projection; full provider text is
            // not checkpointed. The existing Game/Job fence also prevents a late
            // failure from restoring private data after stop/deletion.
            if (error instanceof BoardPoseObservationError && error.diagnostic) {
              demand(error.diagnostic.fingerprint === p.fingerprint, "Observer diagnostic fingerprint changed");
              await write(tx => new PrismaBoardConditionedCheckpointStore(tx).putObservationFailure(worldId, checkpointBoard(next.boardId), error.diagnostic!, remeasurement ? 2 : 1));
            }
            throw error; // same held billing state and retry prohibition
          }
          return result.kind === "already-recorded" ? null : { sheetSha256: result.receipt.sourceImageSha256, fingerprint: result.receipt.fingerprint, status: result.status, sources: result.sources, evidence: result.evidence, receipt: result.receipt, completenessDeferred: result.completenessDeferred }; },
      }, { worldId, input, expectedContractSha256: prepared.contractSha256, yieldAfterNewSource: true,
        ...(selectedRemeasurement ? { measurementAttempt: 2 as const,
          ...(selectedRemeasurement.kind === "transport-recovery" ? { transportRecoveryApprovalId: selectedRemeasurement.approvalId } : {}) } : {}) });
      let recoveryRequest: BoardUpperBodyRecoveryRequest | null = null;
      let recovered: Awaited<ReturnType<typeof recoverBoardOccludedUpperBody>> | null = null;
      let recoveryFailure: string | null = null;
      if (result.state === "source-review-required" && input.boardId === "greatwall"
        && input.board.sha256 === "6519446d0eab2b10699d1035781296eebea27fa5b9473db8a523c269ed7b1c84") {
        const candidate: BoardUpperBodyRecoveryRequest = { worldId, originalInput: input, expectedOriginalContractSha256: prepared.contractSha256,
          sourcePolicy: BOARD_WIZARD_SOURCE_POLICY, observerPolicy: BOARD_WIZARD_OBSERVER_POLICY, originalResult: result,
          plan: { version: "upper-body-occluded-destination/v1", destinationRevisionId: "greatwall-fixed-tower-pocket-v2",
            sourceSlotId: "greatwall-upper-tower-solid-parapet-v1", eye: { x: 306, y: 290 }, faceHeightPx: 17,
            additionalGeometry: [{ sourceSlotId: "greatwall-left-stair-planter-side-peek", eye: { x: 86, y: 971 }, faceHeightPx: 23 }] } };
        try { recovered = await recoverBoardOccludedUpperBody(candidate); recoveryRequest = candidate; }
        catch (error) { recoveryFailure = String(error).slice(0, 400); }
      }
      next.contractSha256 = prepared.contractSha256;
      // Purchase count is historical truth, independent of which paid source won.
      next.attempts = Math.max(next.attempts, attempt);
      if (next.geometryRevision !== BOARD_WIZARD_GEOMETRY_REVISION) next.previousSourceReplayed = false;
      if (attempt === 1) next.previousSourceReplayed = true;
      next.geometryRevision = BOARD_WIZARD_GEOMETRY_REVISION;
      next.awaitingMeasurement = result.state === "source-ready";
      if (remeasurement) remeasurement.state = "done";
      if (result.state === "source-ready") {
        next.state = "pending";
        next.reason = "Paid source retained; measurement runs on a fresh tick without image regeneration";
      } else if (result.state === "review-required" && !result.previewIsDiagnostic || recovered && !recovered.previewIsDiagnostic) {
        const request = { worldId, input, expectedContractSha256: prepared.contractSha256, sourcePolicy: BOARD_WIZARD_SOURCE_POLICY, observerPolicy: BOARD_WIZARD_OBSERVER_POLICY, result };
        const recoveryPlayerRequest = recoveryRequest && recovered ? { ...recoveryRequest, result: recovered } : null;
        const player = recoveryPlayerRequest ? await prepareBoardUpperBodyRecoveryPlayerBoard(recoveryPlayerRequest) : await prepareBoardConditionedPlayerBoard(request);
        const def = sceneBySlug(next.boardId, record.catalog.boards.find(b => b.boardId === next.boardId)!.sceneVersion), locale = g.locale === "he" ? "he" : "en";
        const child = { name: record.childName, avatarUrl: `/api/assets/${record.avatarAssetId}` };
        // Temporary scaffolding is replaced by exact replay-qualified PNGs before it is ever persisted.
        const scene = composeScene(def, child, def.targets.map(t => ({ targetId: t.id, sprite: { kind: "composed" as const, faceUrl: child.avatarUrl, bodyTemplate: t.bodyTemplate } })), locale);
        const template = composeGame({ gameId, child, packageTier: "ONE_WORLD", styleVersion: BOARD_WIZARD_STYLE, locale, scenes: [scene] });
        const slots = record.catalog.boards.find(b => b.boardId === next.boardId)!.slots;
        const binding = { template, mode: "private-review" as const,
          targetSlots: def.targets.map((t, i) => ({ boardId: next.boardId, targetId: t.id, slotId: slots[i]!.slot.id, hintText: slots[i]!.hintText[locale] })),
          receipts: player.assetWrites.map(a => ({ key: a.key, sha256: a.sha256, rgbaSha256: a.rgbaSha256, width: a.width, height: a.height, url: `/api/assets/${assetId(gameId, a.key)}`, access: "authenticated-private" as const })) };
        const bound = recoveryPlayerRequest ? await bindBoardUpperBodyRecoveryPlayerGame({ ...binding, board: recoveryPlayerRequest })
          : await bindBoardConditionedPlayerGame({ ...binding, boards: [request] });
        stagedAssets = player.assetWrites;
        const reviews = await prepareBoardWizardReviews(worldId, attempt, recovered?.derivedInput ?? input, player);
        if (recovered) {
          const proof = { version: "wizard-upper-body-derivation/v1", sourceAttempt: attempt, provenance: recovered.provenance, player: player.manifest };
          const key = `private:board-wizard-derivation:${boardConditioningHash([worldId, next.boardId, proof])}`;
          stagedDerivation = { key, json: JSON.stringify(proof) }; next.derivationKey = key;
        }
        stagedContexts = reviews.map(r => ({ key: r.contextKey, png: r.context }));
        next.visual = reviews.map(r => ({ slotId: r.slotId, patchAssetId: assetId(gameId, r.assetKey), patchSha256: r.patchSha256, contextKey: r.contextKey,
          contextSha256: r.contextSha256, recipe: r.recipe, state: "pending" }));
        stagedScene = JSON.stringify(bound.privateReviewConfig.scenes[0]);
        next.assetIds = stagedAssets.map(a => assetId(gameId, a.key));
        next.selectedSourceAttempt = attempt as 1 | 2;
        next.state = "geometry-ok"; next.playerBindingSha256 = player.playerBindingSha256; next.reason = "Visual review pending; no semantic approval has been claimed";
      } else {
        if (result.state === "reconciliation-required") throw new Error("Paid checkpoint requires reconciliation; never spend on a replacement");
        const observeAgain = !selectedRemeasurement && (await needsBoardStandingRemeasurement(input, result)
          || await needsBoardSourceRemeasurement(input, result, BOARD_WIZARD_OBSERVER_POLICY));
        if (observeAgain) {
          // A separate queue tick avoids source120s + observer90s + recovery90s
          // exceeding the request deadline. Preserve this paid source attempt.
          next.remeasurements = [...(next.remeasurements ?? []), { sourceAttempt: attempt as 1 | 2, state: "pending" }];
        }
        next.state = observeAgain ? "pending" : remeasurement || next.attempts === 2 ? "needs-repair" : "pending";
        next.reason = result.state === "review-required"
          ? result.appearances.filter(a => a.state !== "visual-review-required").map(a => `${a.slotId}: ${"reason" in a ? a.reason : Object.entries(a.composite?.checks ?? {}).filter(([, ok]) => !ok).map(([key]) => key).join(", ")}`).join("; ").slice(0, 2000)
          : "extractionFailure" in result && result.extractionFailure ? `Source extraction: ${result.extractionFailure.code}` : result.state;
        if (observeAgain) next.reason = `Same paid source awaits one landmark remeasurement; no image rerender. ${next.reason}`;
        if (remeasurement) next.reason = `Remeasurement exhausted; source retained without image rerender. ${next.reason}`;
        if (recoveryFailure) next.reason = `${next.reason}; ${recoveryFailure}`.slice(0, 2000);
      }
      }
    }
    const geometryFinished = !record.boards.some(b => b.state === "pending" || b.state === "needs-repair" && needsGeometryReplay(b));
    const finished = record.state === "held" || geometryFinished && !record.boards.some(b => b.visual.some(v => v.state === "pending"));
    if (finished && record.state !== "held") record.state = "review-required";
    await write(async tx => {
      // Assets, exact deletion inventory, scene and progress become durable in
      // one transaction; a lost commit cannot leave untracked child sprites.
      for (const a of stagedAssets) await persistPlayerAsset(tx, record, a);
      for (const context of stagedContexts) {
        const old = await tx.fileBlob.findUnique({ where: { key: context.key } });
        if (old) demand(old.contentType === "image/png" && Buffer.from(old.data).equals(context.png), "Private final-composite context changed");
        else await tx.fileBlob.create({ data: { key: context.key, contentType: "image/png", data: new Uint8Array(context.png) } });
      }
      if (stagedDerivation) {
        const bytes = Buffer.from(stagedDerivation.json), old = await tx.fileBlob.findUnique({ where: { key: stagedDerivation.key } });
        if (old) demand(old.contentType === "application/json" && Buffer.from(old.data).equals(bytes), "Private derivation record changed");
        else await tx.fileBlob.create({ data: { key: stagedDerivation.key, contentType: "application/json", data: new Uint8Array(bytes) } });
      }
      if (next && stagedScene) await tx.gameScene.update({ where: { gameId_sceneSlug: { gameId, sceneSlug: next.boardId } }, data: { generationStatus: "GENERATED", configJson: stagedScene } });
      let configJson: string | null = null;
      if (geometryFinished && record.boards.every(b => b.state === "geometry-ok")) {
        const scenes = await tx.gameScene.findMany({ where: { gameId }, orderBy: { orderIndex: "asc" } });
        demand(scenes.length === 9 && scenes.every(s => s.configJson), "Nine verified scene configs required");
        const locale = g.locale === "he" ? "he" : "en", child = { name: record.childName, avatarUrl: `/api/assets/${record.avatarAssetId}` };
        configJson = JSON.stringify(GameConfigSchema.parse(composeGame({ gameId, child, packageTier: "ONE_WORLD", styleVersion: BOARD_WIZARD_STYLE, locale,
          scenes: scenes.map(s => ({ ...JSON.parse(s.configJson!), worldSlug: record.catalog.worldSlug })), worlds: [composeWorld(worldBySlug(record.catalog.worldSlug), child, locale)] })));
      }
      await tx.generationJob.update({ where: { id: job.id }, data: { status: "DONE", currentStep: null, stepsJson: JSON.stringify({ ...JSON.parse(job.stepsJson), boardWizard: record }) } });
      await tx.game.update({ where: { id: gameId }, data: { status: finished ? "MANUAL_REVIEW" : "TARGETS_GENERATING", ...(configJson ? { configJson } : {}), lastError: finished && !configJson ? "board-wizard: some boards require repair; no fallback sprites" : null } });
    });
    return { pending: !finished };
  } catch (error) {
    if (error instanceof GenerationPaused) {
      // Hand the lease back and change nothing else. The capsule stays running,
      // the game stays TARGETS_GENERATING, and the next tick after the switch
      // goes back on - or after midnight - carries on from here.
      // Fenced on THIS worker's claim, exactly as an ordinary write is. Matching
      // on the id alone let a stale worker - one whose lease had already expired
      // and been taken - queue the replacement's live job on its way out.
      const released = await c.db.generationJob.updateMany({
        where: { id: job.id, status: "RUNNING", attempts: job.attempts + 1, currentStep: "board-wizard", stepsJson: job.stepsJson },
        data: { status: "QUEUED", currentStep: null, lastError: error.message },
      });
      if (!released.count) return { pending: true }; // somebody else owns it now; leave them alone
      return { pending: true };
    }
    record.state = "held";
    await write(async tx => {
      await tx.generationJob.update({ where: { id: job.id }, data: { status: "DONE", currentStep: null, lastError: String(error).slice(0, 500), stepsJson: JSON.stringify({ ...JSON.parse(job.stepsJson), boardWizard: record }) } });
      await tx.game.update({ where: { id: gameId }, data: { status: "MANUAL_REVIEW", lastError: "board-wizard: requires operator reconciliation; paid checkpoints retained" } });
    });
    return { pending: false };
  }
}

export { boardConditionedCheckpointKeys };

/** Exact private lifecycle inventory. The same Game -> Job fence blocks late provider writes. */
export async function deleteBoardConditionedWizard(c: Container, gameId: string, actor: Actor, userId?: string) {
  demand(env().APP_ENV === "qa" && c.storage.id === "db", "Wizard cleanup is restricted to durable QA storage");
  return withTransactionRetry(c.db, async tx => {
    const g = await tx.game.findUnique({ where: { id: gameId }, include: { childProfile: true } });
    if (!g || g.deletedAt || userId && userId !== g.ownerId) return false;
    demand(g.styleVersion === BOARD_WIZARD_STYLE, "Wrong cleanup engine");
    if (actor.type === "ADMIN") {
      const administrator = await tx.user.findUnique({ where: { id: actor.id }, select: { email: true } });
      demand(administrator && (c.adminEmails ?? []).some(email => email.toLowerCase() === administrator.email.toLowerCase()), "Administrator not authorized");
    } else demand(actor.type === "USER" && actor.id === g.ownerId && userId === g.ownerId, "Owner authorization required");
    const job = await tx.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } }), record = readBoardWizard(job.stepsJson);
    demand(record.gameId === gameId && record.ownerId === g.ownerId && record.childProfileId === g.childProfileId, "Cleanup ownership changed");
    const now = new Date();
    const fence = await tx.game.updateMany({ where: { id: gameId, updatedAt: g.updatedAt, deletedAt: null, styleVersion: BOARD_WIZARD_STYLE }, data: { status: "DELETED", deletedAt: now, configJson: null, title: null, giftJson: null } });
    demand(fence.count === 1, "Deletion lost game fence");
    await tx.generationJob.update({ where: { id: job.id }, data: { status: "DONE", stepsJson: "{}", currentStep: null, lastError: null } });
    await purgeAdminAlertNotifications(tx, gameId);
    await deleteAdventureAlbum(tx, gameId, c.databaseUrl);
    const keys: string[] = [], ids = record.boards.flatMap(b => b.assetIds);
    keys.push(...record.boards.flatMap(b => b.derivationKey ? [b.derivationKey] : []));
    for (const board of record.boards) for (const id of [board.boardId, `${board.boardId}--attempt-2`]) for (const measurementAttempt of [1, 2] as const) {
      keys.push(...Object.values(boardConditionedCheckpointKeys(scope(gameId), id, measurementAttempt)));
    }
    for (const board of record.catalog.boards) for (const slot of board.slots) for (const attempt of [1, 2]) {
      keys.push(boardWizardContextKey(scope(gameId), board.boardId, slot.slot.id, attempt), ...Object.values(boardWizardVisualKeys(scope(gameId), board.boardId, slot.slot.id, attempt)));
    }
    for (const id of ids) {
      const a = await tx.asset.findUniqueOrThrow({ where: { id } });
      demand(a.ownerId === record.ownerId && a.visibility === "PRIVATE" && a.storagePath === assetPath(id) && a.providerRequestId === gameId, "Private sprite ownership changed");
      keys.push(a.storagePath);
    }
    const child = g.childProfile;
    if (child && await tx.game.count({ where: { childProfileId: child.id, deletedAt: null, NOT: { id: gameId } } }) === 0) {
      for (const id of [child.identityAssetId, child.avatarAssetId, child.originalPhotoAssetId].filter((x): x is string => !!x)) {
        const a = await tx.asset.findUnique({ where: { id } });
        demand(a && a.ownerId === record.ownerId, "Child asset ownership changed");
        const aliases = await tx.asset.findMany({ where: { storagePath: a.storagePath }, select: { id: true } });
        const elsewhere = await tx.childProfile.count({ where: { NOT: { id: child.id }, OR: [{ identityAssetId: { in: aliases.map(a => a.id) } }, { avatarAssetId: { in: aliases.map(a => a.id) } }, { originalPhotoAssetId: { in: aliases.map(a => a.id) } }] } });
        if (aliases.length === 1 && !elsewhere) { ids.push(id); keys.push(a.storagePath); }
      }
      await tx.childProfile.update({ where: { id: child.id }, data: { identityAssetId: null, avatarAssetId: null, originalPhotoAssetId: null, photoCropJson: null, deletedAt: now } });
    }
    await tx.fileBlob.deleteMany({ where: { key: { in: keys } } });
    await tx.asset.updateMany({ where: { id: { in: ids } }, data: { status: "DELETED", deletedAt: now } });
    await tx.gameScene.updateMany({ where: { gameId }, data: { configJson: null } });
    await tx.shareLink.updateMany({ where: { gameId }, data: { active: false, revokedAt: now } });
    // The separate metadata-only charge ledger is deliberately retained.
    return true;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}
