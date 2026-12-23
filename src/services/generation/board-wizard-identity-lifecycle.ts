import { localPatchFamilyForVersion } from "../../domain/scene/local-patch-family";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import type { Actor } from "../audit.service";
import { purgeAdminAlertNotifications } from "../admin-alert-deletion";
import { deleteAdventureAlbum } from "../adventure-album.service";
import { IDENTITY26, IMAGE26, usage26 } from "../../domain/generation/planner/image26";
import { IDENTITY26_LIMIT } from "../../domain/generation/identity-recovery26";
import { ImageCapacityRefusal } from "../../domain/generation/image-capacity";
import { Identity26Error } from "../../infra/generation/openai-identity26";
import type { CharacterOutput, ImageModel } from "../../infra/generation/types";
import { env, spendGuard } from "../../lib/env";
import { paidRetryOrder, spendAllowedFor } from "../../domain/spend-policy";
import { paidRetryProvider } from "./local-patch-spend-pause";
import { missingIdentityPlan } from "../../domain/generation/first-identity-recovery";
import { worldCeilingMicroUsdOf } from "./world-cost-rule";
import { engineEnvironment } from "../../lib/engine-env";
import { newId } from "../../lib/ids";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { retryDatabaseWrite, retryWriteConflict, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { generationAdmissionTimeout } from "../../infra/db/generation-admission";
import { boardWizardBudget } from "./board-wizard-budget";
import { boardConditioningHash } from "./board-conditioned-source";
import { sameChargeEvidence, type BudgetJson, type WorldChargeEvidence } from "./world-budget";
import type { IdentityProvenance } from "./board-wizard-identity-gate";
import { LOCAL_PATCH_STYLE } from "./local-patch-world";
import { avatarRepairLineageAssets, purgeAvatarRepairLineage } from "./avatar-repair-lineage";
import { localPatchImageCapacity } from "./local-patch-image-capacity";

export interface BoardWizardIdentityClaim {
  gameId: string; jobId: string; jobAttempt: number; styleVersion: string;
  ownerId: string; childId: string; photoAssetId: string;
  avatarAssetId: string | null; identityAssetId: string | null;
  childName: string; ageYears: number | null;
}
const scope = (id: string) => `${id}:board-wizard`;
function demand(ok: unknown): asserts ok { if (!ok) throw new Error("BOARD_IDENTITY: stale or deleted identity claim"); }
const budgetFor = (c: Container) => boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(c.db)));
// The local-patch engine's identity stage: QA or the launched engine (engine-launch/v1). The board wizard stays QA's.
const enabled = (styleVersion?: string) => (styleVersion === LOCAL_PATCH_STYLE && engineEnvironment())
  || (env().APP_ENV === "qa" && process.env.QA_BOARD_CONDITIONED_WIZARD === "true");
const usageKeys = new Set(["totalTokens", "inputTokens", "outputTokens", "textInputTokens", "imageInputTokens",
  "total_tokens", "input_tokens", "output_tokens", "text_input_tokens", "image_input_tokens"]);

/** Game -> Job -> Child matches identity deletion's lock order. */
export async function fenceBoardWizardIdentityClaim(tx: Prisma.TransactionClient, claim: BoardWizardIdentityClaim) {
  const game = await tx.game.updateMany({ where: { id: claim.gameId, ownerId: claim.ownerId, childProfileId: claim.childId,
    styleVersion: claim.styleVersion, deletedAt: null, status: { in: ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"] } }, data: { styleVersion: claim.styleVersion } });
  const job = await tx.generationJob.updateMany({ where: { id: claim.jobId, gameId: claim.gameId, attempts: claim.jobAttempt, status: "RUNNING", currentStep: "avatar" }, data: { currentStep: "avatar" } });
  const child = await tx.childProfile.updateMany({ where: { id: claim.childId, ownerId: claim.ownerId, deletedAt: null,
    originalPhotoAssetId: claim.photoAssetId, displayName: claim.childName, ageYears: claim.ageYears,
    avatarAssetId: claim.avatarAssetId, identityAssetId: claim.identityAssetId }, data: { displayName: claim.childName } });
  demand(game.count === 1 && job.count === 1 && child.count === 1);
}

export async function withBoardWizardIdentityClaim<T>(c: Container, claim: BoardWizardIdentityClaim, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  demand(enabled(claim.styleVersion) && c.storage.id === "db");
  return withTransactionRetry(c.db, async tx => { await fenceBoardWizardIdentityClaim(tx, claim); return work(tx); },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

/** Called under the same current avatar claim as the retained refusal. */
export async function queueBoardWizardIdentityCapacity(tx: Prisma.TransactionClient, claim: BoardWizardIdentityClaim, retryAt: number) {
  const queued = await tx.generationJob.updateMany({ where: { id: claim.jobId, gameId: claim.gameId,
    attempts: claim.jobAttempt, status: "RUNNING", currentStep: "avatar" },
    data: { status: "QUEUED", currentStep: null, lastError: null, nextEligibleAt: new Date(retryAt) } });
  demand(queued.count === 1);
}

/** A classified stop is consumed by the QA branch; never put it back into the legacy retry queue. */
export async function holdBoardWizardIdentity(c: Container, claim: BoardWizardIdentityClaim, reason: "unresolved-identity" | "identity-enrollment-failed" | "identity-style-review-required" | "identity-attempt-limit"
  | "identity-new-photo-needed") {
  try {
    await withTransactionRetry(c.db, async tx => {
      // References may have been atomically published already. Deletion, owner
      // and lease must still match; another runner's state is never overwritten.
      const game = await tx.game.updateMany({ where: { id: claim.gameId, ownerId: claim.ownerId, childProfileId: claim.childId,
        styleVersion: claim.styleVersion, deletedAt: null, status: { in: ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"] } }, data: { status: "MANUAL_REVIEW", lastError: `board-wizard: ${reason}; retained evidence requires reconciliation; no automatic repurchase` } });
      const job = await tx.generationJob.findUnique({ where: { id: claim.jobId } });
      demand(game.count === 1 && job && job.attempts === claim.jobAttempt && job.status === "RUNNING");
      const changed = await tx.generationJob.updateMany({ where: { id: claim.jobId, attempts: claim.jobAttempt, status: "RUNNING" }, data: {
        status: "DONE", currentStep: null, lastError: `board-wizard: ${reason}`,
        stepsJson: JSON.stringify({ ...JSON.parse(job.stepsJson), boardWizardIdentity: { version: "board-wizard-identity-lifecycle/v1", state: "held", reason } }),
      } });
      demand(changed.count === 1);
      const trial = env().QA_IMAGE26_TRIAL;
      if (trial && env().APP_ENV === "qa" && claim.styleVersion === LOCAL_PATCH_STYLE) {
        const { image26EnrollmentOf } = await import("./image26-enrollment");
        const pin = await image26EnrollmentOf(tx, claim.gameId);
        if (pin?.trial === trial) {
          const { stopQaGameInTransaction } = await import("./qa-trial-stop");
          await stopQaGameInTransaction(tx, trial, claim.gameId, "HOLD");
        }
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch {
    // Deletion or a replacement lease wins. Never rewrite that game/child or
    // rethrow into the legacy catch, which would resurrect a resumable failure.
    console.warn("[board-identity] hold could not acquire the live claim; retained reservation remains fail-closed");
  }
}

const RETRY_ACTION = "generation:missing-first-identity/v1";
const retryKey = (gameId: string) => "aud_missing_identity_" + gameId;

/** Only the worker which still owns a fresh first attempt may release it.
 * Never scan old holds or restart an unknown, partially written or reviewed result.
 * The existing payment service persists the verified event before queueing the game. */
async function deferMissingFirstIdentity(c: Container, claim: BoardWizardIdentityClaim, dispatched: boolean, model: ImageModel) {
  const provider = paidRetryProvider(c);
  if (!provider || claim.styleVersion !== LOCAL_PATCH_STYLE || claim.identityAssetId || claim.avatarAssetId) return false;
  return retryWriteConflict(() => withBoardWizardIdentityClaim(c, claim, async tx => {
    const g = await tx.game.findUnique({ where: { id: claim.gameId }, include: {
      owner: { select: { email: true } }, orders: { include: { events: true } },
      scenes: { select: { sceneVersion: true, _count: { select: { targets: true } } } },
    } });
    if (!g || g.status !== "AVATAR_GENERATING" || !g.paidAt || g.configJson || g.readyAt || g.deliveredAt
      || !spendAllowedFor(spendGuard(), g.owner?.email) || !paidRetryOrder(g.orders, claim.ownerId, provider)
      || g.scenes.length !== 9 || !g.scenes.every(s => s.sceneVersion === (g.searchLevel === "detectives" ? 13 : 12) && !s._count.targets)
      || await worldCeilingMicroUsdOf(tx, g.id) !== 6_000_000) return false;
    const job = await tx.generationJob.findUniqueOrThrow({ where: { id: claim.jobId } });
    const steps = JSON.parse(job.stepsJson);
    if (steps.identityBestOfTwo || steps.paidPhotoRestart || steps.firstIdentityRetry || steps.boardWizardIdentity ||
      await tx.auditLog.findUnique({ where: { id: retryKey(g.id) } })) return false;
    const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(scope(g.id));
    const receipts = await tx.auditLog.findMany({ where: { actorType: "SYSTEM", entityType: "Game",
      entityId: g.id, action: "board-wizard:identity-response" }, take: 2 });
    const plan = missingIdentityPlan(ledger?.snapshot ?? null, receipts.map(row => {
      const m = JSON.parse(row.metaJson!);
      demand(m.costUnknown === false && m.modelMatches === true && !!m.usage && Number.isFinite(m.quotedCostCents));
      if (model === IMAGE26) demand(m.model === IMAGE26 && m.outcome === "MISSING_PIXELS" &&
        Number.isSafeInteger(m.quotedMicroUsd) && m.quotedMicroUsd / 10_000 === m.quotedCostCents);
      return { providerRequestId: m.providerRequestId, amountMicroUsd: model === IMAGE26 ? m.quotedMicroUsd : Math.ceil(m.quotedCostCents * 10_000),
        usageId: boardConditioningHash(m.usage) };
    }), model);
    if (!plan || dispatched !== (plan.attempt === 2)) return false;
    if (dispatched && await tx.asset.count({ where: { providerRequestId: JSON.parse(receipts[0]!.metaJson!).providerRequestId } })) return false;
    const marker = { version: RETRY_ACTION, source: boardConditioningHash([claim.gameId, claim.photoAssetId]), ...plan };
    await tx.auditLog.create({ data: { id: retryKey(g.id), actorType: "SYSTEM", entityType: "Game", entityId: g.id,
      action: RETRY_ACTION, metaJson: JSON.stringify(marker) } });
    const updated = await tx.generationJob.updateMany({ where: { id: job.id, status: "RUNNING", currentStep: "avatar", attempts: claim.jobAttempt,
      stepsJson: job.stepsJson }, data: { status: "QUEUED", currentStep: null, lastError: null,
      stepsJson: JSON.stringify({ ...steps, firstIdentityRetry: marker }) } });
    demand(updated.count === 1);
    return true;
  }));
}

export async function recoveredFirstAttempt(c: Container, gameId: string, photoId: string, marker: unknown) {
  const row = await c.db.auditLog.findUnique({ where: { id: retryKey(gameId) } });
  const game = await c.db.game.findUnique({ where: { id: gameId }, include: { orders: { include: { events: true } },
    owner: { select: { email: true } } } });
  demand(game && !game.deletedAt && !game.readyAt && !game.deliveredAt && game.paidAt && game.styleVersion === LOCAL_PATCH_STYLE
    && spendAllowedFor(spendGuard(), game.owner?.email) && paidRetryOrder(game.orders, game.ownerId, paidRetryProvider(c))
    && row?.entityId === gameId && row.entityType === "Game"
    && row.actorType === "SYSTEM" && row.action === RETRY_ACTION && row.metaJson === JSON.stringify(marker));
  const proof = JSON.parse(row.metaJson);
  demand(proof.version === RETRY_ACTION && proof.source === boardConditioningHash([gameId, photoId]) &&
    (proof.attempt === 1 || proof.attempt === 2));
  return proof.attempt as 1 | 2;
}

/** Only the response already in memory may be retried, on a confirmed abort
 * or failure to acquire a connection. Never retry a provider or uncertain commit. */
function retainIdentityWrite<T>(write: () => Promise<T>): Promise<T> {
  return retryDatabaseWrite(write, { retryAdditional: generationAdmissionTimeout });
}

/** One paid call at most. Billing survives a lost/deleted image publication. */
export async function generateBoardWizardIdentity(c: Container, claim: BoardWizardIdentityClaim, deps: {
  model?: ImageModel;
  /** The unchanged enrolled identityDispatch fingerprint also used to reserve. */
  fingerprint?: unknown;
  reserve(): Promise<void>; generate(): Promise<CharacterOutput>; provenance?: IdentityProvenance;
  /** A refused, unacquired reservation may defer; a dispatched call never may. */
  deferReservation?(error: unknown): Promise<boolean>;
  attempt?: number;
  onPersisted?(tx: Prisma.TransactionClient, ids: { identityAssetId: string; avatarAssetId: string }): Promise<void>;
}): Promise<boolean> {
  const budget = budgetFor(c);
  if (deps.attempt !== undefined && (!Number.isSafeInteger(deps.attempt) || deps.attempt < 1)) throw Error("Invalid identity attempt");
  if (deps.model === IMAGE26 && (deps.attempt ?? 1) > IDENTITY26_LIMIT) {
    await holdBoardWizardIdentity(c, claim, "identity-attempt-limit");
    return false;
  }
  if ((deps.attempt ?? 1) > 2) {
    const scenes = await c.db.gameScene.findMany({ where: { gameId: claim.gameId }, select: { sceneVersion: true } });
    demand(scenes.length === 9 && scenes.every(s => localPatchFamilyForVersion(s.sceneVersion)?.capabilities.refreshedIdentity));
  }
  const requestKey = `wizard:identity:${deps.attempt ?? 1}`;
  const model = deps.model ?? "gpt-image-2";
  const binding = model === IMAGE26 && deps.fingerprint !== undefined && claim.styleVersion === LOCAL_PATCH_STYLE ? {
    worldId: scope(claim.gameId), requestKey, operationFingerprint: boardConditioningHash(deps.fingerprint),
    reserveMicroUsd: IDENTITY26.holdMicroUsd, scope: "identity" as const,
  } : null;
  const permit = binding && localPatchImageCapacity(c, claim.gameId, tx => fenceBoardWizardIdentityClaim(tx, claim),
    (tx, retryAt) => queueBoardWizardIdentityCapacity(tx, claim, retryAt), claim);
  let emptyCompletion = false;
  let reserved = false;
  try {
    demand(enabled(claim.styleVersion) && c.storage.id === "db");
    await withTransactionRetry(c.db, tx => fenceBoardWizardIdentityClaim(tx, claim),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    if (binding && permit && (await budget.readRequest(binding.worldId, requestKey))?.state === "pending") {
      const retry = await permit.claim(binding);
      demand(retry);
      if (retry !== "claimed") {
        await withBoardWizardIdentityClaim(c, claim, tx => queueBoardWizardIdentityCapacity(tx, claim, retry.retryAt));
        return false;
      }
    } else await retryWriteConflict(deps.reserve);
    reserved = true;
    const character = await deps.generate().catch((error: unknown) => {
      if (model === IMAGE26 && error instanceof Identity26Error && error.receipt)
        return { ...error.receipt, costUnknown: false, failure: error.code };
      throw error;
    });
    const providerRequestId = /^req[-_][A-Za-z0-9_-]{1,160}$/.test(character.providerRequestId ?? "") && !character.providerRequestId?.includes("sk-") ? character.providerRequestId : null;
    const usage = character.usage && Object.keys(character.usage).length > 0 && Object.keys(character.usage).length <= 30
      && Object.entries(character.usage).every(([key, value]) => usageKeys.has(key) && Number.isSafeInteger(value) && value >= 0) ? character.usage : null;
    const known = !character.costUnknown && Number.isFinite(character.costCents) && character.costCents > 0
      && character.model === model && providerRequestId && usage;
    const quote = model === IMAGE26 && usage ? usage26({ input_tokens: usage.inputTokens,
      input_tokens_details: { text_tokens: usage.textInputTokens, image_tokens: usage.imageInputTokens },
      output_tokens: usage.outputTokens, total_tokens: usage.totalTokens }) : null;
    const amountMicroUsd = model === IMAGE26 ? quote?.amountMicroUsd : Math.ceil(character.costCents * 10_000);
    const billable = !!known && !!amountMicroUsd && (model !== IMAGE26 || (amountMicroUsd === character.costMicroUsd &&
      amountMicroUsd / 10_000 === character.costCents && usage.totalTokens !== undefined && Object.keys(usage).length === 5));
    // Billing-only receipt intentionally survives deletion/lost publication.
    // Unknown is explicit; a returned zero quote is never a free-call claim.
    const receipt = { id: newId("aud"), actorType: "SYSTEM", action: "board-wizard:identity-response", entityType: "Game", entityId: claim.gameId,
      metaJson: JSON.stringify({ providerRequestId, modelMatches: character.model === model, costUnknown: !billable,
        ...(model === IMAGE26 ? { model, quotedMicroUsd: billable ? amountMicroUsd : null,
          outcome: "failure" in character ? character.failure : "SHEET_RECEIVED" } : {}),
        quotedCostCents: Number.isFinite(character.costCents) && character.costCents >= 0 ? character.costCents : null, usage }) };
    const recorded = await retainIdentityWrite(() => c.db.auditLog.create({ data: receipt })).catch(async () => {
      // A lost acknowledgement is safe only for this exact, already persisted receipt.
      return c.db.auditLog.findFirst({ where: { ...receipt, actorId: null } }).catch(() => null);
    });
    // Even if the audit log is unavailable, keep the known bill. Never publish
    // from another writer's settlement, or replace a concurrent reconciliation.
    if (billable && amountMicroUsd) {
      const evidence: WorldChargeEvidence = { providerNamespace: "openai:find-me-existing",
        providerRequestId: character.providerRequestId!, usageId: boardConditioningHash(character.usage), rawUsage: character.usage as BudgetJson,
        model: character.model, amountMicroUsd, costBasis: "conservative-upper-estimate" };
      const { request } = await retainIdentityWrite(() => budget.settle(scope(claim.gameId), requestKey, evidence, { onlyPending: true }));
      demand((request.state === "settled" || request.state === "linked") && !request.conflicts.length && sameChargeEvidence(request.evidence, evidence));
    } else await retainIdentityWrite(() => budget.markUnknown(scope(claim.gameId), requestKey,
      "Identity response lacks trustworthy request-level billing evidence", { onlyPending: true }));
    demand(recorded);
    if ("failure" in character) {
      emptyCompletion = !!billable && character.failure === "MISSING_PIXELS";
      throw Error("BOARD_IDENTITY: no usable sheet");
    }
    if (model === IMAGE26) demand(billable && amountMicroUsd && amountMicroUsd <= 500_000);

    // If two unrelated games collide during storage, reuse the in-memory
    // provider response. Neither purchase nor settlement is in this closure.
    await withTransactionRetry(c.db, async tx => {
      await fenceBoardWizardIdentityClaim(tx, claim);
      const sheetId = newId("ast"), avatarId = newId("ast");
      for (const asset of [
        { id: sheetId, type: "IDENTITY_SHEET", visibility: "PRIVATE", png: character.sheetPng, width: character.sheetWidth, height: character.sheetHeight },
        { id: avatarId, type: "AVATAR", visibility: "GAME", png: character.avatarPng, width: character.avatarWidth, height: character.avatarHeight },
      ]) {
        const key = `${asset.visibility.toLowerCase()}/${asset.id}.png`;
        await tx.fileBlob.create({ data: { key, contentType: "image/png", data: new Uint8Array(asset.png) }, select: { key: true } });
        await tx.asset.create({ data: { id: asset.id, ownerId: claim.ownerId, type: asset.type, visibility: asset.visibility, mimeType: "image/png",
          storagePath: key, bytes: asset.png.length, width: asset.width, height: asset.height, provider: "openai",
          providerRequestId: known ? character.providerRequestId : null, costCents: asset.id === sheetId && known ? Math.round(character.costCents) : 0 } });
      }
      await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: "sheet:painted", entityType: "Asset", entityId: sheetId,
        metaJson: JSON.stringify({ gameId: claim.gameId, costCents: known ? character.costCents : 0, costUnknown: !known,
          requestId: known ? character.providerRequestId : null, model, usage: known ? character.usage : null,
          identityProvenance: deps.provenance ?? null }) } });
      await tx.childProfile.update({ where: { id: claim.childId }, data: { identityAssetId: sheetId, avatarAssetId: avatarId } });
      await deps.onPersisted?.(tx, { identityAssetId: sheetId, avatarAssetId: avatarId });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
    if (!known) { await holdBoardWizardIdentity(c, claim, "unresolved-identity"); return false; }
    return true;
  } catch (error) {
    if (reserved && binding && permit && error instanceof ImageCapacityRefusal) {
      await permit.defer(binding, error.retryAfterMs, error.retryProhibited);
      return false;
    }
    if (!reserved && error instanceof (await import("./board-conditioned-wizard")).GenerationPaused) throw error;
    if (!reserved && await deps.deferReservation?.(error)) return false;
    if (deps.attempt === 1 && deps.provenance && !deps.onPersisted &&
      (model !== IMAGE26 || !reserved || emptyCompletion) &&
      await deferMissingFirstIdentity(c, claim, reserved, model).catch(() => false)) return false;
    // A response may have been billed even if transport or postprocessing failed.
    // Known settled evidence is never downgraded. No raw exception is persisted.
    // A rejected fence or reservation owns no dispatch. A replacement worker
    // can already have a live reservation under the same request key.
    if (reserved) try {
      await retainIdentityWrite(() => budget.markUnknown(scope(claim.gameId), requestKey,
        "Identity dispatch has no retained complete output; operator reconciliation required", { onlyPending: true }));
    } catch { /* Existing ledger is still the authoritative unresolved reservation. */ }
    await holdBoardWizardIdentity(c, claim, "unresolved-identity");
    return false;
  }
}

/** A fixed-engine transition is a reroute, NEVER permission for legacy cleanup.
 * Fixed deleters revalidate that engine under their own Game -> Job fence. */
export type IdentityDeletionResult = boolean | null | { rerouteFixedStyle: string };
/** Return null for legacy/nonidentity routes. Lock before reading the identity
 * IDs: a pre-call snapshot would miss an identity committed meanwhile. */
export async function deleteBoardWizardIdentityGame(c: Container, gameId: string, actor: Actor, userId?: string): Promise<IdentityDeletionResult> {
  if (env().APP_ENV !== "qa" || c.storage.id !== "db") return null;
  // Turning off generation must not switch an in-flight identity's deletion
  // back to the unfenced legacy path. The durable reservation pins its engine.
  if (!enabled() && !await c.db.worldBudgetLedger.findUnique({ where: { worldId: scope(gameId) }, select: { worldId: true } })) return null;
  return withTransactionRetry(c.db, async tx => {
    const game = await tx.game.findUnique({ where: { id: gameId } });
    if (game?.styleVersion === LOCAL_PATCH_STYLE || game?.styleVersion.startsWith("fixed-sprite-")) return { rerouteFixedStyle: game.styleVersion };
    if (!game || game.packageTier !== "ONE_WORLD" ||
      !["PAID", "AVATAR_GENERATING", "GENERATION_FAILED", "MANUAL_REVIEW"].includes(game.status)) return null;
    // Already painted legacy games keep the existing full-target cleanup path.
    if (await tx.targetInstance.count({ where: { gameScene: { gameId }, OR: [{ spriteAssetId: { not: null } }, { variants: { some: {} } }] } })) return null;
    if (game.deletedAt || userId && userId !== game.ownerId) return false;
    if (actor.type === "ADMIN") {
      const administrator = await tx.user.findUnique({ where: { id: actor.id } });
      demand(administrator && (c.adminEmails ?? []).some(email => email.toLowerCase() === administrator.email.toLowerCase()));
    } else demand(actor.type === "USER" && actor.id === game.ownerId && userId === game.ownerId);
    const now = new Date();
    const changed = await tx.game.updateMany({ where: { id: gameId, updatedAt: game.updatedAt, deletedAt: null, styleVersion: game.styleVersion },
      data: { status: "DELETED", deletedAt: now, configJson: null, title: null, giftJson: null } });
    demand(changed.count === 1);
    await tx.generationJob.updateMany({ where: { gameId }, data: { status: "DONE", stepsJson: "{}", currentStep: null, lastError: null } });
    await purgeAdminAlertNotifications(tx, gameId);
    await deleteAdventureAlbum(tx, gameId, c.databaseUrl);
    const child = game.childProfileId ? await tx.childProfile.findUnique({ where: { id: game.childProfileId } }) : null;
    if (child && await tx.game.count({ where: { childProfileId: child.id, deletedAt: null, NOT: { id: gameId } } }) === 0) {
      const repairIds = new Set((await avatarRepairLineageAssets(tx, { childId: child.id, ownerId: game.ownerId })).map(asset => asset.id));
      await purgeAvatarRepairLineage(tx, { gameId, childId: child.id, ownerId: game.ownerId, now });
      for (const id of [child.originalPhotoAssetId, child.identityAssetId, child.avatarAssetId].filter((id): id is string => !!id)) {
        if (repairIds.has(id)) continue; // The lineage helper already applied every shared-consumer check.
        const asset = await tx.asset.findUniqueOrThrow({ where: { id } }); demand(asset.ownerId === game.ownerId);
        const aliases = await tx.asset.findMany({ where: { storagePath: asset.storagePath }, select: { id: true } });
        const elsewhere = await tx.childProfile.count({ where: { NOT: { id: child.id }, OR: [
          { originalPhotoAssetId: { in: aliases.map(a => a.id) } }, { identityAssetId: { in: aliases.map(a => a.id) } }, { avatarAssetId: { in: aliases.map(a => a.id) } },
        ] } });
        if (aliases.length === 1 && !elsewhere) {
          await tx.fileBlob.deleteMany({ where: { key: asset.storagePath } });
          await tx.asset.update({ where: { id }, data: { status: "DELETED", deletedAt: now } });
        }
      }
      await tx.childProfile.update({ where: { id: child.id }, data: { originalPhotoAssetId: null, identityAssetId: null, avatarAssetId: null, photoCropJson: null, deletedAt: now } });
    }
    await tx.gameScene.updateMany({ where: { gameId }, data: { configJson: null } });
    await tx.shareLink.updateMany({ where: { gameId }, data: { active: false, revokedAt: now } });
    await tx.auditLog.create({ data: { id: newId("aud"), actorType: actor.type, actorId: "id" in actor ? actor.id : null,
      action: "game:deleted-qa-identity", entityType: "Game", entityId: gameId } });
    return true; // Metadata-only identity budget survives deletion.
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}
