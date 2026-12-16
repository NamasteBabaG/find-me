import { localPatchFamilyForVersion } from "../../domain/scene/local-patch-family";
import { PilotIdentitySendCancelled } from "../../domain/generation/retained-purchase";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import type { Actor } from "../audit.service";
import { purgeAdminAlertNotifications } from "../admin-alert-deletion";
import { deleteAdventureAlbum } from "../adventure-album.service";
import { meteredGptImage2MicroUsd } from "../../infra/generation/openai";
import type { CharacterOutput, IdentityHttpDispatch } from "../../infra/generation/types";
import { env } from "../../lib/env";
import { engineEnvironment } from "../../lib/engine-env";
import { newId } from "../../lib/ids";
import { CasWorldBudgetRepository } from "../../infra/db/world-budget-repository";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { boardWizardBudget } from "./board-wizard-budget";
import { boardConditioningHash } from "./board-conditioned-source";
import type { BudgetJson } from "./world-budget";
import type { IdentityProvenance } from "./board-wizard-identity-gate";
import { LOCAL_PATCH_STYLE } from "./local-patch-world";
import { avatarRepairLineageAssets, purgeAvatarRepairLineage } from "./avatar-repair-lineage";
import { isolatedParallelPilotDatabase } from "./parallel-hide-release";
import { parallelPilotIdentityDispatch, stopForParallelOverrun } from "./parallel-hide-purchase-budget";
import { sendAdminAlert } from "../admin-alert.service";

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
  return c.db.$transaction(async tx => { await fenceBoardWizardIdentityClaim(tx, claim); return work(tx); },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
}

/** A classified stop is consumed by the QA branch; never put it back into the legacy retry queue. */
export async function holdBoardWizardIdentity(c: Container, claim: BoardWizardIdentityClaim, reason: "unresolved-identity" | "identity-enrollment-failed" | "identity-style-review-required" | "pilot-charge-overrun" | "pilot-send-cancelled") {
  try {
    await c.db.$transaction(async tx => {
      const lastError = reason === "pilot-send-cancelled" ? "board-wizard: pilot stopped before sending; reservation settled at zero"
        : `board-wizard: ${reason}; retained evidence requires reconciliation; no automatic repurchase`;
      // References may have been atomically published already. Deletion, owner
      // and lease must still match; another runner's state is never overwritten.
      const game = await tx.game.updateMany({ where: { id: claim.gameId, ownerId: claim.ownerId, childProfileId: claim.childId,
        styleVersion: claim.styleVersion, deletedAt: null, status: { in: ["PAID", "AVATAR_GENERATING", "GENERATION_FAILED"] } }, data: { status: "MANUAL_REVIEW", lastError } });
      const job = await tx.generationJob.findUnique({ where: { id: claim.jobId } });
      demand(game.count === 1 && job && job.attempts === claim.jobAttempt && job.status === "RUNNING");
      const changed = await tx.generationJob.updateMany({ where: { id: claim.jobId, attempts: claim.jobAttempt, status: "RUNNING" }, data: {
        status: reason === "pilot-charge-overrun" || reason === "pilot-send-cancelled" ? "FAILED" : "DONE",
        currentStep: null, lastError: reason === "pilot-send-cancelled" ? lastError : `board-wizard: ${reason}`,
        stepsJson: JSON.stringify({ ...JSON.parse(job.stepsJson), boardWizardIdentity: { version: "board-wizard-identity-lifecycle/v1", state: "held", reason } }),
      } });
      demand(changed.count === 1);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch {
    // Deletion or a replacement lease wins. Never rewrite that game/child or
    // rethrow into the legacy catch, which would resurrect a resumable failure.
    console.warn("[board-identity] hold could not acquire the live claim; retained reservation remains fail-closed");
  }
}

/** One paid call at most. Billing survives a lost/deleted image publication. */
export async function generateBoardWizardIdentity(c: Container, claim: BoardWizardIdentityClaim, deps: {
  reserve(): Promise<void | string>; generate(dispatch?: IdentityHttpDispatch): Promise<CharacterOutput>; provenance?: IdentityProvenance;
  /** A refused, unacquired reservation may defer; a dispatched call never may. */
  deferReservation?(error: unknown): Promise<boolean>;
  attempt?: number;
  onPersisted?(tx: Prisma.TransactionClient, ids: { identityAssetId: string; avatarAssetId: string }): Promise<void>;
}): Promise<boolean> {
  const budget = budgetFor(c);
  if (deps.attempt !== undefined && (!Number.isSafeInteger(deps.attempt) || deps.attempt < 1)) throw Error("Invalid identity attempt");
  if ((deps.attempt ?? 1) > 2) {
    const scenes = await c.db.gameScene.findMany({ where: { gameId: claim.gameId }, select: { sceneVersion: true } });
    demand(scenes.length === 9 && scenes.every(s => localPatchFamilyForVersion(s.sceneVersion)?.capabilities.refreshedIdentity));
  }
  const requestKey = `wizard:identity:${deps.attempt ?? 1}`;
  let reserved = false;
  try {
    demand(enabled(claim.styleVersion) && c.storage.id === "db");
    await c.db.$transaction(tx => fenceBoardWizardIdentityClaim(tx, claim), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    const fingerprint = await deps.reserve();
    reserved = true;
    const pilot = isolatedParallelPilotDatabase();
    if (pilot) demand(typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint));
    const dispatch = pilot ? parallelPilotIdentityDispatch(c, claim.gameId,
      { requestKey, scope: "identity", operationFingerprint: fingerprint as string },
      tx => fenceBoardWizardIdentityClaim(tx, claim)) : undefined;
    const character = dispatch ? await deps.generate(dispatch) : await deps.generate();
    const providerRequestId = /^req[-_][A-Za-z0-9_-]{1,160}$/.test(character.providerRequestId ?? "") && !character.providerRequestId?.includes("sk-") ? character.providerRequestId : null;
    const usage = character.usage && Object.keys(character.usage).length > 0 && Object.keys(character.usage).length <= 30
      && Object.entries(character.usage).every(([key, value]) => usageKeys.has(key) && Number.isSafeInteger(value) && value >= 0) ? character.usage : null;
    const amountMicroUsd = pilot ? meteredGptImage2MicroUsd(usage) : Math.ceil(character.costCents * 10_000);
    const known = !character.costUnknown && Number.isFinite(character.costCents) && character.costCents > 0
      && character.model === "gpt-image-2" && providerRequestId && usage && amountMicroUsd !== null && amountMicroUsd > 0;
    // Billing-only receipt intentionally survives deletion/lost publication.
    // Unknown is explicit; a returned zero quote is never a free-call claim.
    await c.db.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: "board-wizard:identity-response", entityType: "Game", entityId: claim.gameId,
      metaJson: JSON.stringify({ providerRequestId, modelMatches: character.model === "gpt-image-2", costUnknown: !known,
        quotedCostCents: Number.isFinite(character.costCents) && character.costCents >= 0 ? character.costCents : null, usage }) } });
    if (known) {
      const evidence = { providerNamespace: "openai:find-me-existing", providerRequestId: character.providerRequestId!,
        usageId: boardConditioningHash(character.usage), rawUsage: character.usage as BudgetJson, model: character.model,
        amountMicroUsd, costBasis: "conservative-upper-estimate" as const };
      if (pilot) await stopForParallelOverrun(c, scope(claim.gameId), requestKey, evidence);
      const settled = await budget.settle(scope(claim.gameId), requestKey, evidence);
      if (pilot && evidence.amountMicroUsd > settled.request.reserveMicroUsd) {
        await holdBoardWizardIdentity(c, claim, "pilot-charge-overrun");
        await sendAdminAlert(c, { gameId: claim.gameId, kind: "ceiling-held", problems: ["Pilot identity exceeded its empirical reservation"] })
          .catch(() => console.warn("[board-identity] pilot hold alert unavailable"));
        return false;
      }
    } else await budget.markUnknown(scope(claim.gameId), requestKey, "Identity response lacks trustworthy request-level billing evidence");

    await c.db.$transaction(async tx => {
      await fenceBoardWizardIdentityClaim(tx, claim);
      const sheetId = newId("ast"), avatarId = newId("ast");
      for (const asset of [
        { id: sheetId, type: "IDENTITY_SHEET", visibility: "PRIVATE", png: character.sheetPng, width: character.sheetWidth, height: character.sheetHeight },
        { id: avatarId, type: "AVATAR", visibility: "GAME", png: character.avatarPng, width: character.avatarWidth, height: character.avatarHeight },
      ]) {
        const key = `${asset.visibility.toLowerCase()}/${asset.id}.png`;
        await tx.fileBlob.create({ data: { key, contentType: "image/png", data: new Uint8Array(asset.png) } });
        await tx.asset.create({ data: { id: asset.id, ownerId: claim.ownerId, type: asset.type, visibility: asset.visibility, mimeType: "image/png",
          storagePath: key, bytes: asset.png.length, width: asset.width, height: asset.height, provider: "openai",
          providerRequestId: known ? character.providerRequestId : null, costCents: asset.id === sheetId && known ? Math.round(character.costCents) : 0 } });
      }
      await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: "sheet:painted", entityType: "Asset", entityId: sheetId,
        metaJson: JSON.stringify({ gameId: claim.gameId, costCents: known ? character.costCents : 0, costUnknown: !known,
          requestId: known ? character.providerRequestId : null, model: "gpt-image-2", usage: known ? character.usage : null,
          identityProvenance: deps.provenance ?? null }) } });
      await tx.childProfile.update({ where: { id: claim.childId }, data: { identityAssetId: sheetId, avatarAssetId: avatarId } });
      await deps.onPersisted?.(tx, { identityAssetId: sheetId, avatarAssetId: avatarId });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30_000 });
    if (!known) { await holdBoardWizardIdentity(c, claim, "unresolved-identity"); return false; }
    return true;
  } catch (error) {
    if (error instanceof PilotIdentitySendCancelled) {
      await holdBoardWizardIdentity(c, claim, "pilot-send-cancelled");
      return false;
    }
    if (!reserved && await deps.deferReservation?.(error)) return false;
    // A response may have been billed even if transport or postprocessing failed.
    // Known settled evidence is never downgraded. No raw exception is persisted.
    try {
      const request = await budget.readRequest(scope(claim.gameId), requestKey);
      if (request?.state === "pending") await budget.markUnknown(scope(claim.gameId), requestKey, "Identity dispatch has no retained complete output; operator reconciliation required");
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
  return c.db.$transaction(async tx => {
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
