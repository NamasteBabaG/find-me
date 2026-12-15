import { pinDetectiveSourceScope } from "./generation/source-family-scope";
import { pinExplorersOperationalPolicy } from "./generation/explorers-operational-policy";
import { pinDetectivesOperationalPolicy } from "./generation/detectives-operational-policy";
import { pinWorldCostRule } from "./generation/world-cost-rule";
import { Prisma } from "@prisma/client";
import { DbStorage } from "@/infra/storage/db";
import { newDraftToken, newId } from "@/lib/ids";
import { normalizeChildName } from "@/lib/copy";
import { newChildAgeAllowed } from "@/domain/child-appearance";
import { PACKAGES, isPackageTier, purchasableTiers, type PackageTier } from "@/domain/package";
import { WORLDS_PER_ORDER } from "@/domain/offering";
import { InvalidTransitionError, isEditableDraft } from "@/domain/order-state";
import { boardSlugs } from "@/domain/world";
import type { CropBox } from "@/infra/generation/types";
import { pick, type Locale } from "@/i18n/config";
import { flowError, type FlowResult } from "@/i18n/errors";
import type { Container } from "./container";
import { pinJourneyWindowRelease } from './generation/journey-window-release';
import { checkPhoto, deleteAsset, dropPendingPhoto, settlePendingPhoto, storeAsset, storePendingPhoto } from "./asset.service";
import { checkUploadSafety, holdPhotoGuard, photoEpoch, photoUploadOpen } from "./photo-safety.service";
import { GameStatusConflict, transitionGame, statusOf } from "./game-status";
import { activeScenes, sceneBySlug } from "./scene-catalog.service";
import { boardsOfWorlds, purchasableWorlds } from "./world-catalog.service";
import { SYSTEM } from "./audit.service";
import { env } from "@/lib/env";
import { engineEnvironment } from "@/lib/engine-env";
import { QA_WIZARD_MOCK_STYLE } from "@/domain/generation/qa-wizard-mock";
import { DETECTIVES_SCENE_VERSION } from "@/domain/scene/local-patch-versions";
import { purchasingClosed, purchasingEnabled } from "@/lib/purchasing";
import { isFixedWorldStyle } from "./generation/fixed-world-stage-record";
import { LOCAL_PATCH_STYLE } from "./generation/local-patch-world";
import { INTEGRATED_COLLECTION_VERSION } from "../domain/scene/local-patch-versions";
import { assertNoOutstandingCheckout, DraftCheckoutInProgress, hasOutstandingCheckout } from "./draft-checkout-lock";
import { pinVisualReviewRelease, DUAL_VISUAL_REVIEW_V3 } from "./generation/visual-review-release";
import { pinNewQaWorldBudget } from "./generation/local-patch-qa-budget";
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from "./generation/painter-release";
import { pinQualityChannel } from "./generation/quality-channel";
import { pinLeanRelease, LOCAL_PATCH_LEAN_RELEASE } from "./generation/lean-release";
import { pinIdentitySourceRelease } from "./generation/identity-source-release";
import { localPatchSourceSelectionAllowed, pinLocalPatchSourceFamily } from "./generation/source-placement-release";
import { detectiveRelease, isSearchLevel, storedSearchLevel, type SearchLevel } from "@/domain/search-level";
import { DETECTIVE_RELEASES } from "../../content/worlds/detective-releases";
import { pinSearchLevelChoice, searchLevelAsked } from "./search-level-policy";

const paymentEditingError = () => flowError("CHECKOUT_IN_PROGRESS", "צריך לסיים את התשלום הקיים לפני שינוי הטיוטה.");

/**
 * The parent's creation flow, step by step. A "draft" is just a Game in
 * an editable status, owned by a cookie token until an email arrives.
 * Errors are returned as codes so the UI can speak the visitor's language.
 */

export type DraftGame = NonNullable<Awaited<ReturnType<typeof loadDraft>>>;

export async function loadDraft(c: Container, gameId: string) {
  return c.db.game.findUnique({ where: { id: gameId }, include: { childProfile: true, scenes: { orderBy: { orderIndex: "asc" } } } });
}

export { draftBelongsTo } from "@/domain/game/access";

export function gameLocale(game: { locale: string }): Locale {
  return game.locale === "he" ? "he" : "en";
}

/** `askSearchLevel`: the parent was shown the Explorers/Detectives cards while
 * creating this draft, so it must answer them before payment (and only then). */
export async function createDraft(c: Container, ownerId: string | null, locale: Locale, options: { askSearchLevel?: boolean; searchLevel?: SearchLevel } = {}): Promise<{ gameId: string; draftToken: string }> {
  const draftToken = newDraftToken();
  const styleVersion = newDraftStyleVersion();
  if (options.searchLevel !== undefined && !isSearchLevel(options.searchLevel)) throw Error("Invalid new draft search level");
  const selectedLevel = options.searchLevel ?? "explorers";
  const selectedVersion = sceneVersionForLevel(styleVersion, selectedLevel);
  if (selectedLevel === "detectives" && (selectedVersion === null || !(await searchLevelChoice(c, styleVersion)).detectives))
    throw Error("Detectives is unavailable for a new draft");
  // Pin the QA engine before the first generated preview. Existing games and
  // production drafts retain their own engine; no later flag can change this one.
  if (c.pinDualVisualReview && !c.visualReview) throw Error("Dual visual review credentials are not configured");
  const game = await c.db.$transaction(async tx => {
    const created = await tx.game.create({ data: { id: newId("game"), draftToken, ownerId, status: "DRAFT", locale,
      ...(styleVersion ? { styleVersion } : {}), ...(options.searchLevel === undefined ? {} : { searchLevel: options.searchLevel }) } });
    // A lean draft (local-patch-lean/v1) takes its own painter, judges and four-dollar ceiling instead.
    const lean = styleVersion === LOCAL_PATCH_STYLE ? c.leanRelease : undefined;
    if (styleVersion === LOCAL_PATCH_STYLE && c.pinDualVisualReview) {
      await pinVisualReviewRelease(tx, created.id, c.dualVisualReviewRelease);
      if (!lean) await pinNewQaWorldBudget(tx, created.id, c.storage?.id ?? "", c.dualVisualReviewRelease);
    }
    if (styleVersion === LOCAL_PATCH_STYLE) {
      await pinLocalPatchPainter(tx, created.id, lean ? undefined : c.localPatchPainter);
      await pinQualityChannel(tx, created.id, lean ? undefined : c.qualityChannel);
      await pinLeanRelease(tx, created.id, lean);
      await pinIdentitySourceRelease(tx, created.id);
      if (lean || selectedLevel === "detectives") {
        if (selectedVersion === null || selectedVersion === undefined) throw Error("A local-patch source family requires its exact scene version");
        const scoped = selectedVersion === 13 && await pinDetectiveSourceScope(tx, created.id, c.detectivesOperationalRelease, c.storage.id);
        if(scoped)await pinJourneyWindowRelease(tx,created.id,c.detectivesWindowRelease);
        if (!scoped) await pinLocalPatchSourceFamily(tx, created.id, { sceneVersion: selectedVersion, searchLevel: selectedLevel });
        if(selectedVersion===13 && !scoped)await pinDetectivesOperationalPolicy(tx,created.id,c.detectivesOperationalRelease,c.storage.id);
        if(selectedVersion===12)await pinExplorersOperationalPolicy(tx,created.id,c.explorersOperationalRelease,c.storage.id);
        // world-cost-rule/v1 beside the operational pin: alert above $5, stop and hold at $6. Kingdom's own pin wins at checkout.
        if(lean&&(selectedVersion===12?c.explorersOperationalRelease:selectedVersion===13?c.detectivesOperationalRelease:undefined))
          await pinWorldCostRule(tx,created.id,c.worldCostRule);
      }
      if (lean && c.localPatchPainter === LOCAL_PATCH_SUNBURST_PAINTER) await pinLocalPatchPainter(tx, created.id, c.localPatchPainter);
    }
    if (options.askSearchLevel) await pinSearchLevelChoice(tx, created.id);
    return created;
  });
  c.analytics.track("create_started", {});
  return { gameId: game.id, draftToken };
}

export async function setChildName(c: Container, gameId: string, rawName: string, ageYears?: number): Promise<FlowResult> {
  const name = normalizeChildName(rawName);
  if (name.length < 2) return flowError("NAME_TOO_SHORT", "כתבו שם של לפחות שתי אותיות.");
  if (ageYears !== undefined && !newChildAgeAllowed(ageYears)) return flowError("INVALID_CHILD_AGE", "בחרו את גיל הדמות במשחק, בין 4 ל־10.");
  try {
    return await c.db.$transaction(async tx => {
      const game = await tx.game.findUnique({ where: { id: gameId }, include: { childProfile: true } });
      if (!game || game.deletedAt || !isEditableDraft(statusOf(game))) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");
      const fenced = await tx.game.updateMany({ where: { id: game.id, updatedAt: game.updatedAt, status: game.status, deletedAt: null },
        data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
      if (fenced.count !== 1) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה.");
      await assertNoOutstandingCheckout(tx, gameId);
      const purchase = await tx.childWorldPurchase.findUnique({ where: { activeGameId: gameId } });
      if (purchase && (game.childProfile?.displayName !== name || ageYears !== undefined && game.childProfile?.ageYears !== ageYears)) {
        return flowError("DRAFT_LOCKED", "פרטי הדמות נשמרו להרפתקה הזאת.");
      }
      if (game.childProfile) await tx.childProfile.update({ where: { id: game.childProfile.id }, data: { displayName: name, ...(ageYears === undefined ? {} : { ageYears }) } });
      else {
        const child = await tx.childProfile.create({ data: { id: newId("chl"), ownerId: game.ownerId, displayName: name, ageYears } });
        await tx.game.update({ where: { id: gameId }, data: { childProfileId: child.id } });
      }
      await tx.game.update({ where: { id: gameId }, data: { title: pick({ en: `Where's ${name}?`, he: `איפה ${name}?` }, gameLocale(game)) } });
      return { ok: true } as const;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress || error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P1008"].includes(error.code)) return paymentEditingError();
    throw error;
  }
}

export async function attachPhoto(c: Container, gameId: string, input: { buffer: Buffer; mimeType: string; crop: CropBox | null }): Promise<FlowResult> {
  if (!purchasingEnabled()) return purchasingClosed();
  const game = await loadDraft(c, gameId);
  if (!game || !game.childProfile) return flowError("NEED_NAME", "קודם צריך להכניס שם.");
  const status = statusOf(game);
  if (!isEditableDraft(status)) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");

  // Read before the claim: a deletion or purge after this point turns away every write this upload makes.
  const epoch = await photoEpoch(c, gameId);
  // Claim the photo step together with the payment check. Checkout and edits
  // share the game write fence; no payment attempt can appear in the gap.
  let photoClaim: Date;
  try {
    const claimed = await c.db.$transaction(async tx => {
      const locked = await tx.game.updateMany({ where: { id: gameId, status: game.status, updatedAt: game.updatedAt, childProfileId: game.childProfileId, ownerId: game.ownerId, deletedAt: null },
        data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
      if (locked.count !== 1) return null;
      await assertNoOutstandingCheckout(tx, gameId);
      if (status === "PAYMENT_FAILED") await transitionGame(c, gameId, "CHECKOUT_PENDING", SYSTEM, { reason: "photo change" }, tx);
      if (status === "CHECKOUT_PENDING" || status === "PAYMENT_FAILED") await transitionGame(c, gameId, "PACKAGE_SELECTED", SYSTEM, { reason: "photo change" }, tx);
      await transitionGame(c, gameId, "PHOTO_UPLOADED", SYSTEM, undefined, tx);
      await transitionGame(c, gameId, "PHOTO_VALIDATING", SYSTEM, undefined, tx);
      return (await tx.game.findUniqueOrThrow({ where: { id: gameId }, select: { updatedAt: true } })).updatedAt;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!claimed) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה לפני העלאת התמונה.");
    photoClaim = claimed;
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress || error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P1008"].includes(error.code)) return paymentEditingError();
    if (error instanceof GameStatusConflict) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה.");
    throw error;
  }
  const check = await checkPhoto(input.buffer, input.mimeType);
  const validated = check.ok ? (await checkUploadSafety(c, gameId, input.buffer, { crop: input.crop, ageYears: game.childProfile.ageYears }, epoch)) ?? check : check;
  if (!validated.ok) {
    const rejected = await c.db.$transaction(async tx => {
      if (!await holdPhotoGuard(tx, gameId, epoch)) return false;
      if (!await fencePhotoCompletion(tx, game, photoClaim)) return false;
      await tx.game.update({ where: { id: gameId }, data: { lastError: check.ok ? validated.code : `${validated.code}: ${validated.reason}` } });
      await transitionGame(c, gameId, "PHOTO_REJECTED", SYSTEM, { code: validated.code }, tx);
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    if (!rejected) return flowError("DRAFT_LOCKED", "תמונה אחרת כבר התקבלה לטיוטה.");
    c.analytics.track("photo_rejected", { reason: validated.code });
    return flowError(validated.code, validated.reason);
  }

  try {
    if (!await swapDraftPhoto(c, game, photoClaim, epoch, input, validated)) return flowError("DRAFT_LOCKED", "תמונה אחרת כבר התקבלה לטיוטה.");
  } catch (error) {
    // The storage was out, or the row would not take the new pointer. The
    // draft used to be left in PHOTO_VALIDATING — which is not an editable
    // state — so the parent's next attempt was answered DRAFT_LOCKED and a
    // passing outage became a dead draft. Hand the step back instead.
    await releaseValidatingDraft(c, gameId, error, photoClaim);
    return flowError("UPLOAD_FAILED", "לא הצלחנו לשמור את התמונה. אפשר לנסות שוב.");
  }
  const purchase = await c.db.childWorldPurchase.findUnique({ where: { activeGameId: gameId } });
  if (purchase) {
    const selected = await selectPackage(c, gameId, "ONE_WORLD");
    if (!selected.ok) return selected;
  }
  c.analytics.track("photo_uploaded", {});
  c.analytics.track("photo_approved", {});
  return { ok: true };
}

async function fencePhotoCompletion(tx: Prisma.TransactionClient, game: DraftGame, photoClaim: Date): Promise<boolean> {
  const changed = await tx.game.updateMany({ where: { id: game.id, updatedAt: photoClaim, status: "PHOTO_VALIDATING", deletedAt: null,
    ownerId: game.ownerId, childProfileId: game.childProfileId, familyChildId: game.familyChildId },
    data: { updatedAt: new Date(Math.max(Date.now(), photoClaim.getTime() + 1)) } });
  if (changed.count !== 1) return false;
  await assertNoOutstandingCheckout(tx, game.id);
  return true;
}

/** Storage may finish after a newer upload or checkout. Only this exact photo
 * claim can publish its pointer and approval; a stale candidate is removed. */
async function swapDraftPhoto(c: Container, game: DraftGame, photoClaim: Date, epoch: number,
  input: { buffer: Buffer; crop: CropBox | null }, check: { mimeType: string; width: number; height: number }): Promise<boolean> {
  const child = game.childProfile!;
  // A draft deleted or purged while the photo was checked gets no copy of it, not even for a moment.
  if (!await photoUploadOpen(c, game.id, epoch)) return false;
  // Stored before the step, under a note that retention follows if the process dies before the step settles it:
  // writing a draft's bytes inside the step would hold the draft (and checkout) for the length of the upload.
  const asset = await storePendingPhoto(c, { ownerId: game.ownerId, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", buffer: input.buffer,
    mimeType: check.mimeType, width: check.width, height: check.height });
  let saved: boolean;
  try {
    saved = await c.db.$transaction(async tx => {
      if (!await holdPhotoGuard(tx, game.id, epoch)) return false;
      if (!await fencePhotoCompletion(tx, game, photoClaim)) return false;
      if (!await settlePendingPhoto(tx, asset.id)) return false;
      const changed = await tx.childProfile.updateMany({ where: { id: child.id, ownerId: game.ownerId, deletedAt: null,
        originalPhotoAssetId: child.originalPhotoAssetId, avatarAssetId: child.avatarAssetId, identityAssetId: child.identityAssetId },
        data: { originalPhotoAssetId: asset.id, avatarAssetId: null, photoCropJson: input.crop ? JSON.stringify(input.crop) : null } });
      if (changed.count !== 1) throw new GameStatusConflict(game.id, "PHOTO_VALIDATING", "PHOTO_VALIDATING");
      await tx.game.update({ where: { id: game.id }, data: { lastError: null } });
      await transitionGame(c, game.id, "PHOTO_APPROVED", SYSTEM, undefined, tx);
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    await dropPendingPhoto(c, asset.id);
    if (error instanceof GameStatusConflict || error instanceof DraftCheckoutInProgress) return false;
    throw error;
  }
  if (!saved) { await dropPendingPhoto(c, asset.id); return false; }
  for (const old of [child.originalPhotoAssetId, child.avatarAssetId]) await deleteAsset(c, old);
  return true;
}

/**
 * Where a paid game's new photo is written (Keren, 15.12: a process that died between storing the bytes and
 * cleaning up a refused step left a child's photo for a deleted game). With storage in the database, the default in
 * production, the bytes are written inside the guarded step and go with it if it is refused or fails: nothing to
 * clean up. Other storage (a developer's disk) cannot join a transaction: the copy is written first, under the
 * pending note retention follows.
 */
type PhotoRecord = Omit<Parameters<typeof storeAsset>[1], "id">;
const inTransaction = (c: Container, tx: Prisma.TransactionClient): Container => ({ ...c, db: tx as Container["db"], storage: new DbStorage(tx) });
const storedOutside = (c: Container, record: PhotoRecord) => c.storage.id === "db" ? Promise.resolve(null) : storePendingPhoto(c, record);

/**
 * Put the new photo in place, then drop what it replaced.
 *
 * The old way deleted the previous photo and avatar FIRST. A storage outage in
 * the middle then took the parent's existing photo with it and stored nothing
 * in its place: the child profile pointed at an asset whose bytes were gone.
 * Nothing is thrown away until the profile points at the replacement.
 */
type PhotoChild = { id: string; originalPhotoAssetId: string | null; avatarAssetId: string | null; identityAssetId: string | null };

/**
 * The paid game's new photo goes in under the photo guard (Codex, 15.12: an approval that arrived after the game
 * was deleted wrote a new private photo and pointed the deleted profile at it). The pointer, the cleared error and
 * the move back to drawing are one step, taken only while the upload's epoch stands and the game still waits for
 * a photo. A refused step deletes the copy it stored.
 */
async function swapChildPhoto(
  c: Container,
  gameId: string,
  epoch: number,
  ownerId: string | null,
  child: PhotoChild,
  input: { buffer: Buffer; crop: CropBox | null },
  check: { mimeType: string; width: number; height: number },
): Promise<boolean> {
  if (!await photoUploadOpen(c, gameId, epoch)) return false;
  const previous = [child.originalPhotoAssetId, child.avatarAssetId, child.identityAssetId];
  const record: PhotoRecord = {
    ownerId,
    type: "ORIGINAL_PHOTO",
    visibility: "PRIVATE",
    buffer: input.buffer,
    mimeType: check.mimeType,
    width: check.width,
    height: check.height,
  };
  const outside = await storedOutside(c, record);
  let saved = false;
  try {
    saved = await c.db.$transaction(async tx => {
      if (!await holdPhotoGuard(tx, gameId, epoch)) return false;
      if (outside && !await settlePendingPhoto(tx, outside.id)) return false;
      const asset = outside ?? await storeAsset(inTransaction(c, tx), record);
      const changed = await tx.childProfile.updateMany({
        where: { id: child.id, deletedAt: null, originalPhotoAssetId: child.originalPhotoAssetId, avatarAssetId: child.avatarAssetId, identityAssetId: child.identityAssetId },
        data: { originalPhotoAssetId: asset.id, avatarAssetId: null, identityAssetId: null, photoCropJson: input.crop ? JSON.stringify(input.crop) : null },
      });
      if (changed.count !== 1) return false;
      await tx.game.update({ where: { id: gameId }, data: { lastError: null } });
      // Back to drawing. AVATAR_GENERATING is resumable, so the next tick — the
      // creating page's or the cron's — picks the game up where it left off.
      await transitionGame(c, gameId, "AVATAR_GENERATING", SYSTEM, { reason: "new photo" }, tx);
      return true;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (outside) await dropPendingPhoto(c, outside.id);
    if (error instanceof GameStatusConflict || error instanceof InvalidTransitionError) return false;
    throw error;
  }
  if (!saved) { if (outside) await dropPendingPhoto(c, outside.id); return false; }
  // Only now: nothing still points at these.
  for (const old of previous) await deleteAsset(c, old);
  return true;
}

/**
 * A check that could not finish gives the step back to the parent.
 *
 * Fenced on purpose: if another request has already carried this draft out of
 * PHOTO_VALIDATING — a retry that succeeded, a delete — its state stands, and
 * this failure does not drag the draft backwards.
 */
async function releaseValidatingDraft(c: Container, gameId: string, error: unknown, photoClaim?: Date): Promise<void> {
  const reason = error instanceof Error ? error.message : String(error);
  try {
    await c.db.$transaction(async tx => {
      const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, select: { status: true, updatedAt: true } });
      if (statusOf(game) !== "PHOTO_VALIDATING" || photoClaim && game.updatedAt.getTime() !== photoClaim.getTime()) return;
      const changed = await tx.game.updateMany({ where: { id: gameId, status: "PHOTO_VALIDATING", updatedAt: game.updatedAt, deletedAt: null }, data: { lastError: `UPLOAD_FAILED: ${reason}`.slice(0, 500) } });
      if (changed.count !== 1) return;
      await transitionGame(c, gameId, "PHOTO_REJECTED", SYSTEM, { code: "UPLOAD_FAILED" }, tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (release) {
    if (release instanceof GameStatusConflict) return;
    throw release;
  }
}

/** Offer only complete worlds supported by the draft's pinned rendering engine. */
export function newDraftStyleVersion() {
  if (env().QA_WIZARD_MOCK === "on") return QA_WIZARD_MOCK_STYLE;
  // engine-launch/v1: QA, or a production that launched the engine. Otherwise no engine, and nothing is sold.
  return engineEnvironment() ? LOCAL_PATCH_STYLE : "";
}

export function sceneVersionForDraft(styleVersion: string) {
  return styleVersion === LOCAL_PATCH_STYLE ? INTEGRATED_COLLECTION_VERSION : undefined;
}

/** The content version that serves a search level on the draft's engine.
 * Explorers is the engine's existing collection; Detectives only a registered
 * release. null: that level has no boards on this engine. */
export function sceneVersionForLevel(styleVersion: string, level: SearchLevel): number | undefined | null {
  if (styleVersion === QA_WIZARD_MOCK_STYLE && level === "detectives") return DETECTIVES_SCENE_VERSION;
  return level === "explorers" ? sceneVersionForDraft(styleVersion) : detectiveRelease(DETECTIVE_RELEASES, draftEngine(styleVersion))?.sceneVersion ?? null;
}

/** A draft created without an engine gets the schema's default, so the question
 * asked before it exists matches the one asked after. */
const draftEngine = (styleVersion: string) => styleVersion || "collage-v1";

/** The worlds a level can be sold for now. Detectives needs the choice switched on
 * AND the world's own registered release: switching the choice off stops new
 * Detectives sales, and a world without a release is never offered at that level. */
export async function worldsForDraft(c: Container, styleVersion = newDraftStyleVersion(), level: SearchLevel = "explorers") {
  if (styleVersion === QA_WIZARD_MOCK_STYLE && env().QA_WIZARD_MOCK !== "on") return [];
  if (level === "explorers") return purchasableWorlds(c, sceneVersionForDraft(styleVersion));
  if (styleVersion === QA_WIZARD_MOCK_STYLE) {
    return (await purchasableWorlds(c, DETECTIVES_SCENE_VERSION)).filter(world => world.slug === "journey");
  }
  const release = detectiveRelease(DETECTIVE_RELEASES, draftEngine(styleVersion));
  if (env().SEARCH_LEVEL_CHOICE !== "on" || !release) return [];
  if (styleVersion === LOCAL_PATCH_STYLE && release.sceneVersion === 13) {
    const e = env();
    // A new family is offered only in the same configuration that can seal its
    // mandatory pins. Withdrawing new offers does not change an existing pin.
    if (!engineEnvironment() || e.LOCAL_PATCH_PROMPT_RELEASE !== "v19" || e.LOCAL_PATCH_IDENTITY_SOURCE !== "full-source-v1"
      || c.leanRelease !== LOCAL_PATCH_LEAN_RELEASE || !c.pinDualVisualReview || c.dualVisualReviewRelease !== DUAL_VISUAL_REVIEW_V3 || !c.visualReview) return [];
  }
  return (await purchasableWorlds(c, release.sceneVersion)).filter(world => release.worlds.has(world.slug) && (styleVersion !== LOCAL_PATCH_STYLE || world.slug !== "kingdom" || c.detectivesOperationalRelease === "detectives-operational/v1" && c.storage.id === "db"));
}

/** A Detectives selection is sellable only as whole worlds that are eligible
 * now, with exactly their boards at the release's version: no withdrawn world,
 * no stray or missing board, no other version under the Detectives name. */
export async function detectiveSelectionEligible(c: Container, game: { id?: string; styleVersion: string; scenes: readonly { sceneSlug: string; sceneVersion: number }[] }): Promise<boolean> {
  const version = sceneVersionForLevel(game.styleVersion, "detectives");
  if (version == null || !game.scenes.length) return false;
  if (game.styleVersion === LOCAL_PATCH_STYLE && (!game.id || !await localPatchSourceSelectionAllowed(c.db,
    { id: game.id, styleVersion: game.styleVersion }, "detectives", game.scenes))) return false;
  const held = new Set(game.scenes.map(scene => scene.sceneSlug));
  const chosen = (await worldsForDraft(c, game.styleVersion, "detectives")).filter(world => boardSlugs(world).some(slug => held.has(slug)));
  const expected = new Set(chosen.flatMap(world => boardSlugs(world)));
  return chosen.length > 0 && expected.size === game.scenes.length && held.size === game.scenes.length
    && game.scenes.every(scene => expected.has(scene.sceneSlug) && scene.sceneVersion === sceneBySlug(scene.sceneSlug, version).version);
}

export async function availablePackages(c: Container, styleVersion = newDraftStyleVersion(), availableWorldCount?: number, level: SearchLevel = "explorers") {
  // One world per order everywhere (domain/offering): the home page never advertises a bundle the wizard cannot build.
  return purchasableTiers(Math.min(WORLDS_PER_ORDER, availableWorldCount ?? (await worldsForDraft(c, styleVersion, level)).length));
}

/**
 * Whether the parent is asked to choose Explorers or Detectives for a draft on
 * this engine (optionally for one world). On qa and production only while a
 * Detectives world can actually be sold there: a level with nothing behind it
 * is never presented as available. Development shows the cards for review.
 */
export async function searchLevelChoice(c: Container, styleVersion = newDraftStyleVersion(), worldSlug?: string): Promise<{ shown: boolean; detectives: boolean }> {
  if (env().SEARCH_LEVEL_CHOICE !== "on") return { shown: false, detectives: false };
  const worlds = await worldsForDraft(c, styleVersion, "detectives");
  const detectives = worldSlug === undefined ? worlds.length > 0 : worlds.some(world => world.slug === worldSlug);
  return { shown: detectives || env().APP_ENV === "development", detectives };
}

export interface SearchLevelTerms {
  /** Only levels compatible with this immutable draft family are offered. */
  allowedLevels: readonly SearchLevel[];
  /** The name step shows the cards, and its action needs an answer. */
  asked: boolean;
  /** This draft was created while the cards were shown, so an answer must exist before payment. */
  required: boolean;
  /** The stored level cannot be sold now (Detectives switched off or withdrawn). */
  stale: boolean;
  /** A hosted payment may already be open: its terms stand, nothing is re-asked under it. */
  openPayment: boolean;
  /** Detectives can be chosen now on this draft's engine. */
  detectives: boolean;
}

/**
 * The search-level terms of one draft (null: the draft a new visitor is about to
 * create), decided in one place for the name step, its action, every later page
 * and checkout. Only a draft created while the cards were shown must answer them
 * (`createDraft`'s pin), so switching the choice on never traps an older draft or
 * an open payment. A stored level that can no longer be sold is asked again
 * unless a payment is already open.
 */
export async function searchLevelTerms(c: Container, draft: { id: string; styleVersion: string; searchLevel: string | null } | null): Promise<SearchLevelTerms> {
  const styleVersion = draft?.styleVersion ?? newDraftStyleVersion();
  const choice = await searchLevelChoice(c, styleVersion);
  const offered: readonly SearchLevel[] = choice.detectives ? ["explorers", "detectives"] : ["explorers"];
  if (!draft) return { asked: choice.shown, required: choice.shown, stale: false, openPayment: false,
    detectives: choice.detectives, allowedLevels: offered };
  const compatible = await Promise.all(offered.map(async level => ({ level, allowed: await localPatchSourceSelectionAllowed(c.db, draft, level) })));
  const allowedLevels = compatible.filter(row => row.allowed).map(row => row.level);
  const [pinned, openPayment] = await Promise.all([searchLevelAsked(c.db, draft.id), hasOutstandingCheckout(c.db, draft.id)]);
  const stored = storedSearchLevel(draft.searchLevel);
  const stale = stored === "detectives" && !choice.detectives || !await localPatchSourceSelectionAllowed(c.db, draft, stored);
  // Shown again while the choice is offered, while the draft still owes its answer, or
  // when its answer can no longer be sold; never over an open payment.
  const asked = !openPayment && (stale || pinned && (choice.shown || !draft.searchLevel));
  return { asked, required: pinned, stale, openPayment, detectives: choice.detectives && allowedLevels.includes("detectives"), allowedLevels };
}

const levelUnavailable = () => flowError("SEARCH_LEVEL_UNAVAILABLE", "מסלול הבלשים עוד לא פתוח בעולם הזה.");

export async function selectPackage(c: Container, gameId: string, tierRaw: string): Promise<FlowResult> {
  if (!isPackageTier(tierRaw)) return flowError("UNKNOWN_PACKAGE", "חבילה לא מוכרת.");
  const tier: PackageTier = tierRaw;
  const game = await loadDraft(c, gameId);
  if (!game || game.deletedAt || !isEditableDraft(statusOf(game))) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");
  const status = statusOf(game);
  if (!purchasableTiers(WORLDS_PER_ORDER).some(p => p.tier === tier)) return flowError("PACKAGE_UNAVAILABLE", "בכל הזמנה עולם אחד. עולם נוסף לאותו ילד נקנה בהזמנה נפרדת.");
  if (status === "DRAFT" || status === "PHOTO_UPLOADED" || status === "PHOTO_VALIDATING" || status === "PHOTO_REJECTED") return flowError("PHOTO_FIRST", "קודם צריך להעלות תמונה.");

  const level = storedSearchLevel(game.searchLevel);
  const version = sceneVersionForLevel(game.styleVersion, level);
  if (version === null || !await localPatchSourceSelectionAllowed(c.db, game, level)) return levelUnavailable();
  const worlds = await worldsForDraft(c, game.styleVersion, level);
  if (level === "detectives" && !worlds.length) return levelUnavailable();
  if (!purchasableTiers(Math.min(WORLDS_PER_ORDER, worlds.length)).some((p) => p.tier === tier)) return flowError("PACKAGE_UNAVAILABLE", "החבילה הזאת עדיין לא זמינה.");

  const purchase = await c.db.childWorldPurchase.findUnique({ where: { activeGameId: gameId } });
  if (purchase) {
    const world = worlds.find(w => w.slug === purchase.worldSlug);
    if (tier !== "ONE_WORLD" || !world || purchase.ownerId !== game.ownerId || purchase.familyChildId !== game.familyChildId) return flowError("DRAFT_LOCKED", "העולם נשמר להזמנה הזאת.");
    const pinned = boardSlugs(world);
    if (game.scenes.length !== pinned.length || !pinned.every(slug => game.scenes.some(s => s.sceneSlug === slug && s.sceneVersion === sceneBySlug(slug, version).version))) {
      return flowError("DRAFT_LOCKED", "בחירת העולם השתנתה.");
    }
    return fencedDraftEdit(c, game, async tx => {
      // Photo completion can resume this transition after an interrupted upload.
      if (status === "PHOTO_APPROVED") await transitionGame(c, gameId, "PACKAGE_SELECTED", SYSTEM, { source: "world-purchase" }, tx);
      return { ok: true };
    });
  }

  // Keep a deliberate choice when returning to this step. Fill only new slots;
  // catalog order is presentation, never an ownership or difficulty prerequisite.
  const held = new Set(game.scenes.map(s => s.sceneSlug));
  const chosen = worlds.filter(w => boardSlugs(w).every(slug => held.has(slug))).map(w => w.slug);
  const selection = [...chosen, ...worlds.map(w => w.slug).filter(slug => !chosen.includes(slug))].slice(0, PACKAGES[tier].worldCount);
  const boards = boardsOfWorlds(worlds.filter(w => selection.includes(w.slug)).map(w => w.slug));
  const replaced = await replaceDraftSelection(c, game, boards, tier);
  if (!replaced.ok) return replaced;
  c.analytics.track("package_selected", { packageTier: tier, sceneCount: boards.length });
  return { ok: true };
}

/**
 * A new photo for a game that is already paid for.
 *
 * QA can send a game back with "needs a new photo"; the state existed, the
 * admin could set it, and the parent had no way to answer it — the creating
 * page said "preparing" while the system waited for them. This is the answer:
 * the photo is checked and stored the same way as at checkout, everything
 * drawn from the old one is dropped, and the game goes back to drawing on the
 * same order. Nothing is bought again.
 */
export async function replacePhotoForPaidGame(c: Container, gameId: string, input: { buffer: Buffer; mimeType: string; crop: CropBox | null }): Promise<FlowResult> {
  const game = await c.db.game.findUnique({ where: { id: gameId }, include: { childProfile: true } });
  if (!game || !game.childProfile) return flowError("DRAFT_NOT_FOUND", "המשחק לא נמצא.");
  if (game.styleVersion === "local-patch-world-v1" || isFixedWorldStyle(game.styleVersion)) return flowError("DRAFT_LOCKED", "החלפת מקור מחייבת מסלול התאוששות מתאים.");
  if (statusOf(game) !== "NEEDS_NEW_PHOTO") return flowError("DRAFT_LOCKED", "המשחק לא מחכה לתמונה חדשה.");
  // Read before the check: a deletion or purge after this point turns away every write this upload makes.
  const epoch = await photoEpoch(c, gameId);
  const check = await checkPhoto(input.buffer, input.mimeType);
  const validated = check.ok ? (await checkUploadSafety(c, gameId, input.buffer, { crop: input.crop, ageYears: game.childProfile.ageYears }, epoch)) ?? check : check;
  if (!validated.ok) {
    c.analytics.track("photo_rejected", { reason: validated.code });
    return flowError(validated.code, validated.reason);
  }
  // Store, then point the profile at it, then drop the old sheet and avatar:
  // a storage outage here must not leave the paid game with no photo at all.
  if (!await swapChildPhoto(c, gameId, epoch, game.ownerId, game.childProfile, input, validated)) {
    return flowError("DRAFT_LOCKED", "המשחק לא מחכה לתמונה חדשה.");
  }
  c.analytics.track("photo_uploaded", {});
  c.analytics.track("photo_approved", {});
  return { ok: true };
}

/**
 * The parent picks WORLDS; each one brings its nine boards with it.
 *
 * A new adventure always starts with one world (Guy, 2026-11-18), so the wizard
 * has no package step: a draft that reaches the worlds without a package takes
 * the one-world package here, through `selectPackage` and all of its checks,
 * and then the world the parent chose. A draft that already has a package
 * keeps it.
 */
export async function selectWorlds(c: Container, gameId: string, slugs: string[]): Promise<FlowResult> {
  let game = await loadDraft(c, gameId);
  if (!game || game.deletedAt || !isEditableDraft(statusOf(game))) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");
  const tier = game.packageTier && isPackageTier(game.packageTier) ? game.packageTier : null;
  const want = PACKAGES[tier ?? "ONE_WORLD"].worldCount;
  const unique = Array.from(new Set(slugs));
  if (unique.length !== want) return flowError("WRONG_SCENE_COUNT", `בחרו בדיוק ${want} עולמות.`, { want });
  const level = storedSearchLevel(game.searchLevel);
  if (sceneVersionForLevel(game.styleVersion, level) === null || !await localPatchSourceSelectionAllowed(c.db, game, level)) return levelUnavailable();
  const offered = await worldsForDraft(c, game.styleVersion, level);
  if (level === "detectives" && !offered.length) return levelUnavailable();
  const available = new Set(offered.map((w) => w.slug));
  if (!unique.every((s) => available.has(s))) return flowError("SCENE_UNAVAILABLE", "אחד העולמות אינו זמין.");
  // Only a choice that can stand takes the package: nothing is written for a refused one.
  if (!tier) {
    const started = await selectPackage(c, gameId, "ONE_WORLD");
    if (!started.ok) return started;
    // The package write moved the draft's fence; the selection below writes against the new one.
    game = await loadDraft(c, gameId);
    if (!game || game.deletedAt || !isEditableDraft(statusOf(game))) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");
  }
  const purchase = await c.db.childWorldPurchase.findUnique({ where: { activeGameId: gameId } });
  if (purchase) return fencedDraftEdit(c, game, async () => purchase.worldSlug === unique[0] && unique.length === 1 && purchase.ownerId === game.ownerId && purchase.familyChildId === game.familyChildId
    ? { ok: true } : flowError("DRAFT_LOCKED", "העולם נשמר להזמנה הזאת."));
  const boards = boardsOfWorlds(offered.filter(w => unique.includes(w.slug)).map(w => w.slug));
  const replaced = await replaceDraftSelection(c, game, boards);
  if (!replaced.ok) return replaced;
  c.analytics.track("scenes_selected", { sceneCount: boards.length });
  return { ok: true };
}

/** Metadata, scene versions and status are one fenced write, never delete-then-hope. */
async function fencedDraftEdit(c: Container, game: DraftGame, work: (tx: Prisma.TransactionClient) => Promise<FlowResult>): Promise<FlowResult> {
  try {
    return await c.db.$transaction(async tx => {
      const claimed = await tx.game.updateMany({ where: { id: game.id, status: game.status, updatedAt: game.updatedAt, deletedAt: null,
        ownerId: game.ownerId, draftToken: game.draftToken, childProfileId: game.childProfileId, familyChildId: game.familyChildId,
        orders: { none: { paymentStatus: { in: ["PAID", "REFUNDED"] } } } },
        data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
      if (claimed.count !== 1) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה. רעננו ונסו שוב.");
      await assertNoOutstandingCheckout(tx, game.id);
      return work(tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress || error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P1008"].includes(error.code)) return paymentEditingError();
    if (error instanceof GameStatusConflict) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה. רעננו ונסו שוב.");
    throw error;
  }
}

async function replaceDraftSelection(c: Container, game: DraftGame, slugs: string[], tier?: PackageTier): Promise<FlowResult> {
  // The level is part of the pin: a Detectives draft never takes Explorers boards.
  const version = sceneVersionForLevel(game.styleVersion, storedSearchLevel(game.searchLevel));
  if (version === null) return levelUnavailable();
  // Resolve every version before touching the existing selection.
  const data = slugs.map((slug, i) => ({ id: newId("gsc"), gameId: game.id, sceneSlug: slug, sceneVersion: sceneBySlug(slug, version).version, orderIndex: i }));
  return fencedDraftEdit(c, game, async tx => {
      if (!await localPatchSourceSelectionAllowed(tx, game, storedSearchLevel(game.searchLevel), data)) return levelUnavailable();
      await tx.game.update({ where: { id: game.id }, data: { sceneCount: data.length, ...(tier ? { packageTier: tier } : {}) } });
      await tx.gameScene.deleteMany({ where: { gameId: game.id } });
      await tx.gameScene.createMany({ data });
      if (tier) {
        if (game.status === "PAYMENT_FAILED") await transitionGame(c, game.id, "CHECKOUT_PENDING", SYSTEM, { reason: "package change" }, tx);
        await transitionGame(c, game.id, "PACKAGE_SELECTED", SYSTEM, { tier }, tx);
      }
      return { ok: true };
  });
}

export async function draftSummary(c: Container, gameId: string) {
  const game = await loadDraft(c, gameId);
  if (!game) return null;
  const scenes = await activeScenes(c);
  const chosen = game.scenes.map((gs) => scenes.find((s) => s.slug === gs.sceneSlug)).filter((s): s is NonNullable<typeof s> => Boolean(s));
  const pkg = game.packageTier && isPackageTier(game.packageTier) ? PACKAGES[game.packageTier] : null;
  return { game, child: game.childProfile, scenes: chosen, pkg };
}
