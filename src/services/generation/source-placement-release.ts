import { timelineAuthorized } from "./time-travel-scope";
import { timeEntry, timelineForSale, timelineReleased, timeSet } from "../../../content/time-travel/registry";
import { timeAction, timelinePinOf, timelineReceipt, verifyTimelineSelection } from "./time-travel-runtime";
import { detectiveSourceScopeOf, detectiveSelectionWorld, detectiveFamilyV2Of, DETECTIVE_FAMILY_V2, type DetectiveFamilyV2Pin } from "./source-family-scope";
import { detectivePlacementFamily } from "../../../content/detectives/family-releases";
import { detectiveFamilyForBoard } from "../../../content/detectives/families";
import { QA_FLOWERS_SHA256, registeredPrimary, registeredSpares } from "../../../content/detectives/spare-release";
import { spareAdventure, sparePlacement, spareSceneVersion, type SpareRelease } from "../../domain/scene/spare-placement";
import { INTEGRATED_WIZARD_CATALOG } from "../../../content/adventures/wizard-integrated-release";
import { GREAT_WALL_PRIMARY_HEADS, GREAT_WALL_PRIMARY_HEADS_SHA256 } from "../../../content/adventures/greatwall-primary-heads";
import { boardSpareSelectionOf } from "./board-spare-release";
import { SWEET_BAKER, sweetBakerPlacement } from "../../../content/detectives/kingdom/sweet-workshop-v3";
import { readSpareChoices, type SpareChoice } from "./spare-choice";
import { finalArtUsesPrimary } from "./player-art-final-receipt";
import { gizaFootwearUsesPrimary } from "./giza-footwear-record";
import { readTokyoSpareWindow } from "./tokyo-spare-window";
import { TOKYO_SPARE_PARENT_SHA256 } from "../../../content/detectives/tokyo-spare-window-v1";
import { GIZA_FOOTWEAR_AUTHORING } from "../../../content/detectives/giza-footwear-return-v1";
import { createHash } from "node:crypto";
import { detectivesOperationalPolicyOf } from "./detectives-operational-policy";
import type { DetectivesOperationalReceipt } from "../../domain/generation/detectives-operational-policy";
import { journeyWindowReleaseOf, type JourneyWindowPin } from './journey-window-release';
import { KINGDOM_GENERATION_V7, KINGDOM_GENERATION_V8, KINGDOM_GENERATION_V9, kingdomGenerationReleaseOf } from './kingdom-generation-release';
import { KINGDOM_FALLBACK_PLACEMENT as kingdomAlternate, KINGDOM_FALLBACK_PLACEMENT_SHA256 } from '../../../content/detectives/kingdom/fallback-placement-v1';
import { KINGDOM_DETECTIVE_ADVENTURE_CATALOG } from '../../../content/detectives/kingdom/runtime-release';
import { kingdomFallbackAdventure, kingdomFallbackPlacement } from '../../domain/scene/kingdom-fallback-placement';
import type { KingdomFallbackRecovery } from './kingdom-fallback-recovery';
import { KINGDOM_GAMEPLAY_NEIGHBOR_REVIEW, type KingdomReviewEvidence } from '../../domain/generation/kingdom-generation';
import { kingdomGenerationWindows } from '../../../content/detectives/retained-window-v1';
import { JOURNEY_WINDOW_MANIFEST, JOURNEY_WINDOW_BODY_MANIFEST, JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST,
  JOURNEY_FOOTWEAR_BODY, JOURNEY_FOOTWEAR_MANIFEST, JOURNEY_FOOTWEAR_RELEASE,
  JOURNEY_WINDOW_SLEEVE_RELEASE } from '../../../content/detectives/journey-window-release-v1';
import { readSourceBodyRepairPin } from './source-body-repair-pin';
import { ownerArtUsesPrimary } from "./owner-art-choice-record";
import { SOURCE_BODY_REPAIR_MANIFEST, SOURCE_BODY_REPAIR_MANIFEST_SHA256 } from '../../../content/detectives/source-body-repair';
import { validateSourceBodyGeometry, type SourceBodyGeometry } from '../../domain/scene/source-body-repair';
import { authoredLocalPatchReturnContract } from '../../domain/scene/local-patch-return-region';
import { prepareSourceNeighborContract, SOURCE_NEIGHBOR_CONTRACT_VERSION } from '../../domain/scene/local-patch-source-neighbors';
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { SOURCE_PLACEMENT_BASE, SOURCE_PLACEMENT_RELEASE, SOURCE_PLACEMENT_RELEASE_ID,
  SOURCE_PLACEMENT_RELEASE_SHA256, assertSourcePlacementReleaseHash } from "../../../content/adventures/source-placement-release";
import { releasedPatchBoardsForVersion } from "../../domain/scene/local-patch-catalog";
import { LocalPatchBoardSchema, type LocalPatchBoard } from "../../domain/scene/local-patch-hides";
import { SOURCE_PLACEMENT_POLICY_ACTION, SOURCE_PLACEMENT_POLICY_VERSION, sourcePlacementCanonical,
  sourcePlacementSha256, validateSourcePlacementRelease, type SourcePlacementHideContract } from "../../domain/scene/source-placement-release";
import { env } from "../../lib/env";
import { engineEnvironment } from "../../lib/engine-env";
import { storedSearchLevel, type SearchLevel } from "../../domain/search-level";
import { IDENTITY_SOURCE_RELEASE, identitySourceAuditId, identitySourceReleaseOf } from "./identity-source-release";
import { DETECTIVE_SOURCE_PLACEMENT_RELEASE,
  DETECTIVE_SOURCE_PLACEMENT_RELEASE_ID, DETECTIVE_SOURCE_PLACEMENT_RELEASE_SHA256,
  DETECTIVE_RUNTIME_CATALOG_SHA256, DETECTIVE_SOURCE_INPUT_SHA256, DETECTIVE_IDENTITY_STYLE_SHA256,
  assertDetectiveSourcePlacementReleaseHash } from "../../../content/detectives/source-placement-release";
import { DETECTIVE_SOURCE_FAMILY, validateDetectiveSourcePlacementRelease } from "../../domain/scene/source-placement-release";
import { leanReleaseAuditId, leanReleaseOf, leanReleaseReceipt, LOCAL_PATCH_LEAN_RELEASE } from "./lean-release";
import { dualVisualReviewVersion, DUAL_VISUAL_REVIEW_V3 } from "./visual-review-release";

export type { SourcePlacementHideContract } from "../../domain/scene/source-placement-release";
type Reader = Pick<Prisma.TransactionClient, "auditLog"> & Partial<Pick<Prisma.TransactionClient, "game">>;
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const pinSchema = z.object({ version: z.literal(SOURCE_PLACEMENT_POLICY_VERSION),
  gameId: z.string().min(1).max(200).regex(/^[A-Za-z0-9_:-]+$/),
  releaseId: z.literal(SOURCE_PLACEMENT_RELEASE_ID), manifestSha256: hex, baseSceneVersion: z.literal(12),
  leanPinSha256: hex, compositeQualificationSha256: hex,
  coverage: z.array(z.object({ boardId: z.string(), hideId: z.string(), contractSha256: hex }).strict()).max(54),
}).strict();
export const DETECTIVE_SOURCE_FAMILY_VERSION = "local-patch-source-family/v1" as const;
export const DETECTIVE_SOURCE_FAMILY_ACTION = "generation:source-family-policy" as const;
export const sourceFamilyAuditId = (gameId: string) => `aud_source_family_${gameId}`;
const detectivePinSchema = z.object({ version: z.literal(DETECTIVE_SOURCE_FAMILY_VERSION),
  gameId: pinSchema.shape.gameId, familyId: z.literal(DETECTIVE_SOURCE_FAMILY),
  searchLevel: z.literal("detectives"), worldSlug: z.literal("journey"),
  releaseId: z.literal(DETECTIVE_SOURCE_PLACEMENT_RELEASE_ID), manifestSha256: hex, baseSceneVersion: z.literal(13),
  sourceInputSha256: hex, runtimeCatalogSha256: hex, identityStyleSha256: hex,
  leanPinSha256: hex, dualPinSha256: hex, identityPinSha256: hex, compositeQualificationSha256: hex,
  coverage: z.array(pinSchema.shape.coverage.element).length(27),
}).strict();
export type SourcePlacementReleasePin = z.infer<typeof pinSchema> | z.infer<typeof detectivePinSchema> | DetectiveFamilyV2Pin | ReturnType<typeof timelineReceipt>;
export const sourcePlacementReleaseAuditId = (gameId: string) => `aud_source_placement_${gameId}`;
const hashBytes = (value: string) => createHash("sha256").update(value).digest("hex");
const demand = (ok: unknown, reason: string): void => { if (!ok) throw Error(`SOURCE_PLACEMENT: ${reason}`); };

function qualifiedReceipt(gameId: string): z.infer<typeof pinSchema> {
  assertSourcePlacementReleaseHash();
  const leanPinSha256 = hashBytes(JSON.stringify(leanReleaseReceipt(gameId)));
  return pinSchema.parse({ version: SOURCE_PLACEMENT_POLICY_VERSION, gameId,
    releaseId: SOURCE_PLACEMENT_RELEASE_ID, manifestSha256: SOURCE_PLACEMENT_RELEASE_SHA256, baseSceneVersion: 12,
    leanPinSha256, compositeQualificationSha256: sourcePlacementSha256({
      manifestSha256: SOURCE_PLACEMENT_RELEASE_SHA256, qualification: SOURCE_PLACEMENT_RELEASE.qualification, leanPinSha256,
    }), coverage: SOURCE_PLACEMENT_RELEASE.inventory.filter(e => e.sourceNeighbors).map(e => ({
      boardId: e.boardId, hideId: e.hideId, contractSha256: e.sourceNeighbors!.contractSha256,
    })) });
}

async function requireBasePins(db: Reader, gameId: string): Promise<void> {
  demand(await leanReleaseOf(db, gameId) === LOCAL_PATCH_LEAN_RELEASE, "the original exact lean pin is required");
  demand(await dualVisualReviewVersion(db, gameId) === DUAL_VISUAL_REVIEW_V3, "the original exact dual-v3 pin is required");
}

/** Null means the historical path exactly. A malformed or mismatched companion
 * throws; it is never treated as absent or as the nearest known release. */
export async function sourcePlacementReleaseOf(db: Reader, gameId: string): Promise<SourcePlacementReleasePin | null> {
  const [row, family] = await Promise.all([
    db.auditLog.findUnique({ where: { id: sourcePlacementReleaseAuditId(gameId) } }),
    db.auditLog.findUnique({ where: { id: sourceFamilyAuditId(gameId) } }),
  ]);
  if (family?.action === timeAction) {
    await requireBasePins(db, gameId);
    const selected = timelinePinOf(family,gameId);
    if (timelineReleased()) {
      demand(!!row === (selected.sceneVersion === 12) && await timelineAuthorized(db, gameId, selected.sceneVersion, selected), "timeline authority mismatch");
      if (row) demand(row.metaJson === sourcePlacementCanonical(qualifiedReceipt(gameId)), "timeline base drift");
    } else demand(!row, "a game cannot hold two source families");
    return selected;
  }
  demand(!(row && family), "a game cannot hold two source families");
  if (family) {
    let value: unknown;
    try { value = JSON.parse(family.metaJson ?? "null"); } catch { throw Error("SOURCE_PLACEMENT: invalid family pin encoding"); }
    if ((value as {version?:unknown})?.version === DETECTIVE_FAMILY_V2) return detectiveFamilyV2Of(db, gameId);
    const parsed = detectivePinSchema.safeParse(value);
    demand(parsed.success && family.actorType === "SYSTEM" && family.actorId === null && family.action === DETECTIVE_SOURCE_FAMILY_ACTION
      && family.entityType === "Game" && family.entityId === gameId, "invalid Detective family pin");
    const expected = await qualifiedDetectiveReceipt(db, gameId);
    demand(parsed.success && parsed.data.gameId === gameId && family.metaJson === sourcePlacementCanonical(expected),
      "pinned Detective family differs from its original qualified release");
    return Object.freeze(expected);
  }
  if (!row) return null;
  let value: unknown;
  try { value = JSON.parse(row.metaJson ?? "null"); } catch { throw Error("SOURCE_PLACEMENT: invalid pin encoding"); }
  const parsed = pinSchema.safeParse(value);
  demand(parsed.success && row.actorType === "SYSTEM" && row.actorId === null && row.action === SOURCE_PLACEMENT_POLICY_ACTION
    && row.entityType === "Game" && row.entityId === gameId, "invalid companion pin");
  await requireBasePins(db, gameId);
  const expected = qualifiedReceipt(gameId);
  demand(parsed.success && parsed.data.gameId === gameId
    && row.metaJson === sourcePlacementCanonical(expected), "pinned companion differs from its original qualified release");
  return Object.freeze(expected);
}

/** Enroll only inside the new lean-draft transaction, before any order/job.
 * It buys nothing and changes no budget or historical base pin. */
export async function pinSourcePlacementRelease(tx: Prisma.TransactionClient, gameId: string): Promise<void> {
  demand(!await detectiveSourceScopeOf(tx, gameId), "a Detective scope cannot gain the Explorer companion");
  demand(engineEnvironment() && env().LOCAL_PATCH_PROMPT_RELEASE === "v19", "only the qualified QA configuration may enroll a new draft");
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId } });
  demand(game.status === "DRAFT" && game.styleVersion === "local-patch-world-v1" && !game.deletedAt
    && !game.readyAt && !game.configJson && !game.paidAt, "only a new unstarted draft may enroll");
  demand(!await tx.order.findFirst({ where: { gameId } }) && !await tx.generationJob.findFirst({ where: { gameId } })
    && !await tx.targetVariantAsset.findFirst({ where: { targetInstance: { gameScene: { gameId } }, attempts: { gt: 0 } } }),
  "orders, jobs or prior image attempts cannot gain a prospective companion");
  await requireBasePins(tx, gameId);
  demand(storedSearchLevel(game.searchLevel) === "explorers"
    && !await tx.auditLog.findUnique({ where: { id: sourceFamilyAuditId(gameId) } }), "a Detective family cannot gain the Explorer companion");
  const receipt = qualifiedReceipt(gameId), metaJson = sourcePlacementCanonical(receipt);
  const row = await tx.auditLog.upsert({ where: { id: sourcePlacementReleaseAuditId(gameId) }, update: {},
    create: { id: sourcePlacementReleaseAuditId(gameId), actorType: "SYSTEM", action: SOURCE_PLACEMENT_POLICY_ACTION,
      entityType: "Game", entityId: gameId, metaJson } });
  demand(row.actorType === "SYSTEM" && row.actorId === null && row.action === SOURCE_PLACEMENT_POLICY_ACTION
    && row.entityType === "Game" && row.entityId === gameId && row.metaJson === metaJson, "companion enrollment conflicts with its original pin");
}

async function qualifiedDetectiveReceipt(db: Reader, gameId: string): Promise<z.infer<typeof detectivePinSchema>> {
  assertDetectiveSourcePlacementReleaseHash();
  await requireBasePins(db, gameId);
  demand(await identitySourceReleaseOf(db, gameId) === IDENTITY_SOURCE_RELEASE, "Detectives requires the exact full-source identity pin");
  const [lean, dual, identity] = await Promise.all([
    db.auditLog.findUnique({ where: { id: leanReleaseAuditId(gameId) } }),
    db.auditLog.findUnique({ where: { id: `aud_visual_policy_${gameId}` } }),
    db.auditLog.findUnique({ where: { id: identitySourceAuditId(gameId) } }),
  ]);
  // The base readers above authenticate each exact SYSTEM receipt before these
  // bytes are included in the composite. A flag is never substitute authority.
  demand(lean?.metaJson && dual?.metaJson && identity?.metaJson, "complete original base receipts are required");
  const pins = { leanPinSha256: hashBytes(lean!.metaJson!), dualPinSha256: hashBytes(dual!.metaJson!), identityPinSha256: hashBytes(identity!.metaJson!) };
  const data = { version: DETECTIVE_SOURCE_FAMILY_VERSION, gameId, familyId: DETECTIVE_SOURCE_FAMILY,
    searchLevel: "detectives" as const, worldSlug: "journey" as const,
    releaseId: DETECTIVE_SOURCE_PLACEMENT_RELEASE_ID, manifestSha256: DETECTIVE_SOURCE_PLACEMENT_RELEASE_SHA256, baseSceneVersion: 13 as const,
    sourceInputSha256: DETECTIVE_SOURCE_INPUT_SHA256, runtimeCatalogSha256: DETECTIVE_RUNTIME_CATALOG_SHA256,
    identityStyleSha256: DETECTIVE_IDENTITY_STYLE_SHA256, ...pins,
    coverage: DETECTIVE_SOURCE_PLACEMENT_RELEASE.inventory.map(e => ({ boardId: e.boardId, hideId: e.hideId,
      contractSha256: e.sourceNeighbors!.contractSha256 })) };
  return detectivePinSchema.parse({ ...data, compositeQualificationSha256: sourcePlacementSha256({ ...data,
    qualification: DETECTIVE_SOURCE_PLACEMENT_RELEASE.qualification }) });
}

/** Select the new draft's content family before it can receive a photo/order.
 * Existing pins remain immutable; changing a level never rewrites a pin. */
export async function pinLocalPatchSourceFamily(tx: Prisma.TransactionClient, gameId: string,
  input: { sceneVersion: number; searchLevel: SearchLevel }): Promise<void> {
  demand(input.sceneVersion === 12 && input.searchLevel === "explorers"
    || input.sceneVersion === 13 && input.searchLevel === "detectives", "source family and selected level differ");
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId } });
  demand(storedSearchLevel(game.searchLevel) === input.searchLevel, "the stored draft level differs from its source family");
  if (input.sceneVersion === 12) {
    demand(!await tx.auditLog.findUnique({ where: { id: sourceFamilyAuditId(gameId) } }), "a Detective family cannot gain the Explorer companion");
    return pinSourcePlacementRelease(tx, gameId);
  }
  demand(!await detectiveSourceScopeOf(tx, gameId), "a prospective Detective scope must seal its selected family at checkout");
  demand(env().APP_ENV === "qa" && env().LOCAL_PATCH_PROMPT_RELEASE === "v19", "only the qualified QA configuration may enroll Detectives");
  demand(game.status === "DRAFT" && game.styleVersion === "local-patch-world-v1" && !game.deletedAt
    && !game.readyAt && !game.configJson && !game.paidAt, "only a new unstarted Detective draft may enroll");
  demand(!await tx.order.findFirst({ where: { gameId } }) && !await tx.generationJob.findFirst({ where: { gameId } })
    && !await tx.targetVariantAsset.findFirst({ where: { targetInstance: { gameScene: { gameId } }, attempts: { gt: 0 } } }),
    "orders, jobs or prior image attempts cannot gain a prospective Detective family");
  demand(!await tx.auditLog.findUnique({ where: { id: sourcePlacementReleaseAuditId(gameId) } }), "an Explorer companion cannot gain a Detective family");
  const receipt = await qualifiedDetectiveReceipt(tx, gameId), metaJson = sourcePlacementCanonical(receipt);
  const row = await tx.auditLog.upsert({ where: { id: sourceFamilyAuditId(gameId) }, update: {},
    create: { id: sourceFamilyAuditId(gameId), actorType: "SYSTEM", action: DETECTIVE_SOURCE_FAMILY_ACTION,
      entityType: "Game", entityId: gameId, metaJson } });
  demand(row.actorType === "SYSTEM" && row.actorId === null && row.action === DETECTIVE_SOURCE_FAMILY_ACTION
    && row.entityType === "Game" && row.entityId === gameId && row.metaJson === metaJson,
    "Detective family enrollment conflicts with its original pin");
}

/** Selection fence used before draft edits and inside the payment claim.
 * Old local-patch drafts may continue Explorers. Only a fresh matching13 pin
 * can select Detectives, and a sealed pin cannot switch to the other level. */
export async function localPatchSourceSelectionAllowed(db: Reader,
  game: { id: string; styleVersion: string }, level: SearchLevel,
  scenes?: readonly { sceneSlug: string; sceneVersion: number }[]): Promise<boolean> {
  if (game.styleVersion !== "local-patch-world-v1") return true;
  const release = await sourcePlacementReleaseOf(db, game.id);
  if (release?.version !== "time-travel-placement/v1" && scenes?.some(s => s.sceneSlug.startsWith("time-"))) {
    const version = level === "detectives" ? 13 : 12;
    return timelineForSale() && !!timeSet(scenes.map(s => s.sceneSlug)) && scenes.every(s => s.sceneVersion === version)
      && (version === 12 ? release?.baseSceneVersion === 12 : !release && !!await detectiveSourceScopeOf(db,game.id))
      && await timelineAuthorized(db,game.id,version);
  }
  if (!release) {
    const scope = await detectiveSourceScopeOf(db, game.id);
    if (scope) return level === "detectives" && (!scenes || scenes.length === 0 || detectiveSelectionWorld(scenes) !== null);
    return level === "explorers" && (!scenes || scenes.every(s => s.sceneVersion !== 13));
  }
  const version = release.baseSceneVersion;
  if (level !== (version === 13 ? "detectives" : "explorers")) return false;
  if (!scenes) return true;
  if (release.version === "time-travel-placement/v1") {
    const entry = timeEntry(version);
    return !!entry && scenes.length === 9 && entry.family.boards.every(b =>
      scenes.some(s => s.sceneSlug === b.board && s.sceneVersion === version));
  }
  const inventory = release.baseSceneVersion === 13 ? detectivePlacementFamily(release.worldSlug).manifest.inventory : SOURCE_PLACEMENT_RELEASE.inventory;
  return scenes.every(s => s.sceneVersion === version && inventory.some(e => e.boardId === s.sceneSlug));
}

const contextBrand: unique symbol = Symbol("trusted-source-placement-context");
export type TrustedSourcePlacementContext = {
  readonly [contextBrand]: true;
  readonly reviewContext?: "fit-source-heads/v1";
  readonly gameId: string; readonly sceneVersion: number;
  readonly boards: readonly LocalPatchBoard[];
  readonly release: SourcePlacementReleasePin | null;
  readonly primaryPlacement?: SpareRelease;
  readonly greatWallPrimarySha256?: string;
  readonly completion?: import("../../domain/generation/planner/decide").VerifiedWorld["completion"];
  readonly spares?: readonly { readonly release: SpareRelease; readonly choice: SpareChoice | null;
    readonly restoredPrimary?: true; readonly projected?: SpareRelease }[];
  readonly manifestSha256: string | null;
};
type ContextProof = { digest: string; contracts: Map<string, SourcePlacementHideContract>; bodies: Map<string, SourceBodyGeometry>; birthPin: DetectivesOperationalReceipt|null; windows:JourneyWindowPin|null; kingdomGeneration:string|null; kingdomReview: KingdomReviewEvidence | null; neighborReviewHide: string | null;
  kingdomAlternate: boolean; kingdomFallbackRecovery: KingdomFallbackRecovery | null;
  primaryBoards: readonly LocalPatchBoard[];
  gizaPrimary: { board: LocalPatchBoard; entry: SourcePlacementHideContract; body: SourceBodyGeometry; manifestSha256: string } | null };
const trustedContexts = new WeakMap<object, ContextProof>();
function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function contextDigest(c: TrustedSourcePlacementContext) {
  return sourcePlacementSha256({ gameId: c.gameId, sceneVersion: c.sceneVersion,
    ...(c.reviewContext ? { reviewContext: c.reviewContext } : {}),
    ...(c.completion ? { completion: c.completion } : {}),
    boards: c.boards, release: c.release, manifestSha256: c.manifestSha256, primary: c.primaryPlacement, greatWallPrimarySha256: c.greatWallPrimarySha256, spares: c.spares });
}

/** Resolves catalog authority, not proof that source image bytes were loaded.
 * Existing art preflight must still verify the source hash before any purchase.
 * Load once per world/slice; placementForHide below performs no DB reads. */
export async function resolveLocalPatchBoardsForGame(db: Reader, gameId: string, sceneVersion: number): Promise<TrustedSourcePlacementContext> {
  const release = await sourcePlacementReleaseOf(db, gameId);
  demand(sceneVersion !== 13 || release?.baseSceneVersion === 13, "Detective source context cannot fall back without its exact family pin");
  if (release?.version === "time-travel-placement/v1") {
    const entry = timeEntry(sceneVersion, undefined, release.layout);
    if (!entry || release.baseSceneVersion !== sceneVersion || !db.game) throw Error("TIMELINE: missing exact version or game");
    await verifyTimelineSelection({game: db.game}, gameId, sceneVersion);
    const { releases, completion } = await boardSpareSelectionOf(db, gameId);
    if (releases !== entry.family.spares || !completion) throw Error("TIMELINE: spare family differs");
    const choices = await readSpareChoices(db, gameId, releases);
    // A spent spare whose recorded selection went back to an earlier painting no longer places its hide.
    const spares = await Promise.all(releases.map(async release => {
      const choice = choices.get(release.sha256) ?? null;
      const restoredPrimary = choice && (await finalArtUsesPrimary(db, gameId, choice) || await ownerArtUsesPrimary(db, gameId, choice));
      return { release, choice, ...(restoredPrimary ? { restoredPrimary: true as const } : {}) };
    }));
    const projected = entry.family.project(spares.flatMap(s => s.choice && !s.restoredPrimary
      ? [{hideId:s.release.profile.hideId, sha256:s.release.sha256}] : []));
    const boards = entry.family.boards.map(board => ({ ...board,
      hides: projected.rows.filter(r => r.boardId === board.board).map(r => r.hide) }));
    const context: TrustedSourcePlacementContext = freeze({ [contextBrand]:true as const, gameId, sceneVersion,
      reviewContext: entry.pin.reviewContext, boards, release, spares, completion, manifestSha256:release.manifestSha256 });
    trustedContexts.set(context, { digest: contextDigest(context),
      contracts: new Map(projected.rows.map(r => [r.hide.id, freeze(r.contract)])),
      bodies:new Map(), birthPin:null, windows:null, kingdomGeneration:null, kingdomReview:null, neighborReviewHide:null,
      kingdomAlternate:false, kingdomFallbackRecovery:null, primaryBoards:entry.family.boards, gizaPrimary:null });
    return context;
  }
  let boards = releasedPatchBoardsForVersion(sceneVersion), contracts = new Map<string, SourcePlacementHideContract>();
  if (release) {
    demand(sceneVersion === release.baseSceneVersion, "companion cannot reinterpret another scene version");
    let manifest;
    if (release.baseSceneVersion === 13) {
      const family = detectivePlacementFamily(release.worldSlug);
      boards = family.base.map(e=>e.board);
      demand(db.game, "Detective context requires authoritative game selection");
      const game = await db.game!.findUnique({ where: { id: gameId }, include: { scenes: true } });
      const expectedBoards = new Set(family.base.map(e => e.board.board));
      demand(game && !game.deletedAt && game.styleVersion === "local-patch-world-v1" && game.searchLevel === "detectives"
        && game.scenes.length === 9 && new Set(game.scenes.map(s => s.sceneSlug)).size === 9
        && game.scenes.every(s => s.sceneVersion === 13 && expectedBoards.has(s.sceneSlug)),
        "Detective game requires its exact whole pinned family selection");
      manifest = validateDetectiveSourcePlacementRelease(family.manifest, family.base, family.familyId);
    } else {
      assertSourcePlacementReleaseHash();
      manifest = validateSourcePlacementRelease(SOURCE_PLACEMENT_RELEASE, SOURCE_PLACEMENT_BASE);
    }
    const inventory = freeze(manifest.inventory);
    contracts = new Map(inventory.map(entry => [entry.hideId, entry]));
    // Clone only for the prospective context. No legacy source object is frozen,
    // mutated or decorated with new undefined/optional fingerprint fields.
    boards = freeze(boards.map(board => LocalPatchBoardSchema.parse({ ...board, hides: board.hides.map(hide => {
      const entry = contracts.get(hide.id);
      demand(entry && entry.boardId === board.board, "complete resolved inventory is required");
      return sourcePlacementCanonical(entry!.effective) === sourcePlacementCanonical(entry!.base) ? hide
        : { ...hide, mask: entry!.effective.child, returnRect: entry!.effective.returnRect };
    }) })));
  }
  const bodies=new Map<string,SourceBodyGeometry>();
  const bodyPin=sceneVersion===13 ? await readSourceBodyRepairPin(db,gameId) : null;
  const birthPin=sceneVersion===13?await detectivesOperationalPolicyOf(db,gameId):null;
  const prospective=sceneVersion===13?await journeyWindowReleaseOf(db,gameId):null;
  const windows=prospective&&release?.manifestSha256===JOURNEY_WINDOW_MANIFEST.parentManifestSha256?prospective:null;
  const footwear = windows?.version === JOURNEY_FOOTWEAR_RELEASE;
  const windowManifest = footwear ? JOURNEY_FOOTWEAR_MANIFEST : JOURNEY_WINDOW_MANIFEST;
  const windowBodyManifest = footwear ? JOURNEY_FOOTWEAR_BODY : windows?.version === JOURNEY_WINDOW_SLEEVE_RELEASE
    ? JOURNEY_WINDOW_SLEEVE_BODY_MANIFEST : JOURNEY_WINDOW_BODY_MANIFEST;
  const bodyManifest = windows ? windowBodyManifest : SOURCE_BODY_REPAIR_MANIFEST;
  demand(release?.version!==DETECTIVE_FAMILY_V2 || birthPin,"sealed Detective family requires its original operational policy");
  demand(!(bodyPin&&birthPin),"Historical repair and from-birth source policy cannot overlap");
  demand(!windows||birthPin?.sourceBodyManifestSha256===windows.bodyManifestSha256&&!bodyPin,'Prospective windows require their own from-birth body policy');
  const bodySelections:readonly {hideId:string}[]=bodyPin?.selected??(birthPin && release?.manifestSha256===bodyManifest.parentManifestSha256?bodyManifest.entries:[]);
  if(bodySelections.length){
    demand(release?.manifestSha256===SOURCE_BODY_REPAIR_MANIFEST.parentManifestSha256,'Body repair parent family changed');
    for(const selected of bodySelections){const geometry=bodyManifest.entries.find(e=>e.hideId===selected.hideId),entry=contracts.get(selected.hideId);
      demand(geometry&&entry?.sourceNeighbors,'Body repair requires original annotated public geometry');
      const parent=authoredLocalPatchReturnContract({contentVersion:13,boardId:entry!.boardId,hideId:entry!.hideId,source:entry!.source,crop:entry!.effective.crop,child:entry!.effective.child,authored:entry!.effective.returnRect,sourcePlacement:{manifestSha256:release!.manifestSha256,basePlacementSha256:entry!.basePlacementSha256}});
      const g=freeze(validateSourceBodyGeometry(geometry,parent,entry!.sourceNeighbors!.contract.neighbors));bodies.set(g.hideId,g);
      const effective={...entry!.effective,returnRect:g.returnRect},neighborContext={boardId:entry!.boardId,hideId:entry!.hideId,source:entry!.source,crop:g.crop,returnRect:g.returnRect};
      const prepared=prepareSourceNeighborContract({...entry!.sourceNeighbors!.contract,...neighborContext},neighborContext);demand(prepared.ok,'Body repair boundary crosses an original head');
      contracts.set(g.hideId,freeze({...entry!,effective,sourceNeighbors:prepared.ok?{contract:prepared.contract,contractSha256:prepared.contractSha256}:null}));
    }
    boards=freeze(boards.map(b=>LocalPatchBoardSchema.parse({...b,hides:b.hides.map(h=>bodies.has(h.id)?{...h,returnRect:bodies.get(h.id)!.returnRect}:h)})));
  }
  if(windows){
    for(const change of windowManifest.entries){const entry=contracts.get(change.hideId);
      demand(entry?.sourceNeighbors,'Prospective window requires complete original neighbours');
      const active=entry!.effective.returnRect;
      demand(sourcePlacementCanonical(active)===sourcePlacementCanonical(change.parent)
        ||bodies.has(change.hideId)&&sourcePlacementCanonical(active)===sourcePlacementCanonical(change.returned),'Window parent geometry differs');
      const effective={...entry!.effective,returnRect:change.returned};
      const context={boardId:entry!.boardId,hideId:entry!.hideId,source:entry!.source,crop:effective.crop,returnRect:change.returned};
      const prepared=prepareSourceNeighborContract({...entry!.sourceNeighbors!.contract,...context},context);
      demand(prepared.ok,'Prospective window crosses an original head');
      contracts.set(change.hideId,freeze({...entry!,effective,sourceNeighbors:prepared.ok?{contract:prepared.contract,contractSha256:prepared.contractSha256}:null}));
    }
    boards=freeze(boards.map(b=>LocalPatchBoardSchema.parse({...b,hides:b.hides.map(h=>{
      const change=windowManifest.entries.find(c=>c.hideId===h.id);
      if(!change)return h;
      const wardrobe='wardrobeReplacement'in change?(()=>{demand(h.wardrobe?.includes(change.wardrobeReplacement.from),'Public wardrobe parent differs');
        return h.wardrobe!.replace(change.wardrobeReplacement.from,change.wardrobeReplacement.to);})():null;
      return {...h,returnRect:change.returned,...(wardrobe?{wardrobe}:{})};
    })})));
  }
  const kingdomPin = release?.baseSceneVersion === 13 && release.worldSlug === 'kingdom'
    ? await kingdomGenerationReleaseOf(db, gameId) : null;
  const kingdomFallbackRecovery = kingdomPin?.version === KINGDOM_GENERATION_V7
    ? await (await import('./kingdom-fallback-recovery')).kingdomFallbackRecoveryOf(db, gameId) : null;
  const hasAlternate = kingdomPin?.version === KINGDOM_GENERATION_V8 || kingdomPin?.version === KINGDOM_GENERATION_V9 || !!kingdomFallbackRecovery;
  if (hasAlternate) {
    const parent = boards.find(item => item.board === kingdomAlternate.boardId);
    const original = contracts.get(kingdomAlternate.hideId);
    demand(parent && original, 'Kingdom alternate requires its original source placement');
    const { board, contract } = kingdomFallbackPlacement(parent!, original!);
    kingdomFallbackAdventure(KINGDOM_DETECTIVE_ADVENTURE_CATALOG);
    boards = freeze(boards.map(item => item === parent ? board : item));
    contracts.set(kingdomAlternate.hideId, freeze(contract));
  }
  const authored = release ? await boardSpareSelectionOf(db, gameId) : null;
  if (authored?.completion && release?.baseSceneVersion === 13 && release.worldSlug === "kingdom") {
    const parent = boards.find(item => item.board === SWEET_BAKER.boardId);
    const original = contracts.get(SWEET_BAKER.hideId);
    demand(parent && original && hasAlternate, "Sweet Workshop needs the signed candy-tray placement");
    const updated = sweetBakerPlacement(parent!, original!);
    boards = freeze(boards.map(board => board === parent ? updated.board : board));
    contracts.set(SWEET_BAKER.hideId, freeze(updated.contract));
  }
  const greatWallPrimarySha256 = sceneVersion === 12 ? authored?.greatWallPrimarySha256 : undefined;
  if (greatWallPrimarySha256) {
    const { hideId, boardId, parentSha256, returnRect, neighbors } = GREAT_WALL_PRIMARY_HEADS;
    const parent = contracts.get(hideId);
    demand(parent && release?.manifestSha256 === parentSha256 && greatWallPrimarySha256 === GREAT_WALL_PRIMARY_HEADS_SHA256,
      "Great Wall heads need their original source release");
    const context = { boardId, hideId, source: parent!.source, crop: parent!.effective.crop, returnRect };
    const prepared = prepareSourceNeighborContract({ ...context, version: SOURCE_NEIGHBOR_CONTRACT_VERSION, neighbors }, context);
    if (!prepared.ok) throw Error("Great Wall source heads cross the returned boundaries");
    contracts.set(hideId, freeze({ ...parent!, effective: { ...parent!.effective, returnRect },
      sourceNeighbors: { contract: prepared.contract, contractSha256: prepared.contractSha256 },
      recovery: { ...parent!.recovery, sourceHeads: "intact-at-boundary" } }));
    boards = freeze(boards.map(board => board.board === boardId ? LocalPatchBoardSchema.parse({ ...board,
      hides: board.hides.map(hide => hide.id === hideId ? { ...hide, returnRect } : hide) }) : board));
  }
  // Explorer source manifests cover both worlds; consider only the purchased
  // scenes when reading the additional catalog.
  const savedBoards = authored?.releases.length && sceneVersion === 12 && db.game ? await db.game.findUnique({ where: { id: gameId },
    select: { scenes: { select: { sceneSlug: true, sceneVersion: true } } } }) : null;
  const worldBoards = new Set(savedBoards?.scenes.filter(scene => scene.sceneVersion === sceneVersion).map(scene => scene.sceneSlug));
  const boardSpares = authored?.releases.filter(entry => spareSceneVersion(entry.profile) === sceneVersion &&
    contracts.has(entry.profile.hideId) && (sceneVersion !== 12 || worldBoards.has(entry.profile.boardId))) ?? [];
  const boardsWithAuthoredSpares = new Set(boardSpares.map(entry => entry.profile.boardId));
  const detectiveRelease = release?.version === DETECTIVE_FAMILY_V2 ? release : null;
  const legacySpareSha256 = detectiveRelease?.sparePlacementSha256;
  if (legacySpareSha256 && detectiveRelease?.worldSlug !== "journey") throw Error("SPARE: unknown placement family");
  const primarySha256 = detectiveRelease?.worldSlug === "journey" ? authored?.parisPrimarySha256 ?? legacySpareSha256 : undefined;
  const primaryPlacement = primarySha256 ? registeredPrimary(primarySha256) : null;
  if (primaryPlacement) {
    const { boardId, hideId } = primaryPlacement.profile;
    const parent = boards.find(board => board.board === boardId);
    demand(parent && contracts.has(hideId), "Paris first placement requires its original board");
    const projected = sparePlacement(parent!, contracts.get(hideId)!, primaryPlacement);
    spareAdventure(detectiveFamilyForBoard(boardId).adventure, primaryPlacement);
    boards = freeze(boards.map(board => board === parent ? projected.board : board));
    contracts.set(hideId, freeze(projected.contract));
    bodies.delete(hideId);
  }
  const nativeGizaBoard = windows && boards.find(board => board.board === GIZA_FOOTWEAR_AUTHORING.boardId);
  const nativeGizaPlacement = contracts.get(GIZA_FOOTWEAR_AUTHORING.hideId);
  const nativeGizaBody = bodies.get(GIZA_FOOTWEAR_AUTHORING.hideId);
  const gizaPrimary = windows && nativeGizaBoard && nativeGizaPlacement && nativeGizaBody
    ? { board: nativeGizaBoard, entry: nativeGizaPlacement, body: nativeGizaBody, manifestSha256: windows.bodyManifestSha256 } : null;
  const spares: NonNullable<TrustedSourcePlacementContext["spares"]>[number][] = [];
  if (legacySpareSha256) {
    const candidates = registeredSpares(legacySpareSha256).filter(entry => entry.sha256 !== primaryPlacement?.sha256 &&
      !boardsWithAuthoredSpares.has(entry.profile.boardId));
    const choices = await readSpareChoices(db, gameId, candidates);
    for (const registered of candidates) {
      const choice = choices.get(registered.sha256) ?? null;
      const { boardId, hideId } = registered.profile;
      const parent = boards.find(b => b.board === boardId);
      const { board, contract } = sparePlacement(parent!, contracts.get(hideId)!, registered);
      spareAdventure(detectiveFamilyForBoard(boardId).adventure, registered);
      const restoredPrimary = choice && (await finalArtUsesPrimary(db, gameId, choice) || await ownerArtUsesPrimary(db, gameId, choice) ||
        await gizaFootwearUsesPrimary(db, gameId, choice));
      spares.push({ release: registered, choice, ...(restoredPrimary ? { restoredPrimary: true as const } : {}) });
      if (!choice || restoredPrimary) continue;
      boards = freeze(boards.map(b => b === parent ? board : b));
      contracts.set(hideId, freeze(contract));
      bodies.delete(hideId);
    }
  }
  const beforeBoardSpares = boards;
  const authoredChoices = await readSpareChoices(db, gameId, boardSpares);
  for (const registered of boardSpares) {
    const { boardId, hideId } = registered.profile, parent = beforeBoardSpares.find(board => board.board === boardId);
    demand(parent, "Authored spare requires its original board");
    const choice = authoredChoices.get(registered.sha256) ?? null;
    const corrected = choice && registered.sha256 === TOKYO_SPARE_PARENT_SHA256
      ? await readTokyoSpareWindow(db, gameId, registered, choice) : null;
    const effective = corrected ?? registered;
    const projected = sparePlacement(parent!, contracts.get(hideId)!, effective);
    let catalog = sceneVersion === 12 ? INTEGRATED_WIZARD_CATALOG : detectiveFamilyForBoard(boardId).adventure;
    if (primaryPlacement?.profile.boardId === boardId) catalog = spareAdventure(catalog, primaryPlacement);
    if (hasAlternate && boardId === kingdomAlternate.boardId) catalog = kingdomFallbackAdventure(catalog);
    spareAdventure(catalog, effective);
    const restoredPrimary = choice && (await finalArtUsesPrimary(db, gameId, choice) || await ownerArtUsesPrimary(db, gameId, choice) ||
      await gizaFootwearUsesPrimary(db, gameId, choice));
    spares.push({ release: registered, choice, ...(restoredPrimary ? { restoredPrimary: true as const } : {}),
      ...(corrected ? { projected: corrected } : {}) });
    if (choice && !restoredPrimary) {
      boards = freeze(boards.map(board => board.board === boardId ? projected.board : board));
      contracts.set(hideId, freeze(projected.contract));
      bodies.delete(hideId);
    }
  }
  const context: TrustedSourcePlacementContext = Object.freeze({ [contextBrand]: true as const, gameId, sceneVersion,
    ...(authored?.completion ? { completion: authored.completion } : {}),
    ...(primaryPlacement ? { primaryPlacement: freeze(primaryPlacement) } : {}),
    ...(greatWallPrimarySha256 ? { greatWallPrimarySha256 } : {}),
    ...(spares.length ? { spares: freeze(spares) } : {}), boards, release: release ? freeze(release) : null, manifestSha256: release?.manifestSha256 ?? null });
  const kingdomGeneration = kingdomPin?.windowsSha256 ?? null;
  const neighborReview = kingdomPin && await (await import('./kingdom-neighbor-review')).kingdomNeighborReviewOf(db, gameId);
  trustedContexts.set(context, { digest: contextDigest(context), contracts, bodies, birthPin:birthPin?freeze(birthPin):null, windows, kingdomGeneration,
    primaryBoards: beforeBoardSpares,
    kingdomReview: kingdomPin && 'reviewEvidence' in kingdomPin ? kingdomPin.reviewEvidence ?? null : null,
    neighborReviewHide: neighborReview?.hideId ?? null, kingdomAlternate: hasAlternate,
    kingdomFallbackRecovery: kingdomFallbackRecovery ? freeze(kingdomFallbackRecovery) : null, gizaPrimary });
  return context;
}

/** Runtime provenance is nontransferable: JSON copies, object spreads and
 * caller-crafted overrides cannot become trusted by carrying the right hash. */
export function assertTrustedSourcePlacementContext(value: unknown): asserts value is TrustedSourcePlacementContext {
  const proof = value !== null && typeof value === "object" ? trustedContexts.get(value) : undefined;
  demand(proof && contextDigest(value as TrustedSourcePlacementContext) === proof.digest, "untrusted or changed placement context");
}
export function sourcePlacementForHide(context: TrustedSourcePlacementContext, hideId: string): SourcePlacementHideContract | null {
  assertTrustedSourcePlacementContext(context);
  return trustedContexts.get(context)!.contracts.get(hideId) ?? null;
}

export function gizaFootwearPrimary(context: TrustedSourcePlacementContext) {
  assertTrustedSourcePlacementContext(context);
  return trustedContexts.get(context)!.gizaPrimary;
}
export function kingdomReviewEvidenceForContext(context: TrustedSourcePlacementContext, hideId: string) {
  assertTrustedSourcePlacementContext(context);
  const proof = trustedContexts.get(context)!;
  return proof.neighborReviewHide === hideId ? KINGDOM_GAMEPLAY_NEIGHBOR_REVIEW : proof.kingdomReview ?? undefined;
}
export async function resolveLocalPatchBoardForGame(db: Reader, gameId: string, boardId: string, sceneVersion: number) {
  const context = await resolveLocalPatchBoardsForGame(db, gameId, sceneVersion);
  return { context, board: context.boards.find(board => board.board === boardId) ?? null };
}

export function sourceBodyForHide(context:TrustedSourcePlacementContext,hideId:string){assertTrustedSourcePlacementContext(context);return trustedContexts.get(context)!.bodies.get(hideId)??null;}
/** Frozen primary board before applying an authored spare. This snapshot is
 * internal to a verified context and never changes a game's placement hash. */
export function retainedPrimaryBoard(context: TrustedSourcePlacementContext, hideId: string) {
  assertTrustedSourcePlacementContext(context);
  const proof = trustedContexts.get(context)!;
  const boardId = context.primaryPlacement?.profile.hideId === hideId ? context.primaryPlacement.profile.boardId
    : proof.kingdomAlternate && kingdomAlternate.hideId === hideId ? kingdomAlternate.boardId : null;
  return boardId ? proof.primaryBoards.find(board => board.board === boardId) ?? null : null;
}
export function selectedSpare(context: TrustedSourcePlacementContext, hideId: string) {
  const selected = context.spares?.find(item => item.choice && !item.restoredPrimary && item.release.profile.hideId === hideId);
  if (!selected) return null;
  assertTrustedSourcePlacementContext(context);
  return selected;
}
/** Placement only. A first-paint release is never proof of two prior refusals. */
export function effectiveReplacement(context: TrustedSourcePlacementContext, hideId: string) {
  const selected = selectedSpare(context, hideId);
  if (selected) return selected.projected ?? selected.release;
  if (context.primaryPlacement?.profile.hideId !== hideId) return null;
  assertTrustedSourcePlacementContext(context);
  return context.primaryPlacement;
}
export function sourcePlacementManifestForHide(context:TrustedSourcePlacementContext,hideId:string){assertTrustedSourcePlacementContext(context);const pin=trustedContexts.get(context)!.windows;
 const selected = selectedSpare(context,hideId);
 if (selected) return (selected.projected ?? selected.release).sha256;
 if (hideId === SWEET_BAKER.hideId && context.sceneVersion === 13 && context.completion &&
     context.release?.baseSceneVersion === 13 && context.release.worldSlug === "kingdom") return SWEET_BAKER.sha256;
 if (context.primaryPlacement?.profile.hideId === hideId) return QA_FLOWERS_SHA256;
 if (hideId === GREAT_WALL_PRIMARY_HEADS.hideId && context.greatWallPrimarySha256) return context.greatWallPrimarySha256;
 if (isKingdomAlternate(context, hideId)) return KINGDOM_FALLBACK_PLACEMENT_SHA256;
 return sourceBodyForHide(context,hideId)?pin?.bodyManifestSha256??SOURCE_BODY_REPAIR_MANIFEST_SHA256
   :pin&&JOURNEY_WINDOW_MANIFEST.entries.some(e=>e.hideId===hideId)?pin.manifestSha256:context.manifestSha256;}

export function sourceBodyBirthForHide(context:TrustedSourcePlacementContext,hideId:string){assertTrustedSourcePlacementContext(context);const proof=trustedContexts.get(context)!;return proof.bodies.has(hideId)?proof.birthPin:null;}

export function usesKingdomFallbackPrimary(context: TrustedSourcePlacementContext) {
  if (context.release?.baseSceneVersion !== 13 || context.release.worldSlug !== "kingdom") return false;
  assertTrustedSourcePlacementContext(context);
  return trustedContexts.get(context)!.kingdomAlternate;
}

export function isKingdomAlternate(context: TrustedSourcePlacementContext, hideId: string) {
  return hideId === kingdomAlternate.hideId && !selectedSpare(context, hideId) && usesKingdomFallbackPrimary(context);
}

export function kingdomFallbackRecoveryFrom(context: TrustedSourcePlacementContext) {
  assertTrustedSourcePlacementContext(context);
  return trustedContexts.get(context)!.kingdomFallbackRecovery;
}

export function kingdomGenerationWindowForHide(context: TrustedSourcePlacementContext, hideId: string) {
  if (context.release?.baseSceneVersion !== 13 || context.release.worldSlug !== 'kingdom') return null;
  assertTrustedSourcePlacementContext(context);
  const manifestSha256 = trustedContexts.get(context)!.kingdomGeneration;
  if (selectedSpare(context, hideId)) return null;
  const profile = manifestSha256 && kingdomGenerationWindows(manifestSha256).find(w => w.authority.hideId === hideId);
  return profile ? { ...profile, manifestSha256 } : null;
}
