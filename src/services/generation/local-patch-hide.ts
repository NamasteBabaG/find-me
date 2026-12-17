import { decisionSpot, recordHideDecision } from "./hide-decision";
import { selectedSpare } from "./source-placement-release";
import { sourcePlacementSha256 } from "../../domain/scene/source-placement-release";
import { readSpareChoice, rememberFirstRefusal } from "./spare-choice";
import { nativeDetailRepairOf } from "./native-detail-evidence";
import { sunburstRequiredPaintCapacity } from "./sunburst-review-capacity";
import { LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256 } from "../../infra/generation/openai-local-patch";
import { nativeDetailSubjectDirection } from "./native-detail-painter";
import { requireWholeSourceContextPurchase } from "./whole-source-context-repair";
import { fenceWholeSourceContextPurchase } from "./whole-source-context-pin";
import { sourceBodyBirthForHide } from "./source-placement-release";
import { oneHideDigest, ownerRepairCheckpoint, readOwnerHidePlan } from "./one-hide-owner-record";
import { localPatchEvidenceRecovery } from "./local-patch-review-recovery";
import { ownerRepairableHide, ownerRepairAttemptAllowed } from "../../domain/generation/one-hide-owner-recovery";
import { windowStoppedRows,recordWindowAttemptSource } from './repeat-window-stop';
import { sourceBodyBirthMarkerFor, fenceSourceBodyBirthPurchase } from "./detectives-operational-policy";
import { requireSourceBodyPurchase } from './source-body-repair';
import { fenceSourceBodyPurchase } from './source-body-repair-pin';
import { requireSourceHeadPurchase, fenceSourceHeadPurchase } from './source-head-recovery';
import { requireJourneyHeadPurchase, fenceJourneyHeadPurchase } from './journey-source-head-recovery';
import { nativeMaskTailCandidate, type NativeMaskTailMarker } from "../../domain/generation/native-mask-tail";
import { guidedFrameCandidate, guidedFrameMarker, newGuidedFrameMarker, guidedFrameVersionMatches, GUIDED_FRAME_MIN_CAPACITY_MICRO_USD, type GuidedFrameMarker } from "../../domain/generation/guided-frame-recovery";
import { requireDetectivesNativeMaskTail } from "./detectives-completion-budget";
import { singleLowReviewAuthorization, hasSingleLowCapacity } from "./single-low-policy";
import { WorldBudgetError } from "./world-budget";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { createHash } from "node:crypto";
import { TARGET_HEAD_VISIBLE_VERSION } from "../../domain/generation/target-head-return";
import { Prisma } from "@prisma/client";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Container } from "../container";
import { newId } from "../../lib/ids";
import { sha256Bytes } from "./fixed-sprite";
import { sceneBySlug } from "../scene-catalog.service";
import {
  assertPlaceable, cropOf,
  type LocalPatchBoard, type LocalPatchHide,
} from "../../domain/scene/local-patch-hides";
import { fenceLocalPatchImages, localPatchImageIsolation, LocalPatchRetainedPurchaseStore } from "./local-patch-lifecycle";
import { normalizeBoardWizardIdentity } from "./board-wizard-identity";
import { requireBoardWizardIdentityApproval } from "./board-wizard-identity-gate";
import { identityStyleCatalogSha256 } from "./local-patch-identity-catalog";
import { assertGenerationSpendAllowed, boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { localPatchGeometry, type LocalPatchGeometry } from "./local-patch-geometry";
import { renderLocalPatchHide, type LocalPatchRenderDeps } from "./local-patch-render";
import { resolveLocalPatchBoardsForGame } from "./source-placement-release";
import { assertAuthoredLocalPatchPlacement } from "./local-patch-authored-return";
import { subjectDirectionFor } from "./local-patch-subject-review";
import { LOCAL_PATCH_PROMPT_VERSION, LOCAL_PATCH_BOARD_DRAWN_PROMPT_VERSION, LOCAL_PATCH_FIVE_PROMPT_VERSION, LOCAL_PATCH_CANONICAL_PROMPT_VERSION, LOCAL_PATCH_AGE_PROMPT_VERSION, LOCAL_PATCH_IDENTITY_LOCK_PROMPT_VERSION, LOCAL_PATCH_INTEGRATED_PROMPT_VERSION, LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION, LOCAL_PATCH_AGE_BODY_PROMPT_VERSION, LOCAL_PATCH_AGE_BODY_PROP_PROMPT_VERSION, LOCAL_PATCH_FOREGROUND_PROMPT_VERSION, LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION, LOCAL_PATCH_BOARD_PAINT_PROMPT_VERSION, pinnedLocalPatchPromptVersion, paintRecipeForPinnedPrompt, localPatchRepairChecks, type LocalPatchRepairCheck } from "./local-patch-prompt";
import { prepareLocalPatchIdentityReferences } from "./local-patch-identity-reference";
import { buildBoardPeopleStyle } from "./board-wizard-identity-style";
import type { PatchGeometry } from "./patch";
import { readPinnedLocalPatchArt } from "./local-patch-art";
import { readCollectionArt } from "./collection-art";
import { env } from "../../lib/env";
import { LOCAL_PATCH_MAX_ATTEMPTS, LOCAL_PATCH_NORMAL_ATTEMPTS, localPatchFinalRepairAllowed, nextLocalPatchAttempt } from "../../domain/scene/local-patch-attempts";
import { isKingdomAlternate, kingdomFallbackRecoveryFrom } from './source-placement-release';
import { kingdomFallbackPainting } from './kingdom-fallback-recovery';
import { isLocalPatchAdvisoryVersion, isLocalPatchAgeVersion, isLocalPatchStrictVersion } from "../../domain/scene/local-patch-catalog";
import { requireLocalPatchExtraAttempt, fenceLocalPatchExtraAttempt } from "./local-patch-extra-attempt";
import { localPatchPublicationGeometryHash } from "./local-patch-publication-policy";
import { initialAdaptiveRecovery, prepareAdaptiveRecovery } from "./local-patch-adaptive-recovery";
import { PLACEMENT_GUIDE_V2_VERSION, placementGuideOf, placementGuideSchema, type PlacementGuide } from "../../domain/generation/placement-guide";
import { expectedGuidedLocalPatchReturn } from "./local-patch-authored-return";
import { maskForHide } from "../../domain/scene/local-patch-hides";
import { PENDING_IMAGE_LEASE_MS } from "../../domain/generation/pending-image-lease";
import { ParallelHideSourceChanged, type ParallelHideInputs } from "./parallel-hide-inputs";
import { paintSendKey, paintSendNumber } from "../../domain/generation/parallel-paint-key";
import { claimParallelPaintDispatch, parallelHidePurchaseLedger, readParallelPaintDispatch, retainParallelPaintSignal } from "./parallel-hide-purchase-budget";
import { sameLocalPatchSubmission } from "../../infra/generation/bounded-local-patch-edit";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
export { LOCAL_PATCH_MAX_ATTEMPTS, nextLocalPatchAttempt } from "../../domain/scene/local-patch-attempts";

/**
 * One hide, through the product rather than through a script.
 *
 * Everything below this has been proved on its own: the purchase boundary, the
 * real ledger, the retained store on disk. What was still missing is the part
 * that makes a paid render worth anything - somebody has to decide it may be
 * bought, keep what came back where the game can find it, and write down where
 * the child ended up so a player can tap her. That is this.
 *
 * The order matters and is not decoration:
 *
 *   placements checked ──► identity approved ──► attempt reserved ──► bought
 *                                                                     │
 *                     row written ◄── geometry measured ◄── asset kept ┘
 *
 * Approval comes before the attempt is even counted, because an unapproved
 * identity must cost nothing, and the attempt is counted before the dispatch,
 * because a process killed mid-render must not wake up with a fresh allowance.
 *
 * THE ATTEMPT NUMBER IS PART OF THE REQUEST KEY, which makes counting it a
 * money question rather than bookkeeping. Counting "attempts started" and then
 * resuming at the next number would give a crashed attempt a NEW key - and a new
 * key is a new purchase of a render that was already paid for. So an attempt is
 * started (`attempts = N`, row still PENDING) and only concluded when there is
 * an answer about the picture; a restart finds N unconcluded and runs N again,
 * which is exactly the key `purchaseOnce` replays.
 *
 * Every hide is cut from the board's ORIGINAL art, never from a board with its
 * neighbours already painted in. Two reasons, and the second is the important
 * one: no two hides on a board reach into each other's painted area (that is
 * what `assertPlaceable` guarantees), so there is nothing to see; and a crop
 * that depended on which siblings happened to be finished would change its
 * fingerprint when one of them landed - stranding a render that was already
 * bought, in the name of accuracy nobody can see.
 */

/** The variant a local-patch hide occupies; B is a second world's problem. */
export const LOCAL_PATCH_VARIANT = "A";
export const LOCAL_PATCH_PROVIDER = "local-patch";

export type LocalPatchHideState =
  /** Bought, judged, kept and written down. */
  | "generated"
  /** Already done; nothing was bought. */
  | "already-generated"
  /** The judge said no, or the reply could not be trusted. Another attempt may run. */
  | "refused"
  /** Out of attempts. A person looks now. */
  | "gave-up"
  /** The purchase could not go ahead. Not a statement about the picture. */
  | "stopped"
  /**
   * A reservation is held for something that was never dispatched. Nothing was
   * charged, nothing will get better by waiting, and a person has to release it.
   */
  | "held";

export type LocalPatchHideOutcome = {
  readonly boardId: string;
  readonly hideId: string;
  readonly targetId: string;
  readonly state: LocalPatchHideState;
  readonly reason: string | null;
  readonly attempt: number;
  readonly attempts: number;
  readonly assetId: string | null;
  readonly geometry: PatchGeometry | null;
  readonly geometryBasis: LocalPatchGeometry["basis"] | null;
  readonly renderCents: number;
  readonly judgeCents: number;
  readonly costUnknown: boolean;
  readonly replayed: boolean;
  readonly waitingForPurchase?: boolean;
  readonly failureReceipt?: Awaited<ReturnType<typeof renderLocalPatchHide>>["failureReceipt"];
};

export type LocalPatchHideDeps = Pick<LocalPatchRenderDeps, "render" | "judge" | "renderPolicySha256" | "prepareBoundedRender"> & {
  /**
   * The board's own pinned art, by the path the placement declares. The default
   * reader resolves the tracked release and verifies its hashes. Injection is
   * for isolated tests/authoring, not a dependency on a private work/ folder.
   */
  readonly readBoardArt?: (art: string, expectedSha256: string) => Promise<Buffer>;
  /** Required unless a judge is supplied; the service never reaches for a credential itself. */
  readonly apiKey?: string;
  /**
   * Proof, inside the transaction that writes the target, that the caller still
   * holds this work. Supplied by the queue slice; a worker whose lease was taken
   * over finishes its render and writes nothing. Throwing is how it says no.
   */
  readonly fence?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** Used only by a verified finite Paris Sunburst head authority. */
  readonly sunburstHeadRender?: LocalPatchRenderDeps["render"];
};

function demand(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(`LOCAL_PATCH_HIDE: ${message}`); }

/**
 * One picture, one address, and never bytes that nothing names.
 *
 * The address is keyed on the bytes the judge actually saw, so a re-run after a
 * lost write lands on the same row instead of leaving a second copy of the same
 * child behind - and a DIFFERENT render can never arrive at an address that
 * already holds one, which is the failure that would matter.
 *
 * The row and bytes commit together behind the deletion fence. A row left by
 * an older interrupted write is repaired here, but a deleted game can never
 * gain a row or have its bytes restored.
 */
async function keepHidePicture(c: Container, input: {
  readonly id: string; readonly gameId: string; readonly ownerId: string | null; readonly buffer: Buffer;
  readonly type: "TARGET_SPRITE" | "REJECTED_PATCH"; readonly visibility: "GAME" | "PRIVATE";
  readonly width: number; readonly height: number; readonly costCents: number;
  readonly fence?: LocalPatchHideDeps["fence"];
  readonly parallel?: true;
}) {
  const key = `${input.visibility.toLowerCase()}/${input.id}.png`;
  demand(c.storage.id === "db", "local-patch imagery requires DB-backed private storage");
  return c.db.$transaction(async tx => {
    await fenceLocalPatchImages(tx, input.gameId);
    await input.fence?.(tx);
    const existing = await tx.asset.findUnique({ where: { id: input.id } });
    if (existing) {
      demand(existing.storagePath === key && existing.status === "READY" && !existing.deletedAt && existing.type === input.type
        && existing.ownerId === input.ownerId && existing.visibility === input.visibility
        && existing.provider === LOCAL_PATCH_PROVIDER && existing.providerRequestId === input.gameId,
      `${input.id} already exists and is not the picture this hide kept`);
    } else {
      await tx.asset.create({ data: {
        id: input.id, ownerId: input.ownerId, type: input.type, visibility: input.visibility,
        storagePath: key, mimeType: "image/png", width: input.width, height: input.height,
        bytes: input.buffer.byteLength, provider: LOCAL_PATCH_PROVIDER, providerRequestId: input.gameId,
        costCents: Math.round(input.costCents),
      } });
    }
    // Same transaction as the row and lifecycle fence: deletion cannot purge
    // between the row and the blob, then have a late put recreate the picture.
    await tx.fileBlob.upsert({ where: { key }, update: {}, create: {
      key, data: new Uint8Array(input.buffer), contentType: "image/png",
    } });
    return existing ?? await tx.asset.findUniqueOrThrow({ where: { id: input.id } });
  }, { isolationLevel: localPatchImageIsolation(c, input.parallel === true), timeout: 30_000 });
}

/**
 * Shipped art only, and provably the picture the player is going to see.
 *
 * A local patch is a rectangle OF the board, drawn back over the board. If the
 * bytes it was cut from are not the bytes the scene ships, the patch is a piece
 * of a different picture and the join shows - and nothing downstream would
 * notice, because every check in this engine compares the render to the crop it
 * was given rather than to the board the player loads. The scene already
 * publishes the digest of its own art; this is what it is for.
 */
export async function readShippedBoardArt(art: string, expectedSha256: string, root = process.cwd()): Promise<Buffer> {
  demand(art.startsWith("public/") && !art.includes(".."), `${art} is not shipped art; this board cannot be painted from a deployed build`);
  const pinned = await readPinnedLocalPatchArt(art, expectedSha256, root);
  if (pinned) return pinned;
  const bytes = await readCollectionArt(art, expectedSha256, root) ?? await readFile(path.resolve(root, art));
  demand(sha256Bytes(bytes) === expectedSha256, `${art} is not the art this scene ships; a patch cut from it would be a piece of a different picture`);
  return sharp(bytes, { limitInputPixels: 8_294_400 }).png().toBuffer();
}

const stopped = (base: Omit<LocalPatchHideOutcome, "state" | "reason">, reason: string): LocalPatchHideOutcome =>
  ({ ...base, state: "stopped", reason });

export async function runLocalPatchHide(c: Container, deps: LocalPatchHideDeps, input: {
  readonly gameId: string;
  readonly board: LocalPatchBoard;
  readonly hide: LocalPatchHide;
  /** When this worker's request ends. Each paid phase is refused rather than started late. */
  readonly deadlineAt?: number;
  /** Only the world scheduler can open this after its normal pass is complete. */
  readonly finalRepair?: boolean;
  /** One final original-geometry painting after two paintings and a conclusive LOW boundary failure. */
  readonly guidedFrame?: boolean;
  /** Trusted, durably audited recovery plan only; never raw operator/model prose. */
  readonly repairChecks?: readonly LocalPatchRepairCheck[];
  /** An immutable server-verified grant; never an arbitrary attempt limit. */
  readonly extraAttemptAuthorizationId?: string;
  readonly nativeMaskTail?: boolean;
  readonly sourceBodyRepair?: boolean;
  readonly ownerOneHideRepair?: string;
  readonly ownerBudgetAuthorizationSha256?: string;
  readonly sourceHeadRecovery?: boolean;
  readonly journeyHeadRecovery?: boolean;
  readonly wholeSourceContext?: boolean;
  readonly parallel?: ParallelHideInputs;
}): Promise<LocalPatchHideOutcome> {
  const { gameId, board, hide } = input;
  const { identityRevisionPending } = await import("./identity-source-revision-state");
  demand(!await identityRevisionPending(c.db, gameId), "reference revision blocks scene painting");
  demand(c.storage.id === "db", "local-patch imagery requires DB-backed private storage");
  // Free, and before anything else: an authored placement that cannot be held
  // is a fault to find now, not after a render has been paid for.
  // Each immutable release owns its coordinate space (legacy 3:2, collection 4K).
  demand(board.hides.some(h => h.id === hide.id), `${hide.id} is not a hide of ${board.board}`);

  const game = await c.db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true, scenes: true } });
  const child = game.childProfile;
  demand(game.ownerId && !game.deletedAt, "an owned, live game is required");
  demand(child && !child.deletedAt && child.ownerId === game.ownerId && child.identityAssetId && child.ageYears, "a live owned child with an illustrated identity is required");

  // The kill switch, the QA tester list and the daily ceiling, asked once, in
  // the one place that answers them for this game.
  await assertGenerationSpendAllowed(c, game.ownerId, game.id);

  const scene = game.scenes.find(s => s.sceneSlug === board.board);
  demand(scene, `this game has no ${board.board} board`);
  const definition = sceneBySlug(scene.sceneSlug, scene.sceneVersion);
  assertPlaceable(board, definition.art);
  const placementContext = await resolveLocalPatchBoardsForGame(c.db, gameId, scene.sceneVersion);
  assertAuthoredLocalPatchPlacement(board, hide, scene.sceneVersion, placementContext);
  const target = definition.targets.find(t => t.id === hide.targetId);
  demand(target, `${board.board} has no ${hide.targetId} mission for ${hide.id} to hide in`);

  // ── The identity, approved, before a single cent ──
  const identity = await c.db.asset.findUniqueOrThrow({ where: { id: child.identityAssetId! } });
  demand(identity.ownerId === game.ownerId && identity.visibility === "PRIVATE" && identity.type === "IDENTITY_SHEET"
    && identity.status === "READY" && !identity.deletedAt, "the identity sheet is not a live private asset of this owner");
  const parallel = input.parallel;
  if (parallel && (parallel.identityAssetId !== identity.id || !deps.fence || scene.sceneVersion !== 13)) throw new ParallelHideSourceChanged();
  const sheet = parallel ? parallel.identitySheet() : await c.storage.get(identity.storagePath);
  const sheetSha256 = parallel?.identitySha256 ?? (await normalizeBoardWizardIdentity(sheet)).sourceSha256;
  const catalogSha256 = await identityStyleCatalogSha256(scene.sceneSlug, scene.sceneVersion);
  const worldId = boardWizardWorldId(gameId);
  const budget = boardWizardBudgetOf(c, 1, {}, input.ownerBudgetAuthorizationSha256);
  // The same gate, at full strength: hash-bound to this sheet, this photograph,
  // this age and this crop, with the review's own charge validated. Not a
  // boolean a caller passes in.
  const identityApproval = await requireBoardWizardIdentityApproval(c, budget, {
    gameId, identityAssetId: identity.id, sheetSha256, catalogSha256,
    photoAssetId: child.originalPhotoAssetId, ageYears: child.ageYears!,
    crop: child.photoCropJson ? JSON.parse(child.photoCropJson) : null,
    contentVersion: scene.sceneVersion,
  });
  const boardDrawn = identityApproval.provenance.style.version === "board-matched-identity/v2";
  const legacyPromptVersion = isLocalPatchAgeVersion(scene.sceneVersion) ? LOCAL_PATCH_AGE_PROMPT_VERSION
    : isLocalPatchStrictVersion(scene.sceneVersion) ? LOCAL_PATCH_CANONICAL_PROMPT_VERSION
    : isLocalPatchAdvisoryVersion(scene.sceneVersion) ? LOCAL_PATCH_FIVE_PROMPT_VERSION
    : boardDrawn ? LOCAL_PATCH_BOARD_DRAWN_PROMPT_VERSION : LOCAL_PATCH_PROMPT_VERSION;

  // ── The rows that make this restartable ──
  const instance = await c.db.targetInstance.findUnique({ where: { gameSceneId_targetId: { gameSceneId: scene.id, targetId: target.id } } })
    ?? await c.db.targetInstance.create({ data: {
      id: newId("tgt"), gameSceneId: scene.id, targetId: target.id, targetType: target.targetType,
      spriteKind: "image", slotAId: target.slots[0].id, slotBId: target.slots[1].id,
    } });
  const existingRow = await c.db.targetVariantAsset.findUnique({ where: { targetInstanceId_variant: { targetInstanceId: instance.id, variant: LOCAL_PATCH_VARIANT } } });
  // A fresh row takes the release chosen for new questions; a stored one keeps its own.
  const promptVersion = pinnedLocalPatchPromptVersion(existingRow, legacyPromptVersion, scene.sceneVersion, env().LOCAL_PATCH_PROMPT_RELEASE);
  let row = existingRow ?? await c.db.targetVariantAsset.create({ data: {
      id: newId("tva"), targetInstanceId: instance.id, variant: LOCAL_PATCH_VARIANT, slotId: target.slots[0].id,
      provider: LOCAL_PATCH_PROVIDER, promptVersion,
      ...(isLocalPatchStrictVersion(scene.sceneVersion) ? { judgeJson: JSON.stringify({ adaptiveRecovery: initialAdaptiveRecovery() }) } : {}),
    } });
  const previousPaint = parallel ? JSON.parse(row.judgeJson ?? "{}")?.parallelPaint : null;
  const resuming = parallel && row.status === "PENDING" && previousPaint?.attempt === row.attempts;
  const previousSend = resuming ? paintSendNumber(`${hide.id}:${hide.pose}:render:${row.attempts}`, previousPaint.requestKey) : null;
  if (resuming) demand(previousSend && previousPaint.variantId === row.id && previousPaint.hideId === hide.id,
    "pending parallel attempt binding changed");
  const previousPurchase = resuming ? await budget.readRequest(worldId, previousPaint.requestKey) : null;
  const wasCancelled = previousPurchase?.state === "settled" && !previousPurchase.conflicts.length
    && previousPurchase.evidence.costBasis === "verified-not-dispatched" && previousPurchase.evidence.amountMicroUsd === 0;
  if (parallel && resuming && previousPaint.identitySha256 !== sheetSha256 && !wasCancelled) {
    const stale = row;
    row = await c.db.$transaction(async tx => {
      await parallel.fence(tx);
      const snapshot = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(worldId);
      const purchase = snapshot?.snapshot.requests.find(request => request.requestKey === previousPaint.requestKey);
      if (purchase && purchase.state !== "settled" && purchase.state !== "linked")
        throw new WorldBudgetError("world_held", "The prior identity's in-flight paint needs charge reconciliation");
      const closed = await tx.targetVariantAsset.updateMany({ where: { id: stale.id, status: "PENDING", attempts: stale.attempts, judgeJson: stale.judgeJson }, data: {
        status: "FAILED", attempts: purchase ? stale.attempts : stale.attempts - 1,
        lastError: "Parallel paint belonged to the prior identity revision",
      } });
      demand(closed.count === 1, "stale parallel attempt moved");
      await tx.auditLog.create({ data: { id: newId("aud"), action: "local-patch:parallel-paint-stale/v1", actorType: "SYSTEM",
        entityType: "Game", entityId: gameId, metaJson: JSON.stringify({ ...previousPaint, newIdentitySha256: sheetSha256 }) } });
      return tx.targetVariantAsset.findUniqueOrThrow({ where: { id: stale.id } });
    });
  }
  const fallback = isKingdomAlternate(placementContext, hide.id) ? kingdomFallbackRecoveryFrom(placementContext) : null;
  const enrollment = placementContext.spare?.release.profile.hideId === hide.id ? placementContext.spare : undefined;
  const spare = selectedSpare(placementContext,hide.id)?.choice;
  if (fallback) demand(kingdomFallbackPainting(fallback, row) && deps.fence && !input.extraAttemptAuthorizationId
    && !input.guidedFrame && !input.nativeMaskTail && !input.sourceHeadRecovery && !input.journeyHeadRecovery
    && !input.sourceBodyRepair && !input.wholeSourceContext
    && deps.renderPolicySha256 === localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY),
  'The bound Kingdom replacement requires its one exact appearance and Sunburst purchase');

  let guidedFrame: GuidedFrameMarker | null = null;
  if (input.guidedFrame) {
    const grant = await singleLowReviewAuthorization(c.db, gameId);
    demand(input.finalRepair && !input.extraAttemptAuthorizationId && grant && scene.sceneVersion === grant.sceneVersion && guidedFrameCandidate(row)
      && await hasSingleLowCapacity(c, gameId), "exact LOW grant and original-geometry recovery required");
    guidedFrame = guidedFrameMarker(row) ?? newGuidedFrameMarker(row, grant.authorizationSha256, grant.sceneVersion);
    demand(guidedFrame.authorizationSha256 === grant.authorizationSha256 && guidedFrameVersionMatches(guidedFrame, scene.sceneVersion), "guided recovery authority changed");
    const priorPicture = await c.db.asset.findUniqueOrThrow({ where: { id: guidedFrame.sourceAssetId } });
    demand(row.assetId === priorPicture.id && priorPicture.ownerId === game.ownerId && priorPicture.status === "READY" && !priorPicture.deletedAt
      && sha256Bytes(await c.storage.get(priorPicture.storagePath)) === guidedFrame.sourceImageSha256, "guided failure pixels changed");
    const key = `${hide.id}:${hide.pose}:render:3`, paid = await budget.readRequest(worldId, key);
    demand(!paid || row.status === "PENDING" && !!guidedFrameMarker(row), "a third painting already started outside this guided checkpoint");
    if (!paid) {
      const room = await budget.audit(worldId);
      if (room.held || room.remainingMicroUsd < GUIDED_FRAME_MIN_CAPACITY_MICRO_USD)
        throw new WorldBudgetError("cap_exceeded", "Guided painting requires capacity for its image and one bounded LOW assessment");
    }
  }
  let nativeMaskTail: NativeMaskTailMarker | null = null;
  if (input.nativeMaskTail) {
    demand(input.finalRepair && !input.guidedFrame && !input.extraAttemptAuthorizationId && scene.sceneVersion === 13 && nativeMaskTailCandidate(row), "Finite native-mask alternative requires its exhausted original-geometry row");
    nativeMaskTail = await requireDetectivesNativeMaskTail(c, gameId, row.id);
    guidedFrame = guidedFrameMarker(row);
    demand(guidedFrame && guidedFrame.authorizationSha256 === nativeMaskTail.previousAuthorizationSha256, "Original guide authority changed");
    const paid = await budget.readRequest(worldId, hide.id + ":" + hide.pose + ":render:4");
    demand(!paid || row.status === "PENDING", "Native-mask fourth painting already started outside this checkpoint");
    if (!paid) { const room = await budget.audit(worldId); if (room.held || room.remainingMicroUsd < GUIDED_FRAME_MIN_CAPACITY_MICRO_USD)
      throw new WorldBudgetError("cap_exceeded", "Native-mask painting requires capacity for its image and one bounded LOW assessment"); }
  }
  const wholeContext=input.wholeSourceContext?await requireWholeSourceContextPurchase(c,gameId,row.id):null;
  const headRecovery=input.sourceHeadRecovery?await requireSourceHeadPurchase(c,gameId,row.id):null;
  const journeyRecovery=input.journeyHeadRecovery?await requireJourneyHeadPurchase(c,gameId,row.id):null;
  const sunburstHead=journeyRecovery?.sunburst??null;
  if(sunburstHead)demand(deps.sunburstHeadRender&&sunburstHead.imagePolicySha256===localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY),
    'JOURNEY_HEAD: the finite Sunburst head requires its explicit per-call painter');
  const paint: Pick<LocalPatchRenderDeps, "renderPolicySha256" | "render" | "prepareBoundedRender"> = sunburstHead
    ? { renderPolicySha256: sunburstHead.imagePolicySha256, render: deps.sunburstHeadRender!, prepareBoundedRender: deps.prepareBoundedRender } : deps;
  if(journeyRecovery)demand(input.finalRepair&&!headRecovery&&!input.guidedFrame&&!input.nativeMaskTail&&!input.sourceBodyRepair&&!input.wholeSourceContext
    &&!input.extraAttemptAuthorizationId&&scene.sceneVersion===13&&journeyRecovery.pin.hideId===hide.id,'Only the exact finite journey head may use this second key');
  if(headRecovery){
    demand(input.finalRepair&&!input.guidedFrame&&!input.nativeMaskTail&&!input.sourceBodyRepair&&!input.wholeSourceContext
      &&!input.extraAttemptAuthorizationId&&scene.sceneVersion===12&&headRecovery.pin.hideId===hide.id,'Only the exact finite source-head strategy may use this fourth key');
    const paid=await budget.readRequest(worldId,headRecovery.pin.requestKey);
    demand(!paid||row.status==='PENDING','Source-head fourth painting already started outside its checkpoint');
    if(!paid){const room=await budget.audit(worldId);if(room.held||room.remainingMicroUsd<400000)
      throw new WorldBudgetError('cap_exceeded','Source-head painting and full ordinary MEDIUM reservation must fit existing completion capacity');}
  }
  if(wholeContext)demand(input.finalRepair&&!input.guidedFrame&&!input.nativeMaskTail&&!input.sourceBodyRepair&&!input.extraAttemptAuthorizationId
    &&scene.sceneVersion===12&&wholeContext.pin.selected.hideId===hide.id,"Only the exact finite source-context strategy may use this fourth key");
  const bodyRepair=input.sourceBodyRepair?await requireSourceBodyPurchase(c,gameId,row.id):null;
  if(bodyRepair){demand(input.finalRepair&&!input.guidedFrame&&!input.nativeMaskTail&&!input.extraAttemptAuthorizationId&&scene.sceneVersion===13,'Only the finite corrected source-body purchase may use new geometry');const paid=await budget.readRequest(worldId,bodyRepair.selected.requestKey);demand(!paid||row.status==='PENDING','Corrected source-body purchase already started');if(!paid){const room=await budget.audit(worldId);if(room.remainingMicroUsd<GUIDED_FRAME_MIN_CAPACITY_MICRO_USD)throw new WorldBudgetError('cap_exceeded','Corrected source-body image and one LOW must fit existing capacity');}}
  if (input.finalRepair) demand(localPatchFinalRepairAllowed(env().APP_ENV, isLocalPatchStrictVersion(scene.sceneVersion))
    && game.styleVersion === "local-patch-world-v1",
    "the final repair pass requires a strict local-patch world or the legacy QA engine");
  const extra = input.extraAttemptAuthorizationId ? await requireLocalPatchExtraAttempt(c, {
    gameId, hideId: hide.id, rowId: row.id, authorizationId: input.extraAttemptAuthorizationId,
  }) : null;
  const ownerRepair = input.ownerOneHideRepair ? await readOwnerHidePlan(c.db, gameId, "repair", row.id) : null;
  const ownerBudget = ownerRepair && "budgetAuthorization" in ownerRepair ? ownerRepair.budgetAuthorization : undefined;
  const birthPolicy = sourceBodyBirthForHide(placementContext, hide.id);
  const ownerResume = !!ownerRepair && ownerRepairCheckpoint(ownerRepair, row);
  demand(ownerBudget?.authorizationSha256 === input.ownerBudgetAuthorizationSha256, "the painting must carry its exact owner submission budget");
  if (input.ownerOneHideRepair) demand(ownerRepair?.choice.mode === "repair" && scene.sceneVersion === 13
    && oneHideDigest(ownerRepair) === input.ownerOneHideRepair && ownerRepair.variantId === row.id && ownerRepair.hideId === hide.id
    && ownerRepair.sceneId === scene.id && ownerRepair.targetId === row.targetInstanceId && deps.fence
    && (ownerResume || ownerRepair.attemptsBefore === row.attempts && ownerRepairableHide(row, !!localPatchEvidenceRecovery(row)?.exhausted)
      && ownerRepair.initialRowSha256 === oneHideDigest({ ...row, targetInstance: { gameSceneId: scene.id, targetId: hide.targetId } }))
    && ownerRepairAttemptAllowed(ownerRepair.attemptsBefore + 1, !!birthPolicy)
    && ownerRepair.choice.imageRequestKey === `${hide.id}:${hide.pose}:render:${ownerRepair.attemptsBefore + 1}`
    && !fallback && !bodyRepair && !headRecovery && !journeyRecovery && !wholeContext && !guidedFrame && !input.nativeMaskTail && !extra,
  "only the owner-authorized next painting is allowed");
  const attemptLimit = ownerRepair ? 4 : fallback?.authorizedAttempt ?? (journeyRecovery ? journeyRecovery.pin.authorizedAttempt : headRecovery || wholeContext || nativeMaskTail ? 4 : extra?.authorizedAttempt ?? (input.finalRepair ? LOCAL_PATCH_MAX_ATTEMPTS : LOCAL_PATCH_NORMAL_ATTEMPTS));
  const { attempt, exhausted } = bodyRepair ? {attempt:bodyRepair.selected.authorizedAttempt,exhausted:false} : nextLocalPatchAttempt(row, attemptLimit);
  const bodyBirth=birthPolicy&&!journeyRecovery&&!exhausted?sourceBodyBirthMarkerFor(birthPolicy,row.id,hide.id,attempt):null;
  if(bodyBirth)demand(!bodyRepair&&!guidedFrame&&!nativeMaskTail&&!extra&&scene.sceneVersion===13,'From-birth footprints keep normal finite image attempts');
  const original=journeyRecovery?JSON.parse(journeyRecovery.pin.previousJudgeJson):bodyRepair||headRecovery?JSON.parse(row.judgeJson??'{}'):{};
  let guidedHistory: Record<string, unknown>=journeyRecovery?{journeyHeadRecovery:journeyRecovery.marker,...(original.selfRepair?{selfRepair:original.selfRepair}:{}),...(original.guidedFrameRecovery?{guidedFrameRecovery:original.guidedFrameRecovery}:{})}:headRecovery?{sourceHeadRecovery:headRecovery.marker,...(headRecovery.join?{sourceHeadJoin:headRecovery.join}:{}),...(original.selfRepair?{selfRepair:original.selfRepair}:{}),...(original.guidedFrameRecovery?{guidedFrameRecovery:original.guidedFrameRecovery}:{})}:wholeContext?{wholeSourceContext:wholeContext.marker}:bodyBirth?{sourceBodyBirth:bodyBirth}:bodyRepair?{sourceBodyRepair:bodyRepair.marker,...(original.selfRepair?{selfRepair:original.selfRepair}:{}),...(original.guidedFrameRecovery?{guidedFrameRecovery:original.guidedFrameRecovery}:{}),...(original.nativeMaskTail?{nativeMaskTail:original.nativeMaskTail}:{})}:guidedFrame?{guidedFrameRecovery:guidedFrame,selfRepair:JSON.parse(row.judgeJson!).selfRepair,...(nativeMaskTail?{nativeMaskTail}:{})}:{};
  if (fallback) guidedHistory.kingdomFallback = fallback.previousJudgeSha256;
  if (spare) guidedHistory.spareChoiceSha256 = spare.choiceSha256;
  if (ownerRepair) guidedHistory.ownerOneHideRepair = oneHideDigest(ownerRepair);
  // judgeJson is intentionally kept while PENDING: clearing lastError must not
  // change the prompt/fingerprint when attempt 2/3 resumes after an interruption.
  // v8 corrects its own located defect on the very next attempt. The old paid
  // recipes still add repair instructions only on their final repair pass.
  const repairChecks = fallback || spare ? undefined : input.repairChecks ?? (isLocalPatchStrictVersion(scene.sceneVersion)
    ? attempt > 1 ? localPatchRepairChecks(row.judgeJson, scene.sceneVersion, { hideId: hide.id }) : undefined
    : input.finalRepair ? localPatchRepairChecks(row.judgeJson) : undefined);
  const base = {
    boardId: board.board, hideId: hide.id, targetId: hide.targetId, attempt, attempts: row.attempts,
    assetId: row.assetId, geometry: null, geometryBasis: null,
    renderCents: 0, judgeCents: 0, costUnknown: false, replayed: false,
  } satisfies Omit<LocalPatchHideOutcome, "state" | "reason">;

  if (row.status === "GENERATED" || row.status === "APPROVED") {
    return { ...base, attempt: row.attempts, state: "already-generated", reason: null };
  }
  if (spare && !exhausted) {
    const previous = JSON.parse(row.judgeJson ?? "{}");
    demand(deps.fence && input.finalRepair && attempt === 3 && spare.second.rowId === row.id
      && spare.requestKey === [hide.id,hide.pose,"render",attempt].join(":") && spare.second.identitySha256 === sheetSha256
      && !extra && !ownerRepair && !guidedFrame && !nativeMaskTail && !headRecovery && !journeyRecovery && !bodyRepair && !wholeContext
      && (row.attempts === 2 && row.status === "FAILED" && spare.second.receiptSha256 === sourcePlacementSha256(row.judgeJson)
        || row.attempts === 3 && row.status === "PENDING" && previous.spareChoiceSha256 === spare.choiceSha256),
    "Spare requires the original refusal pair or the exact pending third paint");
  }
  if(!spare&&!ownerRepair&&attempt===3&&!exhausted&&(await windowStoppedRows(c.db,gameId,[row])).has(row.id))
    return {...base,state:'gave-up',reason:'repeat-window-stop/v1: two distinct settled judgments locate the same window defect; unchanged third painting is not bought'};
  if (exhausted) {
    return { ...base, attempt: row.attempts, state: "gave-up", reason: row.lastError ?? `gave up after ${row.attempts} attempts` };
  }
  if (!parallel && paint.renderPolicySha256 === localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY)
    && !await budget.readRequest(worldId, `${hide.id}:${hide.pose}:render:${attempt}`)) {
    const room = await budget.audit(worldId);
    if (room.held || room.remainingMicroUsd < await sunburstRequiredPaintCapacity(c, gameId, row.id))
      throw new WorldBudgetError("cap_exceeded", "Sunburst painting requires its full image and ordinary assessment capacity");
  }
  if (bodyBirth && !await budget.readRequest(worldId, `${hide.id}:${hide.pose}:render:${attempt}`)) {
    const room = await budget.audit(worldId);
    if (room.held || room.remainingMicroUsd < GUIDED_FRAME_MIN_CAPACITY_MICRO_USD)
      throw new WorldBudgetError("cap_exceeded", "Source-body painting requires capacity for its image and one bounded assessment");
  }

  // A stored recipe is a constraint, not a label to overwrite on success.
  // Historical recipes require their original scene/reference contract; do
  // not guess one when data disagrees, even if no receipt has yet been bought.
  if (scene.sceneVersion === 13 && promptVersion !== LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION)
    return { ...base, state: "stopped", reason: "Detective prompt provenance requires the pinned v19 recipe" };
  if (!(hasLocalPatchCapability(scene.sceneVersion, "integratedQuality") && (promptVersion === LOCAL_PATCH_INTEGRATED_PROMPT_VERSION || promptVersion === LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION
    || promptVersion === LOCAL_PATCH_AGE_BODY_PROMPT_VERSION || promptVersion === LOCAL_PATCH_AGE_BODY_PROP_PROMPT_VERSION || promptVersion === LOCAL_PATCH_FOREGROUND_PROMPT_VERSION
    || promptVersion === LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION)) && !(scene.sceneVersion === 11 && promptVersion === LOCAL_PATCH_IDENTITY_LOCK_PROMPT_VERSION) && promptVersion !== LOCAL_PATCH_BOARD_PAINT_PROMPT_VERSION && promptVersion !== legacyPromptVersion) {
    return { ...base, state: "stopped", reason: `Prompt provenance conflict: stored ${promptVersion}, scene requires ${legacyPromptVersion}; operator review required` };
  }

  // Preserve the old paid recipes. V9 takes environment from the scene itself;
  // a stranger's enlarged face must not compete with the approved portrait.
  const boardPeoplePng = !isLocalPatchAgeVersion(scene.sceneVersion) && (boardDrawn || isLocalPatchStrictVersion(scene.sceneVersion))
    ? (await buildBoardPeopleStyle(board.board)).png : undefined;

  demand(deps.judge || deps.apiKey?.trim(), "a credential is required to judge what was painted; an unjudged render is never accepted");
  // The placements and the scene are two authored files, and a patch is only a
  // piece of the world while they name the same picture.
  demand(`public${definition.art.base}` === board.art,
    `${board.board} places hides against ${board.art} while the scene ships ${definition.art.base}`);
  const artwork = await (parallel?.readArt ?? deps.readBoardArt ?? readShippedBoardArt)(board.art, definition.art.sha256 ?? "");
  const metadata = await sharp(artwork, { limitInputPixels: 8_294_400 }).metadata();
  const art = { width: metadata.width ?? 0, height: metadata.height ?? 0 };
  demand(art.width === definition.art.width && art.height === definition.art.height,
    `${board.board} art does not match the size the scene declares; the geometry would be written in the wrong space`);

  // The normal painter receives a verified decoded PNG. The native context
  // authenticates the original encoded public WebP against its source manifest.
  // Read that through the existing bounded collection loader, never compare a
  // re-encoded PNG digest with the published WebP digest or weaken either check.
  const contextSourceFile=wholeContext?await readCollectionArt(board.art,definition.art.sha256??""):null;
  if(wholeContext)demand(contextSourceFile&&sha256Bytes(contextSourceFile)===wholeContext.pin.selected.plan.source.sha256,
    "Original encoded source is unavailable for the native context");
  // Pin a visual recipe before its first dispatch. A live pre-upgrade claim
  // or any already reserved key keeps its original request byte for byte.
  // This grants neither another attempt nor any additional budget.
  let placementGuide: PlacementGuide | null = null;
  const priorGuide = placementGuideOf(row.judgeJson);
  if ((scene.sceneVersion === 12 || scene.sceneVersion === 13) && !journeyRecovery && !headRecovery && !wholeContext && !bodyRepair && !bodyBirth && !nativeMaskTail && !extra
    && (attempt <= LOCAL_PATCH_NORMAL_ATTEMPTS || !!guidedFrame || !!fallback || !!spare)) {
    const authority = await singleLowReviewAuthorization(c.db, gameId);
    if (authority?.kind === "from-birth") {
      const returned = expectedGuidedLocalPatchReturn(board, hide, scene.sceneVersion, placementContext);
      // New pins take v2; a pin already written for this attempt keeps its own version.
      const version = priorGuide?.attempt === attempt ? priorGuide.version : PLACEMENT_GUIDE_V2_VERSION;
      const expected = placementGuideSchema.parse({ version, hideId: hide.id, attempt, sceneVersion: scene.sceneVersion,
        sourceSha256: returned.source.sha256, reviewAuthorizationSha256: authority.authorizationSha256,
        geometrySha256: sha256Bytes(Buffer.from(JSON.stringify({ crop: cropOf(hide), child: maskForHide(hide), returned: returned.local }))) });
      if (priorGuide?.attempt === attempt) {
        demand(JSON.stringify(priorGuide) === JSON.stringify(expected), "Persisted placement guide differs from its original source or authority");
        placementGuide = priorGuide;
      } else if (!(row.status === "PENDING" && row.attempts > 0 && Date.now() - row.updatedAt.getTime() < PENDING_IMAGE_LEASE_MS)
        && !await budget.readRequest(worldId, `${hide.id}:${hide.pose}:render:${attempt}`)) placementGuide = expected;
    }
  }
  if (priorGuide?.attempt === attempt) demand(placementGuide, "Persisted placement guide cannot be removed from a started painting");
  if (placementGuide) guidedHistory = { ...guidedHistory, placementGuide };
  if (spare) demand(placementGuide, "Spare requires a fresh guide bound to the alternate mask");
  // Keep the attempt and guide pinned. Only advance the physical ticket
  // after a proven non-send, rechecked inside the admission lock.
  const send = previousSend && previousPaint.attempt === attempt ? previousSend + Number(wasCancelled) : 1;
  const requestKey = paintSendKey(`${hide.id}:${hide.pose}:render:${attempt}`, send);
  const binding = parallel ? { wave: previousPaint?.attempt === attempt && previousPaint.identitySha256 === sheetSha256
    && previousPaint.hideId === hide.id && previousPaint.variantId === row.id && previousPaint.requestKey === requestKey
    && Number.isSafeInteger(previousPaint.wave) ? previousPaint.wave as number : parallel.wave, hideId: hide.id, variantId: row.id,
    identitySha256: sheetSha256, requestKey, attempt } : null;
  if (binding) {
    guidedHistory.parallelPaint = binding;
    const prior = JSON.parse(row.judgeJson ?? "{}");
    const history = Array.isArray(prior.reviewHistory) ? prior.reviewHistory : [];
    if (previousPaint?.attempt !== attempt && prior.boardReview) guidedHistory.reviewHistory = [...history, {
      boardReview: prior.boardReview, verdict: prior.verdict, qualityDisposition: prior.qualityDisposition,
      wireFault: prior.wireFault, evidenceAttempts: prior.evidenceAttempts, supersededBy: requestKey,
      assetId: row.assetId, paint: previousPaint,
    }];
    else if (history.length) guidedHistory.reviewHistory = history;
  }
  const adaptiveRecovery = ownerRepair || fallback || journeyRecovery || headRecovery || wholeContext || guidedFrame || placementGuide || bodyRepair || bodyBirth ? null : prepareAdaptiveRecovery(row.judgeJson, row, attempt, {
    gameId, rowId: row.id, contentVersion: scene.sceneVersion, promptVersion, hide,
    boardSha256: sha256Bytes(artwork), identitySha256: sha256Bytes(sheet), ageYears: child.ageYears,
    renderPolicySha256: deps.renderPolicySha256,
  });
  if (adaptiveRecovery?.plan?.strategies.includes("evidence-hold")) {
    // Persist the diagnosis without spending or consuming a new attempt.
    await c.db.$transaction(async tx => {
      await fenceLocalPatchImages(tx, gameId); await deps.fence?.(tx);
      await tx.targetVariantAsset.update({ where: { id: row.id }, data: {
        judgeJson: JSON.stringify({ ...JSON.parse(row.judgeJson ?? "{}"), adaptiveRecovery }),
      } });
    });
    return { ...base, state: "held", reason: "ADAPTIVE_RECOVERY: two attempts need evidence reconciliation before a third image" };
  }

  // Started, and written down as started, BEFORE the dispatch. A process killed
  // between here and an answer resumes this same number rather than being handed
  // a fresh allowance - and resuming the number is what lets the retained render
  // answer instead of a second one being bought.
  await c.db.$transaction(async tx => {
    await fenceLocalPatchImages(tx, gameId);
    await deps.fence?.(tx);
    if(bodyRepair)await fenceSourceBodyPurchase(tx,gameId,row.id,bodyRepair.marker);
    if(headRecovery)await fenceSourceHeadPurchase(tx,gameId,row.id,headRecovery.marker);
    if(journeyRecovery)await fenceJourneyHeadPurchase(tx,gameId,row.id,journeyRecovery.marker);
    if(bodyBirth)await fenceSourceBodyBirthPurchase(tx,gameId,row.id,bodyBirth);
    if(wholeContext)await fenceWholeSourceContextPurchase(tx,gameId,row.id,wholeContext.marker);
    if (extra) await fenceLocalPatchExtraAttempt(tx, {
      gameId, hideId: hide.id, rowId: row.id, authorizationId: input.extraAttemptAuthorizationId!,
    });
    const claimed = await tx.targetVariantAsset.updateMany({ where: { id: row.id, status: row.status, attempts: row.attempts, judgeJson: row.judgeJson }, data: {
      attempts: attempt, status: "PENDING", lastError: null,
      provider: LOCAL_PATCH_PROVIDER, promptVersion, slotId: target.slots[0].id,
      ...((binding || ownerRepair || adaptiveRecovery || journeyRecovery || headRecovery || wholeContext || guidedFrame || placementGuide || bodyRepair || bodyBirth) ? { judgeJson: JSON.stringify({ ...JSON.parse(row.judgeJson ?? "{}"), ...guidedHistory, ...(adaptiveRecovery ? { adaptiveRecovery } : {}) }) } : {}),
    } });
    demand(claimed.count === 1, "Painting row changed before its recipe could be pinned");
    if (enrollment && attempt === 2) await rememberFirstRefusal(tx,gameId,enrollment.release,row,hide);
    if (enrollment && attempt === 3) demand((await readSpareChoice(tx,gameId,enrollment.release))?.choiceSha256
      === spare?.choiceSha256, "Placement changed since this slice resolved its boards");
    if (!ownerResume) await recordWindowAttemptSource(tx,gameId,row,attempt);
  });
  const started = { ...base, attempts: attempt };

  const identityReferences = parallel?.identityReferences() ?? await prepareLocalPatchIdentityReferences(sheet, scene.sceneVersion);
  // An enrolled world's subject plan for this appearance; absent for every other world.
  const subjectDirection = nativeDetailSubjectDirection(await subjectDirectionFor(c, gameId, hide.id, scene.sceneVersion, fallback || spare ? null : row.judgeJson,
    { basePolicySha256: paint.renderPolicySha256, attemptNumber: attempt, placement: placementContext }));
  const nativeDetailRepair=!journeyRecovery&&repairChecks?.includes('styleMatch') ? nativeDetailRepairOf(row.judgeJson,hide.id,scene.sceneVersion) : undefined;
  const purchaseBinding = parallel ? {
    gameId, variantId: row.id, hideId: hide.id, targetId: hide.targetId, pose: hide.pose,
    requestKey, attempt, identitySha256: sheetSha256, beforeReserve: parallel.fence,
  } : null;
  const guarded = purchaseBinding && parallelHidePurchaseLedger(c, budget, purchaseBinding);
  const paintLedger = guarded || budget;
  const attemptResult = await renderLocalPatchHide({
    ledger: paintLedger, store: new LocalPatchRetainedPurchaseStore(c, gameId, paintLedger, input.deadlineAt,
      guarded ? guarded.settleDeleted.bind(guarded) : undefined),
    renderPolicySha256: paint.renderPolicySha256, render: paint.render, ...(deps.judge ? { judge: deps.judge } : {}),
    ...(paint.prepareBoundedRender ? { prepareBoundedRender: paint.prepareBoundedRender } : {}),
    ...(parallel && purchaseBinding ? { requireSubmissionBinding: true, parallelSend: send,
      authorizeDispatch: (submission, dispatchBy) => claimParallelPaintDispatch(c, purchaseBinding, submission, parallel.fence, dispatchBy),
      afterRetain: value => retainParallelPaintSignal(c, purchaseBinding, value),
      verifySubmission: async submission => {
        const dispatch = await readParallelPaintDispatch(c.db, gameId, requestKey);
        return !!dispatch && dispatch.reason === null && sameLocalPatchSubmission(dispatch.submission, submission);
      },
    } : {}),
  }, {
    worldId, board, hide, composedPng: artwork, contentVersion: scene.sceneVersion, placementContext,
    requireRenderChargeBound: !!ownerRepair || !!parallel,
    ...(hide.returnRect ? { authoredSource: { sha256: definition.art.sha256 ?? "", width: definition.art.width, height: definition.art.height } } : {}),
    expectedPromptVersion: promptVersion,
    ...(paintRecipeForPinnedPrompt(promptVersion) ? { paintRecipe: paintRecipeForPinnedPrompt(promptVersion) } : {}),
    ...identityReferences,
    ...(boardPeoplePng ? { boardPeoplePng } : {}),
    ageYears: child.ageYears, attempt, apiKey: deps.apiKey ?? "",
    ...(repairChecks === undefined ? {} : { repairChecks }),
    ...(nativeDetailRepair ? { nativeDetailRepair } : {}),
    ...(extra ? { recoveryDirective: extra.directive } : {}),
    ...(guidedFrame ? { guidedFrameRecovery: guidedFrame } : {}),
    ...(placementGuide ? { placementGuide } : {}),
    ...(nativeMaskTail ? { nativeMaskTail } : {}),
    ...(bodyRepair?{sourceBodyRepair:bodyRepair.marker}:{}),
    ...(bodyBirth?{sourceBodyBirth:bodyBirth}:{}),
    ...(headRecovery?{sourceHeadRecovery:{marker:headRecovery.marker,authority:headRecovery.authority,...(headRecovery.join?{join:headRecovery.join}:{})}}:{}),
    ...(journeyRecovery?{journeyHeadRecovery:{marker:journeyRecovery.marker,authority:journeyRecovery.authority}}:{}),
    ...(wholeContext?{wholeSourceContext:{marker:wholeContext.marker,plan:wholeContext.pin.selected.plan,sourceFile:contextSourceFile!}}:{}),
    ...(attempt === 3 && adaptiveRecovery?.plan ? { adaptiveRecovery: adaptiveRecovery.plan } : {}),
    ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt }),
    ...(subjectDirection ? { subjectDirection } : {}),
  });

  const money = {
    // The concluded v1 refusal already recorded the fourth painting's cost.
    // A free join replay preserves that row total and the real ledger bill.
    renderCents: headRecovery?.join?0:attemptResult.renderCents, judgeCents: attemptResult.judgeCents,
    costUnknown: attemptResult.costUnknown, replayed: attemptResult.replayed,
    ...(attemptResult.failureReceipt ? { failureReceipt: attemptResult.failureReceipt } : {}),
  };
  const recordStatistic = (assetId: string | null) => recordHideDecision(c, () => {
    const pending = attemptResult.accepted && isLocalPatchAdvisoryVersion(scene.sceneVersion);
    const seam = attemptResult.renderFault?.startsWith("quality-seam:");
    const technical = !!attemptResult.wireFault || !!attemptResult.renderFault && !seam;
    const judgeKey = `${hide.id}:${hide.pose}:judge:${attempt}`;
    return { ...decisionSpot(placementContext, hide), attempt, imageId: assetId, requestKey,
      phase: "paint", kind: technical ? "technical-fault" : headRecovery?.join ? "composite-repair" : "new-paint",
      decision: pending ? "pending-review" : attemptResult.accepted ? "acceptable" : technical ? "unresolved" : "rejected",
      reasons: attemptResult.accepted ? [] : [seam ? "seam" : attemptResult.wireFault ? "wire" : technical ? "render" : "visual"],
      charges: money.costUnknown ? null : [
        ...(!headRecovery?.join ? [{ requestKey, costMicroUsd: Math.round(money.renderCents * 10_000) }] : []),
        ...(money.judgeCents ? [{ requestKey: judgeKey, costMicroUsd: Math.round(money.judgeCents * 10_000) }] : [])] };
  });
  const recordResult = async (tx: Prisma.TransactionClient, assetId: string | null) => {
    if (!binding) return;
    const current = await tx.targetVariantAsset.findUniqueOrThrow({ where: { id: row.id },
      select: { targetInstanceId: true, status: true, attempts: true, judgeJson: true } });
    demand(current.targetInstanceId === instance.id && current.status === "PENDING" && current.attempts === attempt
      && JSON.stringify(JSON.parse(current.judgeJson ?? "null")?.parallelPaint) === JSON.stringify(binding),
    "parallel painting result no longer owns this attempt");
    await tx.auditLog.create({ data: { id: newId("aud"), action: "local-patch:parallel-paint-result/v1", actorType: "SYSTEM",
      entityType: "Game", entityId: gameId, metaJson: JSON.stringify({ ...binding, assetId, judgedSha256: attemptResult.judgedSha256 }) } });
  };

  if (attemptResult.refusedBecause === "stopped") {
    // Deliberately NOT concluded either way: nothing was learned about the
    // picture, and the next pass has to resume this attempt rather than buy a
    // new one. A held reservation keeps its attempt number for exactly that
    // reason - once a person has released it, the same attempt runs again.
    const reason = attemptResult.stoppedReason ?? "the purchase could not go ahead";
    if (attemptResult.needsOperator) return { ...started, ...money, state: "held", reason };
    if (attemptResult.waitingForPurchase) return { ...started, ...money, state: "stopped", reason, waitingForPurchase: true };
    return stopped({ ...started, ...money }, reason);
  }

  if (!attemptResult.accepted) {
    const reason = attemptResult.renderFault
      ? `the painter returned nothing usable (${attemptResult.renderFault})`
      : attemptResult.wireFault
        ? `the judge's reply could not be trusted (${attemptResult.wireFault})`
        : attemptResult.verdict?.reason ?? "the judge refused the picture";
    // Kept even though it was refused: it was paid for, and a spot that keeps
    // failing is unreadable without the pictures that failed.
    const crop = cropOf(hide);
    const rejected = attemptResult.shippingPng && attemptResult.judgedSha256
      ? await keepHidePicture(c, { id: pictureId(gameId, hide.id, attemptResult.judgedSha256), gameId, ownerId: game.ownerId,
        buffer: attemptResult.shippingPng, type: "REJECTED_PATCH", visibility: "PRIVATE",
        width: crop.width, height: crop.height, costCents: 0, ...(parallel ? { fence: parallel.fence, parallel: true } : {}) })
      : null;
    const rejectedIds = [...readIds(row.rejectedAssetIdsJson), ...(rejected ? [rejected.id] : [])];
    await c.db.$transaction(async tx => {
      await fenceLocalPatchImages(tx, gameId);
      await deps.fence?.(tx);
      if(bodyRepair)await fenceSourceBodyPurchase(tx,gameId,row.id,bodyRepair.marker);
      if(headRecovery)await fenceSourceHeadPurchase(tx,gameId,row.id,headRecovery.marker);
    if(journeyRecovery)await fenceJourneyHeadPurchase(tx,gameId,row.id,journeyRecovery.marker);
    if(bodyBirth)await fenceSourceBodyBirthPurchase(tx,gameId,row.id,bodyBirth);
    if(wholeContext)await fenceWholeSourceContextPurchase(tx,gameId,row.id,wholeContext.marker);
    if (extra) await fenceLocalPatchExtraAttempt(tx, {
        gameId, hideId: hide.id, rowId: row.id, authorizationId: input.extraAttemptAuthorizationId!,
      });
      await recordResult(tx, rejected?.id ?? null);
      await tx.targetVariantAsset.update({ where: { id: row.id }, data: {
      status: "FAILED", lastError: reason.slice(0, 500),
      costCents: Math.round(row.costCents + money.renderCents + attemptResult.judgeCents),
      rejectedAssetIdsJson: rejectedIds.length ? JSON.stringify(rejectedIds) : null,
      judgeJson: JSON.stringify({ ...guidedHistory, ...(adaptiveRecovery ? { adaptiveRecovery, judgedSha256: attemptResult.judgedSha256 } : {}), verdict: attemptResult.verdict, wireFault: attemptResult.wireFault, seam: attemptResult.seam, promptVersion: attemptResult.promptVersion,
        ...(isLocalPatchStrictVersion(scene.sceneVersion) ? { renderFault: attemptResult.renderFault, compositionPermission: attemptResult.compositionPermission,
          compositionVersion: attemptResult.compositionVersion, hide: hide.id, pose: hide.pose } : {}),
        ...(attemptResult.authoredReturn ? { authoredReturn: attemptResult.authoredReturn } : {}),
        ...(attemptResult.sourceBodyComposition?{sourceBodyComposition:attemptResult.sourceBodyComposition}:{}),
        ...(attemptResult.sourceHeadComposition?{sourceHeadComposition:attemptResult.sourceHeadComposition}:{}),
      ...(attemptResult.journeyHeadComposition?{journeyHeadComposition:attemptResult.journeyHeadComposition}:{}),
        ...(attemptResult.foreground ? { foreground: attemptResult.foreground } : {}) }),
      } });
    });
    await recordStatistic(rejected?.id ?? null);
    const exhaustedNow = attempt >= (bodyRepair?.selected.authorizedAttempt??attemptLimit);
    return { ...started, ...money, state: exhaustedNow ? "gave-up" : "refused", reason };
  }

  demand(attemptResult.shippingPng && attemptResult.judgedSha256, "an accepted hide must carry the crop that was judged");
  const shipping = attemptResult.shippingPng;
  // Measured against the board this crop was cut from, so "what changed" means
  // what the painter added rather than what a neighbour did.
  const measured = await localPatchGeometry({ hide, boardPng: artwork, patchPng: shipping, board: art, contentVersion: scene.sceneVersion,
    ...(journeyRecovery?{journeyHead:journeyRecovery.authority}:{}) });

  const crop = cropOf(hide);
  const assetId = journeyRecovery ? pictureId(gameId,hide.id,attemptResult.judgedSha256).replace('ast_lp_','ast_jnh_') : pictureId(gameId, hide.id, attemptResult.judgedSha256);
  // Retain before the job's publication fence so a lost claim doesn't lose a
  // paid image. The separate lifecycle fence still forbids all writes after
  // deletion, and the atomic row+blob makes every retained image enumerable.
  await keepHidePicture(c, {
    id: assetId, gameId, ownerId: game.ownerId, buffer: shipping,
    type: "TARGET_SPRITE", visibility: "GAME",
    width: crop.width, height: crop.height, costCents: money.renderCents,
    ...(parallel ? { fence: parallel.fence, parallel: true } : {}),
  });

  await c.db.$transaction(async tx => {
    // Still ours? Everything below this line puts a child into a playable game.
    await fenceLocalPatchImages(tx, gameId);
    await deps.fence?.(tx);
    if(bodyRepair)await fenceSourceBodyPurchase(tx,gameId,row.id,bodyRepair.marker);
    if(headRecovery)await fenceSourceHeadPurchase(tx,gameId,row.id,headRecovery.marker);
    if(journeyRecovery)await fenceJourneyHeadPurchase(tx,gameId,row.id,journeyRecovery.marker);
    if(bodyBirth)await fenceSourceBodyBirthPurchase(tx,gameId,row.id,bodyBirth);
    if(wholeContext)await fenceWholeSourceContextPurchase(tx,gameId,row.id,wholeContext.marker);
    if (extra) await fenceLocalPatchExtraAttempt(tx, {
      gameId, hideId: hide.id, rowId: row.id, authorizationId: input.extraAttemptAuthorizationId!,
    });
    const geometry = {
      rectJson: JSON.stringify(measured.geometry.rect),
      hitRectJson: JSON.stringify(measured.geometry.hitRect),
      headAnchorJson: JSON.stringify(measured.geometry.anchor),
    };
    const judgeJson = JSON.stringify({ ...guidedHistory, ...(adaptiveRecovery ? { adaptiveRecovery } : {}), verdict: attemptResult.verdict, seam: attemptResult.seam, judgedSha256: attemptResult.judgedSha256,
      ...(isLocalPatchStrictVersion(scene.sceneVersion) ? { compositionPermission: attemptResult.compositionPermission, compositionVersion: attemptResult.compositionVersion } : {}),
      ...(isLocalPatchAdvisoryVersion(scene.sceneVersion) ? { wireFault: attemptResult.wireFault, reviewState: "pending-board-review", geometrySha256: localPatchPublicationGeometryHash(geometry), headPolicyVersion: TARGET_HEAD_VISIBLE_VERSION } : {}),
      ...(attemptResult.foreground ? { foreground: attemptResult.foreground } : {}),
      ...(attemptResult.authoredReturn ? { authoredReturn: attemptResult.authoredReturn } : {}),
        ...(attemptResult.sourceBodyComposition?{sourceBodyComposition:attemptResult.sourceBodyComposition}:{}),
      ...(attemptResult.sourceHeadComposition?{sourceHeadComposition:attemptResult.sourceHeadComposition}:{}),
      ...(attemptResult.journeyHeadComposition?{journeyHeadComposition:attemptResult.journeyHeadComposition}:{}),
      geometryBasis: measured.basis, measuredFraction: Number(measured.measuredFraction.toFixed(4)), hide: hide.id, pose: hide.pose });
    await recordResult(tx, assetId);
    await tx.targetVariantAsset.update({ where: { id: row.id }, data: {
      assetId,
      ...geometry,
      status: "GENERATED", lastError: null,
      costCents: Math.round(row.costCents + money.renderCents + attemptResult.judgeCents),
      promptVersion: attemptResult.promptVersion, provider: LOCAL_PATCH_PROVIDER,
      ...(headRecovery || journeyRecovery || parallel && row.assetId && row.assetId !== assetId
        ? { rejectedAssetIdsJson: JSON.stringify([...new Set([...readIds(row.rejectedAssetIdsJson), ...(row.assetId ? [row.assetId] : [])])]) } : {}),
      judgeJson,
    } });
    await tx.targetInstance.update({ where: { id: instance.id }, data: {
      spriteKind: "image", spriteAssetId: assetId, status: "GENERATED",
      costCents: { increment: Math.round(attemptResult.renderCents + attemptResult.judgeCents) },
    } });
  });

  await recordStatistic(assetId);
  return { ...started, ...money, state: "generated", reason: null, assetId,
    geometry: measured.geometry, geometryBasis: measured.basis };
}

/** The address of one kept picture: this game, this hide, these exact bytes. */
function pictureId(gameId: string, hideId: string, judgedSha256: string): string {
  return `ast_lp_${createHash("sha256").update(JSON.stringify([gameId, hideId, judgedSha256])).digest("hex").slice(0, 24)}`;
}

function readIds(json: string | null): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}
