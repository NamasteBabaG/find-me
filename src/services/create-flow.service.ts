import { pinTimelineOption, timelineAuthorized } from "./generation/time-travel-scope";
import { pinDetectiveSourceScope } from "./generation/source-family-scope";
import { pinExplorersOperationalPolicy } from "./generation/explorers-operational-policy";
import { pinDetectivesOperationalPolicy } from "./generation/detectives-operational-policy";
import { pinWorldCostRule } from "./generation/world-cost-rule";
import { Prisma } from "@prisma/client";
import { retryWriteConflict, withTransactionRetry } from "@/infra/db/retry-write-conflict";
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
import { flowError, type FlowErrorCode, type FlowResult } from "@/i18n/errors";
import { mockPhotoSafety } from "@/infra/photo-safety/types";
import type { Container } from "./container";
import { pinJourneyWindowRelease } from './generation/journey-window-release';
import { abandonPendingPhoto, checkPhoto, deleteAsset, reservePendingPhoto, settlePendingPhoto, storeAsset, type PendingPhoto } from "./asset.service";
import { guarded, photoEpoch, refuseUnderGuard, safetyRefusal, ScreeningClosed, screenUpload, withinStep, type ScreeningResult } from "./photo-safety.service";
import { GameStatusConflict, transitionGame, statusOf } from "./game-status";
import { activeScenes, sceneBySlug } from "./scene-catalog.service";
import { boardsOfWorlds, purchasableWorlds } from "./world-catalog.service";
import { SYSTEM } from "./audit.service";
import { env } from "@/lib/env";
import { engineEnvironment, newDraftAuthority } from "@/lib/engine-env";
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
import { outdatedDraftError, wizardDraftNeedsRestart, wizardSourceAllowed } from "./generation/image26-enrollment";
import { pinIdentitySourceRelease } from "./generation/identity-source-release";
import { pinBoardSpareRelease } from "./generation/board-spare-release";
import { pinPaintWidth } from "./generation/paint-width-release";
import { paidPhotoRestartPlan, paidPhotoRestartSteps } from "./generation/paid-photo-restart";
import { localPatchSourceSelectionAllowed, pinLocalPatchSourceFamily } from "./generation/source-placement-release";
import { detectiveRelease, isSearchLevel, storedSearchLevel, type SearchLevel } from "@/domain/search-level";
import { DETECTIVE_RELEASES } from "../../content/worlds/detective-releases";
import { pinSearchLevelChoice, searchLevelAsked } from "./search-level-policy";

const saveBusy = () => flowError("DRAFT_SAVE_BUSY", "לא הצלחנו לשמור את השלב הזה. אפשר לנסות שוב.");
const saveConflict = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && ["P2034", "P1008"].includes(error.code);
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

/** The wizard and a second world both freeze the engine contract in the game creation transaction. */
export async function pinDraftEngine(c: Container, tx: Prisma.TransactionClient, gameId: string, styleVersion: string,
  selectedLevel: SearchLevel, selectedVersion: number | undefined | null, askSearchLevel: boolean) {
  if (styleVersion === LOCAL_PATCH_STYLE && c.pinDualVisualReview && !c.visualReview)
    throw Error("Dual visual review credentials are not configured");
  const lean = styleVersion === LOCAL_PATCH_STYLE ? c.leanRelease : undefined;
  if (styleVersion === LOCAL_PATCH_STYLE && c.pinDualVisualReview) {
    await pinVisualReviewRelease(tx, gameId, c.dualVisualReviewRelease);
    if (!lean) await pinNewQaWorldBudget(tx, gameId, c.storage?.id ?? "", c.dualVisualReviewRelease);
  }
  if (styleVersion === LOCAL_PATCH_STYLE) {
    await pinLocalPatchPainter(tx, gameId, lean ? undefined : c.localPatchPainter);
    await pinQualityChannel(tx, gameId, lean ? undefined : c.qualityChannel);
    await pinLeanRelease(tx, gameId, lean);
    await pinIdentitySourceRelease(tx, gameId);
    await pinBoardSpareRelease(tx, gameId, selectedLevel);
    await pinPaintWidth(tx, gameId);
    if (lean || selectedLevel === "detectives") {
      if (selectedVersion === null || selectedVersion === undefined) throw Error("A local-patch source family requires its exact scene version");
      const scoped = selectedVersion === 13 && await pinDetectiveSourceScope(tx, gameId, c.detectivesOperationalRelease, c.storage.id);
      if (scoped) await pinJourneyWindowRelease(tx, gameId, c.detectivesWindowRelease);
      if (!scoped) await pinLocalPatchSourceFamily(tx, gameId, { sceneVersion: selectedVersion, searchLevel: selectedLevel });
      if (selectedVersion === 13 && !scoped) await pinDetectivesOperationalPolicy(tx, gameId, c.detectivesOperationalRelease, c.storage.id);
      if (selectedVersion === 12) await pinExplorersOperationalPolicy(tx, gameId, c.explorersOperationalRelease, c.storage.id);
      // world-cost-rule/v1 beside the operational pin: alert above $5, stop and hold at $6. Kingdom's own pin wins at checkout.
      if (lean && (selectedVersion === 12 ? c.explorersOperationalRelease : selectedVersion === 13 ? c.detectivesOperationalRelease : undefined))
        await pinWorldCostRule(tx, gameId, c.worldCostRule);
      if (lean && (selectedVersion === 12 || scoped) && c.worldCostRule) await pinTimelineOption(tx, gameId, selectedVersion);
    }
    if (lean && c.localPatchPainter === LOCAL_PATCH_SUNBURST_PAINTER) await pinLocalPatchPainter(tx, gameId, c.localPatchPainter);
  }
  if (askSearchLevel) await pinSearchLevelChoice(tx, gameId);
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
  const game = await withTransactionRetry(c.db, async tx => {
    const created = await tx.game.create({ data: { id: newId("game"), draftToken, ownerId, status: "DRAFT", locale,
      ...(styleVersion ? { styleVersion } : {}), ...(options.searchLevel === undefined ? {} : { searchLevel: options.searchLevel }) } });
    await pinDraftEngine(c, tx, created.id, styleVersion, selectedLevel, selectedVersion, !!options.askSearchLevel);
    return created;
  }, { timeout: 15_000 });
  c.analytics.track("create_started", {});
  return { gameId: game.id, draftToken };
}

export async function setChildName(c: Container, gameId: string, rawName: string, ageYears?: number): Promise<FlowResult> {
  const name = normalizeChildName(rawName);
  if (name.length < 2) return flowError("NAME_TOO_SHORT", "כתבו שם של לפחות שתי אותיות.");
  if (ageYears !== undefined && !newChildAgeAllowed(ageYears)) return flowError("INVALID_CHILD_AGE", "בחרו את גיל הדמות במשחק, בין 4 ל־10.");
  let version: Date | undefined;
  try {
    return await retryWriteConflict(() => c.db.$transaction<FlowResult>(async tx => {
      const game = await tx.game.findUnique({ where: { id: gameId }, include: { childProfile: true } });
      if (!game || game.deletedAt || !isEditableDraft(statusOf(game))) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");
      // A retry must not apply a stale form over a newer edit.
      version ??= game.updatedAt;
      if (game.updatedAt.getTime() !== version.getTime()) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה.");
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
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }), 5);
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress) return paymentEditingError();
    if (saveConflict(error)) return saveBusy();
    throw error;
  }
}

export async function attachPhoto(c: Container, gameId: string, input: { buffer: Buffer; mimeType: string; crop: CropBox | null }): Promise<FlowResult> {
  if (!purchasingEnabled()) return purchasingClosed();
  const game = await loadDraft(c, gameId);
  if (!game || !game.childProfile) return flowError("NEED_NAME", "קודם צריך להכניס שם.");
  const status = statusOf(game);
  if (!isEditableDraft(status)) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");

  if (game.styleVersion === LOCAL_PATCH_STYLE && !await wizardSourceAllowed(c.db, gameId, input.buffer, input.crop)) {
    if (await wizardDraftNeedsRestart(c.db, game)) return outdatedDraftError();
    return safetyRefusal("UNREADABLE");
  }

  // Read before the claim: a deletion or purge after this point turns away every write this upload makes.
  const epoch = await photoEpoch(c, gameId);
  // Claim the photo step together with the payment check. Checkout and edits
  // share the game write fence; no payment attempt can appear in the gap.
  let photoClaim: Date;
  try {
    const claimed = await retryWriteConflict(() => c.db.$transaction(async tx => {
      const locked = await tx.game.updateMany({ where: { id: gameId, status: game.status, updatedAt: game.updatedAt, childProfileId: game.childProfileId, ownerId: game.ownerId, deletedAt: null },
        data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
      if (locked.count !== 1) return null;
      await assertNoOutstandingCheckout(tx, gameId);
      if (status === "PAYMENT_FAILED") await transitionGame(c, gameId, "CHECKOUT_PENDING", SYSTEM, { reason: "photo change" }, tx);
      if (status === "CHECKOUT_PENDING" || status === "PAYMENT_FAILED") await transitionGame(c, gameId, "PACKAGE_SELECTED", SYSTEM, { reason: "photo change" }, tx);
      await transitionGame(c, gameId, "PHOTO_UPLOADED", SYSTEM, undefined, tx);
      await transitionGame(c, gameId, "PHOTO_VALIDATING", SYSTEM, undefined, tx);
      return (await tx.game.findUniqueOrThrow({ where: { id: gameId }, select: { updatedAt: true } })).updatedAt;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }), 5);
    if (!claimed) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה לפני העלאת התמונה.");
    photoClaim = claimed;
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress) return paymentEditingError();
    if (saveConflict(error)) return saveBusy();
    if (error instanceof GameStatusConflict) return flowError("DRAFT_LOCKED", "הטיוטה השתנתה.");
    throw error;
  }
  const check = await checkPhoto(input.buffer, input.mimeType);
  // A refusal keeps its code alone: no free text from a check or a storage error (Codex, 15.12).
  const refuse = (code: FlowErrorCode) => async (tx: Prisma.TransactionClient) => {
    if (!await fenced(() => fencePhotoCompletion(tx, game, photoClaim))) return false;
    await tx.game.update({ where: { id: gameId }, data: { lastError: code } });
    await transitionGame(c, gameId, "PHOTO_REJECTED", SYSTEM, undefined, tx);
    return true;
  };
  const replacedByAnother = () => flowError("DRAFT_LOCKED", "תמונה אחרת כבר התקבלה לטיוטה.");
  if (!check.ok) {
    if (!await refuseUnderGuard(c, gameId, epoch, refuse(check.code), check.code)) return replacedByAnother();
    return flowError(check.code, check.reason);
  }

  const child = game.childProfile;
  const record: PhotoRecord = { ownerId: game.ownerId, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", buffer: input.buffer,
    mimeType: check.mimeType, width: check.width, height: check.height };
  const note = await reservePhoto(c, record);
  let result: ScreeningResult;
  try {
    const photo = await (c.photoSafety ?? mockPhotoSafety).prepare(input.buffer, { crop: input.crop });
    if (!photo) {
      await abandonPhoto(c, note);
      if (!await refuseUnderGuard(c, gameId, epoch, refuse("UNREADABLE"), "UNREADABLE")) return replacedByAnother();
      return safetyRefusal("UNREADABLE");
    }
    result = await screenUpload(c, { gameId, epoch, ageYears: child.ageYears, photo,
      ready: tx => draftStillClaimed(tx, game, photoClaim),
      refuse: (tx, code) => refuse(code)(tx),
      // The photo is written in the step that points at it: a step that fails or is refused takes it along.
      accept: async tx => {
        if (!await fenced(() => fencePhotoCompletion(tx, game, photoClaim))) throw new ScreeningClosed();
        const asset = await storeInStep(c, tx, record, note);
        const changed = await tx.childProfile.updateMany({ where: { id: child.id, ownerId: game.ownerId, deletedAt: null,
          originalPhotoAssetId: child.originalPhotoAssetId, avatarAssetId: child.avatarAssetId, identityAssetId: child.identityAssetId },
          data: { originalPhotoAssetId: asset.id, avatarAssetId: null, photoCropJson: input.crop ? JSON.stringify(input.crop) : null } });
        if (changed.count !== 1) throw new ScreeningClosed();
        await tx.game.update({ where: { id: gameId }, data: { lastError: null } });
        await transitionGame(c, gameId, "PHOTO_APPROVED", SYSTEM, undefined, tx);
        if (inDatabase(c)) for (const old of [child.originalPhotoAssetId, child.avatarAssetId]) await deleteAsset(withinStep(c, tx), old);
      } });
  } catch (error) {
    await abandonPhoto(c, note);
    if (error instanceof GameStatusConflict || error instanceof DraftCheckoutInProgress) return replacedByAnother();
    // The storage was out, or the row would not take the new pointer. The
    // draft used to be left in PHOTO_VALIDATING — which is not an editable
    // state — so the parent's next attempt was answered DRAFT_LOCKED and a
    // passing outage became a dead draft. Hand the step back instead.
    await releaseValidatingDraft(c, gameId, epoch, photoClaim);
    return flowError("UPLOAD_FAILED", "לא הצלחנו לשמור את התמונה. אפשר לנסות שוב.");
  }
  if (result.kind !== "accepted") await abandonPhoto(c, note);
  if (result.kind === "closed") return replacedByAnother();
  if (result.kind === "refused") return safetyRefusal(result.code);
  // A developer's disk cannot join the step: what the photo replaced goes once nothing points at it.
  if (!inDatabase(c)) for (const old of [child.originalPhotoAssetId, child.avatarAssetId]) await deleteAsset(c, old);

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

/** A newer upload or a checkout took the draft: this upload's step is turned away, not failed. */
async function fenced(fence: () => Promise<boolean>): Promise<boolean> {
  try { return await fence(); }
  catch (error) { if (error instanceof DraftCheckoutInProgress) return false; throw error; }
}

/** Read only, before anything is paid: this upload still holds the draft's photo step. */
async function draftStillClaimed(tx: Prisma.TransactionClient, game: DraftGame, photoClaim: Date): Promise<boolean> {
  return await tx.game.count({ where: { id: game.id, updatedAt: photoClaim, status: "PHOTO_VALIDATING", deletedAt: null,
    ownerId: game.ownerId, childProfileId: game.childProfileId } }) === 1;
}

/**
 * Where a child's photo is written (Keren, 15.12, round 4). With storage in the database, the default in production,
 * the bytes are written inside the screening's step and go with it if it is refused or fails: nothing to clean up,
 * nothing for a sweep. Storage that cannot join a transaction (a developer's disk) gets a note before anything is
 * checked; the step settles it before writing the bytes, and the sweep, on every maintenance tick, deletes the
 * bytes of an upload that died with its note unsettled.
 */
type PhotoRecord = Omit<Parameters<typeof storeAsset>[1], "id">;
const inDatabase = (c: Container) => c.storage instanceof DbStorage;
const reservePhoto = (c: Container, record: PhotoRecord) => inDatabase(c) ? Promise.resolve(null) : reservePendingPhoto(c, record.visibility, record.mimeType);
const abandonPhoto = async (c: Container, note: PendingPhoto | null) => { if (note) await abandonPendingPhoto(c, note); };

async function storeInStep(c: Container, tx: Prisma.TransactionClient, record: PhotoRecord, note: PendingPhoto | null) {
  // The sweep already took the note: this upload died as far as anything else knows, and writes nothing.
  if (note && !await settlePendingPhoto(tx, note.id)) throw new ScreeningClosed();
  return storeAsset(withinStep(c, tx), { ...record, ...(note ? { id: note.id } : {}) });
}

/**
 * A check that could not finish gives the step back to the parent.
 *
 * Fenced on purpose: if another request has already carried this draft out of
 * PHOTO_VALIDATING — a retry that succeeded, a delete — its state stands, and
 * this failure does not drag the draft backwards. Under the photo guard, and
 * with the code alone: a deletion or a purge since turns it away.
 */
async function releaseValidatingDraft(c: Container, gameId: string, epoch: number, photoClaim: Date): Promise<void> {
  try {
    await guarded(c, gameId, epoch, async tx => {
      const changed = await tx.game.updateMany({ where: { id: gameId, status: "PHOTO_VALIDATING", updatedAt: photoClaim, deletedAt: null },
        data: { lastError: "UPLOAD_FAILED" } });
      if (changed.count !== 1) return;
      await transitionGame(c, gameId, "PHOTO_REJECTED", SYSTEM, undefined, tx);
    });
  } catch (release) {
    if (release instanceof GameStatusConflict) return;
    throw release;
  }
}

/** Offer only complete worlds supported by the draft's pinned rendering engine. */
export function newDraftStyleVersion() {
  if (env().QA_WIZARD_MOCK === "on") return QA_WIZARD_MOCK_STYLE;
  // engine-launch/v1: QA, or a production that launched the engine. Otherwise no engine, and nothing is sold.
  if (!engineEnvironment()) return "";
  // image26-production/v1: a production draft is born on the engine only under the production enrollment authority,
  // decided once, here. Without it production keeps its path without the engine (the face-crop pin would refuse it).
  return env().APP_ENV !== "production" || productionDraftAuthority() ? LOCAL_PATCH_STYLE : "";
}

const productionDraftAuthority = () => newDraftAuthority()?.kind === "production";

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
export async function worldsForDraft(c: Container, styleVersion = newDraftStyleVersion(), level: SearchLevel = "explorers", gameId?: string) {
  const worlds = await currentWorlds(c, styleVersion, level);
  if (!gameId || !worlds.some(w => w.slug === "time-travel")) return worlds;
  // A switch can enable sales for future drafts. It cannot add source authority to an existing draft.
  const version = sceneVersionForLevel(styleVersion, level);
  if ((version === 12 || version === 13) && await timelineAuthorized(c.db, gameId, version)) return worlds;
  return worlds.filter(w => w.slug !== "time-travel");
}

async function currentWorlds(c: Container, styleVersion: string, level: SearchLevel) {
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
    if (!engineEnvironment() || e.APP_ENV === "production" && !productionDraftAuthority()
      || e.LOCAL_PATCH_PROMPT_RELEASE !== "v19" || (e.LOCAL_PATCH_IDENTITY_SOURCE !== "full-source-v1" && e.LOCAL_PATCH_IDENTITY_SOURCE !== "face-crop-v1")
      || c.leanRelease !== LOCAL_PATCH_LEAN_RELEASE || !c.pinDualVisualReview || c.dualVisualReviewRelease !== DUAL_VISUAL_REVIEW_V3 || !c.visualReview) return [];
  }
  return (await purchasableWorlds(c, release.sceneVersion)).filter(world => world.slug === "time-travel" ? styleVersion === LOCAL_PATCH_STYLE && release.sceneVersion === 13 && !!c.detectivesOperationalRelease : release.worlds.has(world.slug) && (styleVersion !== LOCAL_PATCH_STYLE || world.slug !== "kingdom" || c.detectivesOperationalRelease === "detectives-operational/v1" && c.storage.id === "db"));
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
  const chosen = (await worldsForDraft(c, game.styleVersion, "detectives", game.id)).filter(world => boardSlugs(world).some(slug => held.has(slug)));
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
  const game = await loadDraft(c, gameId);
  if (!game || game.deletedAt || !isEditableDraft(statusOf(game))) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");
  return savePackage(c, game, tierRaw);
}

async function savePackage(c: Container, game: DraftGame, tier: PackageTier, requested?: string[]): Promise<FlowResult> {
  const gameId = game.id;
  const status = statusOf(game);
  if (!purchasableTiers(WORLDS_PER_ORDER).some(p => p.tier === tier)) return flowError("PACKAGE_UNAVAILABLE", "בכל הזמנה עולם אחד. עולם נוסף לאותו ילד נקנה בהזמנה נפרדת.");
  if (status === "DRAFT" || status === "PHOTO_UPLOADED" || status === "PHOTO_VALIDATING" || status === "PHOTO_REJECTED") return flowError("PHOTO_FIRST", "קודם צריך להעלות תמונה.");

  const level = storedSearchLevel(game.searchLevel);
  const version = sceneVersionForLevel(game.styleVersion, level);
  if (version === null || !await localPatchSourceSelectionAllowed(c.db, game, level)) return levelUnavailable();
  const worlds = await worldsForDraft(c, game.styleVersion, level, game.id);
  if (level === "detectives" && !worlds.length) return levelUnavailable();
  if (!purchasableTiers(Math.min(WORLDS_PER_ORDER, worlds.length)).some((p) => p.tier === tier)) return flowError("PACKAGE_UNAVAILABLE", "החבילה הזאת עדיין לא זמינה.");

  const purchase = await c.db.childWorldPurchase.findUnique({ where: { activeGameId: gameId } });
  if (purchase) {
    const world = worlds.find(w => w.slug === purchase.worldSlug);
    if (tier !== "ONE_WORLD" || !world || (requested && requested[0] !== purchase.worldSlug) || purchase.ownerId !== game.ownerId || purchase.familyChildId !== game.familyChildId) return flowError("DRAFT_LOCKED", "העולם נשמר להזמנה הזאת.");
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
  if (requested && !requested.every(slug => worlds.some(w => w.slug === slug))) return flowError("SCENE_UNAVAILABLE", "אחד העולמות אינו זמין.");
  const selection = requested ?? [...chosen, ...worlds.map(w => w.slug).filter(slug => !chosen.includes(slug))].slice(0, PACKAGES[tier].worldCount);
  const boards = boardsOfWorlds(worlds.filter(w => selection.includes(w.slug)).map(w => w.slug));
  const replaced = await replaceDraftSelection(c, game, boards, tier);
  if (!replaced.ok) return replaced;
  c.analytics.track("package_selected", { packageTier: tier, sceneCount: boards.length });
  if (requested) c.analytics.track("scenes_selected", { sceneCount: boards.length });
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
  if (isFixedWorldStyle(game.styleVersion)) return flowError("DRAFT_LOCKED", "החלפת מקור מחייבת מסלול התאוששות מתאים.");
  const localPatch = game.styleVersion === LOCAL_PATCH_STYLE;
  if (statusOf(game) !== "NEEDS_NEW_PHOTO") return flowError("DRAFT_LOCKED", "המשחק לא מחכה לתמונה חדשה.");
  const notWaiting = () => flowError("DRAFT_LOCKED", "המשחק לא מחכה לתמונה חדשה.");
  // A historical needs-photo URL must never decode or change an ineligible paid source.
  if (localPatch && (game.searchLevel !== "detectives" || !await paidPhotoRestartPlan(c, c.db, game))) return notWaiting();
  if (localPatch && !await wizardSourceAllowed(c.db, gameId, input.buffer, input.crop)) return notWaiting();
  // Read before the check: a deletion or purge after this point turns away every write this upload makes.
  const epoch = await photoEpoch(c, gameId);
  const check = await checkPhoto(input.buffer, input.mimeType);
  // A paid game keeps no refusal; its analytics go only while the game is still there.
  const noted = async () => true;
  if (!check.ok) {
    await refuseUnderGuard(c, gameId, epoch, noted, check.code);
    return flowError(check.code, check.reason);
  }
  const child = game.childProfile;
  const previous = [child.originalPhotoAssetId, child.avatarAssetId, child.identityAssetId];
  const record: PhotoRecord = { ownerId: game.ownerId, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", buffer: input.buffer,
    mimeType: check.mimeType, width: check.width, height: check.height };
  const note = await reservePhoto(c, record);
  let result: ScreeningResult;
  try {
    const photo = await (c.photoSafety ?? mockPhotoSafety).prepare(input.buffer, { crop: input.crop });
    if (!photo) {
      await abandonPhoto(c, note);
      await refuseUnderGuard(c, gameId, epoch, noted, "UNREADABLE");
      return safetyRefusal("UNREADABLE");
    }
    result = await screenUpload(c, { gameId, epoch, ageYears: child.ageYears, photo,
      ready: async tx => localPatch ? (await paidPhotoRestartPlan(c, tx, game)) !== null
        : await tx.game.count({ where: { id: gameId, status: "NEEDS_NEW_PHOTO", deletedAt: null } }) === 1,
      refuse: noted,
      // Put the new photo in place, then drop what it replaced, in one step: nothing is thrown away until the
      // profile points at the replacement, and a refused or failed step leaves no copy of the new one.
      accept: async tx => {
        // Lock order: the Game row before the ChildProfile, as a deletion takes them (Codex, 15.12).
        const locked = await tx.game.updateMany({ where: { id: gameId, ownerId: game.ownerId, childProfileId: child.id,
          status: "NEEDS_NEW_PHOTO", deletedAt: null }, data: { lastError: null } });
        if (locked.count !== 1) throw new ScreeningClosed();
        const restart = localPatch ? await paidPhotoRestartPlan(c, tx, game) : null;
        if (localPatch && !restart) throw new ScreeningClosed();
        const asset = await storeInStep(c, tx, record, note);
        if (restart) {
          const changedJob = await tx.generationJob.updateMany({ where: { id: restart.job.id, gameId, status: restart.job.status,
            attempts: restart.job.attempts, stepsJson: restart.job.stepsJson, updatedAt: restart.job.updatedAt },
          data: { status: "QUEUED", currentStep: null, nextEligibleAt: null, lastError: null, attempts: { increment: 1 },
            stepsJson: paidPhotoRestartSteps(restart.job.stepsJson, asset.id, restart.firstAttempt) } });
          if (changedJob.count !== 1) throw new ScreeningClosed();
        }
        const changed = await tx.childProfile.updateMany({
          where: { id: child.id, deletedAt: null, originalPhotoAssetId: child.originalPhotoAssetId, avatarAssetId: child.avatarAssetId, identityAssetId: child.identityAssetId },
          data: { originalPhotoAssetId: asset.id, avatarAssetId: null, identityAssetId: null, photoCropJson: input.crop ? JSON.stringify(input.crop) : null },
        });
        if (changed.count !== 1) throw new ScreeningClosed();
        // Back to drawing. AVATAR_GENERATING is resumable, so the next tick — the
        // creating page's or the cron's — picks the game up where it left off.
        await transitionGame(c, gameId, "AVATAR_GENERATING", SYSTEM, { reason: "new photo" }, tx);
        if (inDatabase(c)) for (const old of localPatch ? [child.originalPhotoAssetId] : previous) {
          if (old && (!localPatch || !await tx.childProfile.count({ where: { originalPhotoAssetId: old } })))
            await deleteAsset(withinStep(c, tx), old);
        }
      } });
  } catch (error) {
    await abandonPhoto(c, note);
    if (error instanceof GameStatusConflict || error instanceof InvalidTransitionError) return notWaiting();
    return flowError("UPLOAD_FAILED", "לא הצלחנו לשמור את התמונה. אפשר לנסות שוב.");
  }
  if (result.kind !== "accepted") await abandonPhoto(c, note);
  if (result.kind === "closed") return notWaiting();
  if (result.kind === "refused") return safetyRefusal(result.code);
  if (!inDatabase(c)) for (const old of previous) await deleteAsset(c, old);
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
  const game = await loadDraft(c, gameId);
  if (!game || game.deletedAt || !isEditableDraft(statusOf(game))) return flowError("DRAFT_LOCKED", "הטיוטה כבר לא ניתנת לעריכה.");
  const tier = game.packageTier && isPackageTier(game.packageTier) ? game.packageTier : null;
  const want = PACKAGES[tier ?? "ONE_WORLD"].worldCount;
  const unique = Array.from(new Set(slugs));
  if (unique.length !== want) return flowError("WRONG_SCENE_COUNT", `בחרו בדיוק ${want} עולמות.`, { want });
  // Validate and commit the chosen world and its package together.
  if (!tier) return savePackage(c, game, "ONE_WORLD", unique);
  const level = storedSearchLevel(game.searchLevel);
  if (sceneVersionForLevel(game.styleVersion, level) === null || !await localPatchSourceSelectionAllowed(c.db, game, level)) return levelUnavailable();
  const offered = await worldsForDraft(c, game.styleVersion, level, game.id);
  if (level === "detectives" && !offered.length) return levelUnavailable();
  const available = new Set(offered.map((w) => w.slug));
  if (!unique.every((s) => available.has(s))) return flowError("SCENE_UNAVAILABLE", "אחד העולמות אינו זמין.");
  const purchase = await c.db.childWorldPurchase.findUnique({ where: { activeGameId: gameId } });
  if (purchase) return fencedDraftEdit(c, game, async () => purchase.worldSlug === unique[0] && unique.length === 1 && purchase.ownerId === game.ownerId && purchase.familyChildId === game.familyChildId
    ? { ok: true } : flowError("DRAFT_LOCKED", "העולם נשמר להזמנה הזאת."));
  const boards = boardsOfWorlds(offered.filter(w => unique.includes(w.slug)).map(w => w.slug));
  const replaced = await replaceDraftSelection(c, game, boards);
  if (!replaced.ok) return replaced;
  c.analytics.track("scenes_selected", { sceneCount: boards.length });
  return { ok: true };
}

/** Report an open checkout only for the same draft and only with a real outstanding attempt. */
async function draftWriteFailure(db: Pick<Prisma.TransactionClient, "game" | "order">, game: DraftGame, busy: boolean): Promise<FlowResult> {
  const current = await db.game.findFirst({ where: { id: game.id, deletedAt: null, ownerId: game.ownerId,
    draftToken: game.draftToken, childProfileId: game.childProfileId, familyChildId: game.familyChildId }, select: { updatedAt: true, status: true } });
  if (current && await hasOutstandingCheckout(db, game.id)) return paymentEditingError();
  if (busy && current?.updatedAt.getTime() === game.updatedAt.getTime() && current.status === game.status) return saveBusy();
  return flowError("DRAFT_LOCKED", "הטיוטה השתנתה. רעננו ונסו שוב.");
}

/** Metadata, scene versions and status are one fenced write, never delete-then-hope. */
async function fencedDraftEdit(c: Container, game: DraftGame, work: (tx: Prisma.TransactionClient) => Promise<FlowResult>): Promise<FlowResult> {
  try {
    // Reacquire the original fence on each confirmed rollback. No uploads,
    // analytics, payments or other external effects are inside this callback.
    return await retryWriteConflict(() => c.db.$transaction<FlowResult>(async tx => {
      const claimed = await tx.game.updateMany({ where: { id: game.id, status: game.status, updatedAt: game.updatedAt, deletedAt: null,
        ownerId: game.ownerId, draftToken: game.draftToken, childProfileId: game.childProfileId, familyChildId: game.familyChildId,
        orders: { none: { paymentStatus: { in: ["PAID", "REFUNDED"] } } } },
        data: { updatedAt: new Date(Math.max(Date.now(), game.updatedAt.getTime() + 1)) } });
      if (claimed.count !== 1) return draftWriteFailure(tx, game, false);
      await assertNoOutstandingCheckout(tx, game.id);
      return work(tx);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }), 5);
  } catch (error) {
    if (error instanceof DraftCheckoutInProgress) return paymentEditingError();
    if (saveConflict(error)) return draftWriteFailure(c.db, game, true);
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
      // Avoid a predicate read/delete on an empty table for every new draft.
      // Repeated submits of the same selection also preserve the scene IDs.
      const same = data.length === game.scenes.length && data.every((row, i) => {
        const saved = game.scenes[i];
        return saved?.sceneSlug === row.sceneSlug && saved.sceneVersion === row.sceneVersion && saved.orderIndex === i;
      });
      if (!same) {
        if (game.scenes.length) await tx.gameScene.deleteMany({ where: { gameId: game.id } });
        await tx.gameScene.createMany({ data });
      }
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
