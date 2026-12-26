import { propagateWriteConflict } from "../../infra/db/retry-write-conflict";
import { SOURCE_CROWN_COMPOSITION_VERSION, sourceCrownReturned, sourceCrownCorrectionSchema } from "../../domain/scene/source-crown-return";
import { crownTabSchema } from "../../domain/generation/crown-tab";
import { headPixelExtendedReturn } from "../../domain/generation/head-pixel-correction";
import { journeyHeadMarkerSchema, journeyHeadAuthorityFor, journeyHeadHash } from '../../domain/generation/journey-source-head';
import { RETAINED_WINDOW_VERSION, retainedWindowMarkerSchema, retainedWindowCanonicalHash } from '../../domain/generation/retained-window';
import { retainedWindowAuthorityFor } from '../../../content/detectives/retained-window-v1';
import { GIZA_FOOTWEAR_AUTHORING } from "../../../content/detectives/giza-footwear-return-v1";
import { gizaFootwearReceipt } from "./giza-footwear-record";
import { hasLocalPatchCapability } from "../../domain/scene/local-patch-family";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import sharp from "sharp";
import type { LocalPatchBoard, LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { cropOf, maskForHide } from "../../domain/scene/local-patch-hides";
import { localPatchBoardsForVersion } from "../../domain/scene/local-patch-catalog";
import { AUTHORED_PATCH_COMPOSITION_VERSION, localPatchReturnRegion, authoredLocalPatchReturnContract, type AuthoredLocalPatchReturnContract } from "../../domain/scene/local-patch-return-region";
import { AUTHORED_RECOVERY_COMPOSITION_VERSION, AUTHORED_RECOVERY_CONTEXT_VERSION, authoredRecoveryAlpha,
  authoredRecoveryParentSha256, readAuthoredLocalPatchRecovery } from "../../domain/scene/local-patch-authored-recovery";
import { SELF_REPAIR_VERSION, selfRepairDecisionSchema } from "../../domain/scene/local-patch-self-repair";
import { sourcePlacementRecoveryGeometryAllowed, type SourcePlacementHideContract } from "../../domain/scene/source-placement-release";
import { prepareSourceNeighborContract } from "../../domain/scene/local-patch-source-neighbors";
import { assertTrustedSourcePlacementContext, isKingdomAlternate, kingdomGenerationWindowForHide, resolveLocalPatchBoardsForGame, sourcePlacementForHide,
  type TrustedSourcePlacementContext, sourceBodyForHide, sourcePlacementManifestForHide } from "./source-placement-release";
import { sceneBySlug } from "../scene-catalog.service";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import { sameChargeEvidence } from "./world-budget";
import { sha256Bytes } from "./fixed-sprite";
import { isTheModelWeAsked } from "./local-patch-judge";
import { foregroundForPinnedPrompt, foregroundPlanConflict } from "./local-patch-foreground";

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export type AuthoredLocalPatchReceipt = { compositionVersion?: unknown; authoredReturn?: unknown; authoredRecovery?: unknown;
  retainedWindow?: unknown; journeyHeadRecovery?: unknown; headPixelCorrection?: unknown; gizaFootwearReturn?: unknown;
  crownReturn?: unknown; propJoinCorrection?: unknown; selfRepair?: unknown; recoveryComposition?: unknown; foreground?: unknown; judgedSha256?: unknown; promptVersion?: unknown; boardReview?: unknown };

/** Reconstruct from trusted pinned source data, never from a claimed receipt. */
export function expectedAuthoredLocalPatchReturn(board: LocalPatchBoard, hide: LocalPatchHide, contentVersion: number,
  placementContext?: TrustedSourcePlacementContext): AuthoredLocalPatchReturnContract | null {
  if (placementContext) {
    assertTrustedSourcePlacementContext(placementContext);
    if (placementContext.sceneVersion !== contentVersion) throw Error("Authored return context version differs");
  }
  if (!hide.returnRect) return null;
  const definition = sceneBySlug(board.board, contentVersion);
  if (`public${definition.art.base}` !== board.art) throw Error("Authored return source differs from the scene");
  const entry = placementContext?.manifestSha256 ? sourcePlacementForHide(placementContext, hide.id) : null;
  if (placementContext?.manifestSha256 && (!entry || entry.boardId !== board.board || !equal(entry.effective.crop, cropOf(hide))
    || !equal(entry.effective.child, maskForHide(hide)) || !equal(entry.effective.returnRect, hide.returnRect)))
    throw Error("Authored return differs from the authoritative effective placement");
  return authoredLocalPatchReturnContract({ contentVersion, boardId: board.board, hideId: hide.id,
    source: { art: board.art, sha256: definition.art.sha256 ?? "", width: definition.art.width, height: definition.art.height },
    crop: cropOf(hide), child: maskForHide(hide), authored: hide.returnRect,
    ...(entry ? { sourcePlacement: { manifestSha256: sourcePlacementManifestForHide(placementContext!,hide.id)!, basePlacementSha256: entry.basePlacementSha256 } } : {}) });
}

/** A guide changes painter instructions, never the return contract. Legacy v3
 * Explorers retain their implicit original window and v3 receipt; no v4 receipt
 * is manufactured. Resolve every coordinate and source from the trusted pin. */
export function expectedGuidedLocalPatchReturn(board: LocalPatchBoard, hide: LocalPatchHide, contentVersion: number,
  placementContext?: TrustedSourcePlacementContext): Pick<AuthoredLocalPatchReturnContract, "local" | "source"> {
  assertTrustedSourcePlacementContext(placementContext);
  if (placementContext.sceneVersion !== contentVersion) throw Error("GUIDED_FRAME: source context version differs");
  const authored = expectedAuthoredLocalPatchReturn(board, hide, contentVersion, placementContext);
  if (authored?.sourcePlacement) return { local: authored.local, source: authored.source };
  const entry = sourcePlacementForHide(placementContext, hide.id);
  const definition = sceneBySlug(board.board, contentVersion);
  const source = { art: board.art, sha256: definition.art.sha256 ?? "", width: definition.art.width, height: definition.art.height };
  const local = localPatchReturnRegion(cropOf(hide), maskForHide(hide)).local;
  if (contentVersion !== 12 || hide.returnRect || !placementContext.manifestSha256 || !entry
    || entry.boardId !== board.board || `public${definition.art.base}` !== board.art || !equal(entry.source, source)
    || !equal(entry.effective.crop, cropOf(hide)) || !equal(entry.effective.child, maskForHide(hide))
    || !equal(entry.effective.returnRect, local))
    throw Error("GUIDED_FRAME: legacy source, child and implicit window must match their pinned placement");
  return { local, source };
}

/** A caller cannot buy an alternate envelope under a pinned hide id. */
export function assertAuthoredLocalPatchPlacement(board: LocalPatchBoard, hide: LocalPatchHide, contentVersion: number,
  placementContext?: TrustedSourcePlacementContext) {
  if (placementContext) assertTrustedSourcePlacementContext(placementContext);
  const pinned = (placementContext?.boards ?? localPatchBoardsForVersion(contentVersion)).find(b => b.board === board.board);
  const pinnedHide = pinned?.hides.find(h => h.id === hide.id);
  if (!hide.returnRect && !pinnedHide?.returnRect) return;
  const actual = expectedAuthoredLocalPatchReturn(board, hide, contentVersion, placementContext);
  const expected = pinned && pinnedHide ? expectedAuthoredLocalPatchReturn(pinned, pinnedHide, contentVersion, placementContext) : null;
  if (!actual || !expected || !equal(actual, expected)) throw Error("LOCAL_PATCH: authored placement differs from its pinned source/window");
}

/** Pure, before image purchase and again on an applying-phase resume. It is
 * never permission to move the crop, change source, or cut a registered head. */
export function assertAuthoredLocalPatchRecoveryGeometry(parent: AuthoredLocalPatchReturnContract,
  placementContext: TrustedSourcePlacementContext | undefined, decision: unknown) {
  if (!placementContext) throw Error("AUTHORED_RECOVERY: trusted companion context is required");
  assertTrustedSourcePlacementContext(placementContext);
  const entry = sourcePlacementForHide(placementContext, parent.hideId), plan = selfRepairDecisionSchema.parse(decision);
  const board = placementContext.boards.find(b => b.board === parent.boardId), hide = board?.hides.find(h => h.id === parent.hideId);
  if (!entry || !board || !hide || !equal(parent, expectedAuthoredLocalPatchReturn(board, hide, placementContext.sceneVersion, placementContext))
    || parent.sourcePlacement?.manifestSha256 !== (isKingdomAlternate(placementContext, parent.hideId)
      ? sourcePlacementManifestForHide(placementContext, parent.hideId) : placementContext.manifestSha256)
    || parent.sourcePlacement.basePlacementSha256 !== entry.basePlacementSha256
    || !sourcePlacementRecoveryGeometryAllowed(entry, { crop: parent.crop, child: plan.protectedCore, returnRect: plan.returnWindow }))
    throw Error("AUTHORED_RECOVERY: fixed crop, source heads or authored child/window envelope is unsafe");
  const world = { ...plan.returnWindow, left: parent.crop.left + plan.returnWindow.left, top: parent.crop.top + plan.returnWindow.top };
  if (!board.hides.filter(h => h.id !== hide.id).every(other => { const r = cropOf(other);
    return world.left + world.width <= r.left || r.left + r.width <= world.left || world.top + world.height <= r.top || r.top + r.height <= world.top;
  })) throw Error("AUTHORED_RECOVERY: return window overlaps another hide");
  return plan;
}

/** Geometry-only reconstruction for the prospective neighbor reader. The
 * caller still supplies an authoritative entry and verifies paid role evidence. */
export function authoredLocalPatchSourceNeighborContract(entry: SourcePlacementHideContract, receipt: AuthoredLocalPatchReceipt) {
  if (!entry.sourceNeighbors) return null;
  if (receipt.retainedWindow !== undefined) {
    const m = retainedWindowMarkerSchema.parse(receipt.retainedWindow),
      a = retainedWindowAuthorityFor(receipt.authoredReturn as AuthoredLocalPatchReturnContract,m.manifestSha256);
    if (!a || m.hideId !== entry.hideId || retainedWindowCanonicalHash(a) !== m.authoritySha256 || receipt.compositionVersion !== RETAINED_WINDOW_VERSION)
      throw Error('RETAINED_WINDOW: source-neighbor authority differs');
    // Role registration is the original immutable contract. Actual wider
    // compound joins and SOURCE-head holes are separately supplied and proved.
    return entry.sourceNeighbors;
  }
  const parent = receipt.authoredReturn as AuthoredLocalPatchReturnContract;
  const canonical = parent && authoredLocalPatchReturnContract({ contentVersion: entry.sceneVersion, boardId: entry.boardId, hideId: entry.hideId,
    source: entry.source, crop: entry.effective.crop, child: entry.effective.child, authored: entry.effective.returnRect,
    ...(parent.sourcePlacement ? { sourcePlacement: parent.sourcePlacement } : {}) });
  if (!parent?.sourcePlacement || parent.sourcePlacement.basePlacementSha256 !== entry.basePlacementSha256 || !equal(parent, canonical))
    throw Error("AUTHORED_RECOVERY: source-neighbor parent differs from its authoritative entry");
  const recovered = receipt.authoredRecovery !== undefined ? readAuthoredLocalPatchRecovery(parent, receipt.authoredRecovery) : null;
  const crown=receipt.crownReturn!==undefined?sourceCrownReturned(parent,receipt.crownReturn):null;
  if(receipt.crownReturn!==undefined&&(!crown||receipt.compositionVersion!==SOURCE_CROWN_COMPOSITION_VERSION||recovered))throw Error("CROWN_RETURN: invalid source-qualified return");
  const giza = receipt.gizaFootwearReturn === undefined ? null : gizaFootwearReceipt.parse(receipt.gizaFootwearReturn);
  if (giza && (giza.hideId !== entry.hideId || giza.sourceArtSha256 !== entry.source.sha256 || recovered ||
      !equal(entry.effective.returnRect, GIZA_FOOTWEAR_AUTHORING.parentReturn))) throw Error("Giza footwear source-neighbor authority differs");
  const returned = giza ? GIZA_FOOTWEAR_AUTHORING.returned
    : headPixelExtendedReturn(receipt) ?? crown ?? recovered?.returnWindow ?? entry.effective.returnRect;
  if (recovered && (receipt.compositionVersion !== AUTHORED_RECOVERY_COMPOSITION_VERSION
    || !sourcePlacementRecoveryGeometryAllowed(entry, { crop: recovered.crop, child: recovered.protectedCore, returnRect: returned })))
    throw Error("AUTHORED_RECOVERY: source-neighbor recovery window is unsafe");
  const context = { boardId: entry.boardId, hideId: entry.hideId, source: entry.source, crop: entry.effective.crop, returnRect: returned };
  const prepared = prepareSourceNeighborContract({ ...entry.sourceNeighbors.contract, ...context }, context);
  if (!prepared.ok) throw Error(`AUTHORED_RECOVERY: invalid source-neighbor window ${prepared.fault.code}`);
  return { contract: prepared.contract, contractSha256: prepared.contractSha256 };
}

export function authoredLocalPatchReturnMatches(receipt: AuthoredLocalPatchReceipt | null,
  board: LocalPatchBoard, hide: LocalPatchHide, contentVersion: number, reviewed = false, placementContext?: TrustedSourcePlacementContext): boolean {
  if (receipt?.retainedWindow !== undefined || receipt?.compositionVersion === RETAINED_WINDOW_VERSION) {
    try {
      const m = retainedWindowMarkerSchema.parse(receipt?.retainedWindow), parent = expectedAuthoredLocalPatchReturn(board, hide, contentVersion, placementContext);
      const a = parent && retainedWindowAuthorityFor(parent,m.manifestSha256), review = object(receipt?.boardReview);
      return !!a && contentVersion === 13 && m.hideId === hide.id && retainedWindowCanonicalHash(a) === m.authoritySha256
        && receipt?.compositionVersion === RETAINED_WINDOW_VERSION && equal(receipt.authoredReturn, parent)
        && (!reviewed || review.compositionVersion === RETAINED_WINDOW_VERSION && equal(review.authoredReturn, parent)
          && equal(review.authoredRecovery, receipt.authoredRecovery));
    } catch { return false; }
  }
  if(receipt?.journeyHeadRecovery!==undefined){
    const m=journeyHeadMarkerSchema.safeParse(receipt.journeyHeadRecovery),parent=expectedAuthoredLocalPatchReturn(board,hide,contentVersion,placementContext);
    const a=parent&&journeyHeadAuthorityFor(parent,receipt.journeyHeadRecovery);
    if(!m.success||!a||m.data.hideId!==hide.id||journeyHeadHash(a)!==m.data.authoritySha256
      ||receipt.authoredRecovery!==undefined||receipt.compositionVersion!==AUTHORED_PATCH_COMPOSITION_VERSION)return false;
  }
  const v4 = receipt?.compositionVersion === AUTHORED_PATCH_COMPOSITION_VERSION;
  const recovery = receipt?.compositionVersion === AUTHORED_RECOVERY_COMPOSITION_VERSION;
  const crown=receipt?.compositionVersion===SOURCE_CROWN_COMPOSITION_VERSION;
  if (!v4 && !recovery && receipt?.authoredReturn === undefined && receipt?.authoredRecovery === undefined && !hide.returnRect) return true;
  if ((!v4 && !recovery && !crown) || !hasLocalPatchCapability(contentVersion, "integratedQuality") || !hide.returnRect) return false;
  try {
    const expected = expectedAuthoredLocalPatchReturn(board, hide, contentVersion, placementContext);
    if (!expected || !equal(receipt?.authoredReturn, expected)) return false;
    if(crown&&!sourceCrownReturned(expected,receipt?.crownReturn)||!crown&&receipt?.crownReturn!==undefined)return false;
    if (recovery) {
      const derived = readAuthoredLocalPatchRecovery(expected, receipt?.authoredRecovery), state = object(receipt?.selfRepair);
      const decision = assertAuthoredLocalPatchRecoveryGeometry(expected, placementContext, state.decision), audit = object(receipt?.recoveryComposition);
      if (state.version !== SELF_REPAIR_VERSION || state.phase !== "awaiting-review" || state.cycle !== derived.cycle
        || !equal(state.authoredDiagnosis, derived.diagnosis) || !equal(decision.returnWindow, derived.returnWindow)
        || !equal(decision.protectedCore, derived.protectedCore) || !equal(decision.faceRect, derived.faceRect)
        || !equal(audit.crop, derived.crop) || !equal(audit.returnWindow, derived.returnWindow)
        || !equal(audit.protectedCore, derived.protectedCore) || !equal(audit.faceRect, derived.faceRect)
        || audit.sourceSha256 !== derived.sourcePngSha256 || audit.rawSha256 !== derived.source.normalizedRawSha256
        || audit.outsideChangedPixels !== 0 || audit.protectedChangedPixels !== 0) return false;
    } else if (receipt?.authoredRecovery !== undefined) return false;
    const review = object(receipt?.boardReview);
    return !reviewed || review.compositionVersion === receipt?.compositionVersion && equal(review.authoredReturn, expected)
      && equal(review.authoredRecovery, receipt?.authoredRecovery);
  } catch { return false; }
}

/** Re-read the actual diagnosis and paid RAW, then reproduce the deterministic
 * join before a new review or publication. Forged audit zeros are not proof. */
export async function authoredLocalPatchRecoveryEvidenceMatches(db: Prisma.TransactionClient, input: { gameId: string;
  board: LocalPatchBoard; hide: LocalPatchHide; sceneVersion: number; receipt: AuthoredLocalPatchReceipt;
  placementContext: TrustedSourcePlacementContext; promptVersion: string | null; beforePng?: Buffer; allowInterruptedReview?: boolean }): Promise<boolean> {
  const { receipt, placementContext, board, hide } = input;
  if (receipt.gizaFootwearReturn !== undefined) return input.sceneVersion === 13 && hide.id === GIZA_FOOTWEAR_AUTHORING.hideId &&
    await (await import("./giza-footwear-recovery")).gizaFootwearMatches(db, input.gameId, receipt as Record<string, unknown>, input.beforePng);
  const kingdomWindow = kingdomGenerationWindowForHide(placementContext, hide.id);
  if (kingdomWindow?.authority.sourceErase
    && retainedWindowMarkerSchema.safeParse(receipt.retainedWindow).data?.manifestSha256 !== kingdomWindow.manifestSha256) return false;
  if (receipt.retainedWindow !== undefined || receipt.compositionVersion === RETAINED_WINDOW_VERSION) {
    const m = retainedWindowMarkerSchema.safeParse(receipt.retainedWindow);
    const row = m.success ? await db.targetVariantAsset.findUnique({ where: { id: m.data.rowId }, select: { assetId: true } }) : null;
    return m.success && !!row?.assetId && await (await import('./retained-window-recovery')).retainedWindowEvidenceMatches(db,
      { gameId: input.gameId, sceneVersion: input.sceneVersion, hideId: hide.id, variantId: m.data.rowId,
        assetId: row.assetId, judgeJson: JSON.stringify(receipt) }, input.beforePng ? async () => input.beforePng! : undefined);
  }
  if(receipt.journeyHeadRecovery!==undefined)return input.sceneVersion===13&&await (await import('./journey-source-head-recovery')).journeyHeadCompositionMatches(db,
    {gameId:input.gameId,hideId:hide.id,receipt:receipt as Record<string,any>,beforePng:input.beforePng,allowInterruptedReview:input.allowInterruptedReview});
  if((receipt as Record<string,unknown>).sourceHeadRecovery!==undefined)
    return input.sceneVersion===12 && await (await import('./source-head-recovery')).sourceHeadCompositionEvidenceMatches(db,
      {gameId:input.gameId,hideId:hide.id,receipt:receipt as Record<string,any>,beforePng:input.beforePng});
  const gap = (receipt as Record<string, unknown>).sourceBodyGapFill;
  if (gap !== undefined) {
    const marker = (await import('../../domain/generation/source-body-gap')).sourceBodyGapSchema.safeParse(gap);
    const row = marker.success ? await db.targetVariantAsset.findUnique({ where: { id: marker.data.rowId }, select: { judgeJson: true } }) : null;
    if (!row?.judgeJson || !equal(JSON.parse(row.judgeJson), receipt)) return false;
    const base = marker.success ? await (await import('./source-body-gap')).sourceBodyGapBaseline(db, input.gameId, marker.data,
      input.beforePng ? async () => input.beforePng! : undefined) : null;
    return !!base && base.previous.sourceBodyGapFill === undefined
      && await authoredLocalPatchRecoveryEvidenceMatches(db, { ...input, receipt: base.previous });
  }
  const figure = (receipt as Record<string, unknown>).sourceFigureReturn;
  if (figure !== undefined) {
    const marker = (await import('../../domain/generation/source-figure-return')).sourceFigureReturnSchema.safeParse(figure);
    const row = marker.success ? await db.targetVariantAsset.findUnique({ where: { id: marker.data.rowId }, select: { assetId: true } }) : null;
    return marker.success && !!row?.assetId && await (await import('./source-figure-return')).sourceFigurePublicationMatches(db,
      { gameId: input.gameId, sceneVersion: input.sceneVersion, hideId: hide.id, variantId: marker.data.rowId,
        assetId: row.assetId, judgeJson: JSON.stringify(receipt) }, input.beforePng ? async () => input.beforePng! : undefined);
  }
  // A crown tab changes only its own rows: every authored proof holds for the baseline it was derived from.
  if ((receipt as Record<string, unknown>).crownTab !== undefined) {
    const marker = crownTabSchema.safeParse((receipt as Record<string, unknown>).crownTab);
    const base = marker.success ? await (await import("./crown-tab")).crownTabBaseline(db, input.gameId, marker.data) : null;
    return !!base && base.previous?.crownTab === undefined && await authoredLocalPatchRecoveryEvidenceMatches(db, { ...input, receipt: base.previous });
  }
  if(receipt.crownReturn!==undefined){const p=sourceCrownCorrectionSchema.safeParse(receipt.crownReturn);if(!p.success)return false;const row=await db.targetVariantAsset.findUnique({where:{id:p.data.rowId},select:{assetId:true}});return !!row?.assetId&&await (await import("./source-crown-pixels")).sourceCrownCompositionMatches(db,{gameId:input.gameId,hideId:hide.id,sceneVersion:input.sceneVersion,variantId:p.data.rowId,assetId:row.assetId,identitySha256:p.data.identitySha256,judgeJson:JSON.stringify(receipt)});}
  const body=sourceBodyForHide(placementContext,hide.id);
  if(body){const before=input.beforePng??await (await import('./local-patch-hide')).readShippedBoardArt(board.art,body.sourceSha256);
    return (await import('./source-body-repair-compose')).sourceBodyCompositionEvidenceMatches(db,{gameId:input.gameId,hideId:hide.id,receipt:receipt as unknown as Record<string,unknown>,geometry:body,beforePng:before});}
  if ((receipt as Record<string,unknown>).sourceBodyRepair!==undefined || (receipt as Record<string,unknown>).sourceBodyBirth!==undefined) return false;
  if (receipt.authoredRecovery === undefined) return receipt.compositionVersion !== AUTHORED_RECOVERY_COMPOSITION_VERSION;
  try {
    if (!authoredLocalPatchReturnMatches(receipt, board, hide, input.sceneVersion, false, placementContext)) return false;
    const parent = expectedAuthoredLocalPatchReturn(board, hide, input.sceneVersion, placementContext)!;
    const recovery = readAuthoredLocalPatchRecovery(parent, receipt.authoredRecovery), worldId = `${input.gameId}:board-wizard`;
    const state = object(receipt.selfRepair), decision = selfRepairDecisionSchema.parse(state.decision);
    if (recovery.diagnosis.requestKey !== `self-repair:${hide.id}:diagnosis:${recovery.cycle}`
      || recovery.source.requestKey !== (decision.action === "recompose-retained" ? decision.sourceKey : `${hide.id}:${hide.pose}:self-repair:${recovery.cycle}`)) return false;
    const ledger = await PrismaWorldBudgetStore.forContinuationApprovalTransaction(db).read(worldId);
    if (!ledger) return false;
    const store = new PrismaRetainedPurchaseStore(db);
    const read = async (ref: { requestKey: string; operationFingerprint: string }, scope: "judge" | "image") => {
      const bill = ledger.snapshot.requests.find(r => r.requestKey === ref.requestKey), kept = await store.get(worldId, ref.requestKey);
      if (!bill || !["settled", "linked"].includes(bill.state) || !("evidence" in bill) || bill.scope !== scope || bill.conflicts.length
        || bill.operationFingerprint !== ref.operationFingerprint || !kept?.evidence || kept.operationFingerprint !== ref.operationFingerprint
        || !sameChargeEvidence(kept.evidence, bill.evidence)) throw Error("Authored recovery paid evidence changed");
      const wire = JSON.parse(kept.bytes.toString()) as Record<string, unknown>;
      if (scope === "judge" && (wire.requestId !== bill.evidence.providerRequestId || wire.model !== bill.evidence.model
        || !isTheModelWeAsked(wire.model as string, "gpt-5.6-sol") || wire.finishReason !== "stop" || wire.wireFault != null || wire.costUnknown === true))
        throw Error("Authored recovery diagnosis wire changed");
      return wire;
    };
    const diagnosis = await read(recovery.diagnosis, "judge"), context = { version: AUTHORED_RECOVERY_CONTEXT_VERSION,
      parentSha256: authoredRecoveryParentSha256(parent), sourcePngSha256: recovery.sourcePngSha256 };
    if (typeof diagnosis.raw !== "string" || sha256Bytes(Buffer.from(diagnosis.raw)) !== recovery.diagnosis.rawSha256
      || !equal(diagnosis.authoredRecoveryContext, context) || !equal(selfRepairDecisionSchema.parse(JSON.parse(diagnosis.raw)), decision)) return false;
    const wire = await read(recovery.source, "image");
    if (wire.version !== "local-patch-render/v1" || wire.rejected !== null || typeof wire.bytesBase64 !== "string"
      || !equal(wire.authoredReturn, parent)
      || decision.action !== "recompose-retained" && !equal(wire.authoredDiagnosis, recovery.diagnosis)) return false;
    const originalRaw = Buffer.from(wire.bytesBase64, "base64");
    if (originalRaw.toString("base64") !== wire.bytesBase64 || sha256Bytes(originalRaw) !== recovery.source.retainedRawSha256) return false;
    const raw = await sharp(originalRaw, { limitInputPixels: 8_294_400 }).resize(512, 768, { fit: "fill" }).png().toBuffer();
    if (sha256Bytes(raw) !== recovery.source.normalizedRawSha256) return false;
    const foreground = foregroundForPinnedPrompt(hide, input.promptVersion);
    if (foreground && foregroundPlanConflict(foreground, decision)) return false;
    const before = input.beforePng ?? await (await import("./local-patch-hide")).readShippedBoardArt(board.art, parent.source.sha256);
    if (sha256Bytes(before) !== recovery.sourcePngSha256) return false;
    const alphaPng = await sharp(Buffer.from(authoredRecoveryAlpha(recovery)), { raw: { width: 512, height: 768, channels: 1 } }).toColourspace("b-w").png().toBuffer();
    const composer = await import("./local-patch-repair-compose");
    const joined = await composer.recomputePaidPatchJoin({ beforePng: before, rawPng: raw, alphaPng,
      crop: recovery.crop, returnWindow: recovery.returnWindow, protectedCore: recovery.protectedCore, faceRect: recovery.faceRect,
      boardSize: composer.paidPatchJoinBoardSize(parent.source), ...(foreground ? { foreground } : {}) });
    return joined.candidateSha256 === receipt.judgedSha256 && equal(joined.audit, receipt.recoveryComposition) && equal(joined.foreground, receipt.foreground);
  } catch (error) { propagateWriteConflict(error); return false; }
}

/** Both publication routes resolve game authority afresh. No base-catalog
 * fallback can erase a malformed or unknown companion pin. */
export async function authoredLocalPatchPublicationMatches(db: Prisma.TransactionClient,
  input: { gameId: string; sceneVersion: number; hideId: string; judgeJson: string | null; variantId?: string; assetId?: string }): Promise<boolean> {
  try {
    // Leave malformed legacy receipts to their original versioned reader.
    // A retained-window asset still requires a readable, authenticated marker.
    let retained: unknown;
    try { retained = JSON.parse(input.judgeJson ?? 'null')?.retainedWindow; } catch { retained = undefined; }
    if (retained !== undefined) return await (await import('./retained-window-recovery')).retainedWindowEvidenceMatches(db, input);
    if (input.assetId?.startsWith('ast_rsw_')) return false;
    let journey:unknown;
    try{journey=JSON.parse(input.judgeJson??'null')?.journeyHeadRecovery;}catch{journey=undefined;}
    if(journey!==undefined)return input.sceneVersion===13&&await (await import('./journey-source-head-recovery')).journeyHeadCompositionMatches(db,
      {...input,receipt:JSON.parse(input.judgeJson!)});
    if(input.assetId?.startsWith('ast_jnh_'))return false;
    let head:unknown;
    try{head=JSON.parse(input.judgeJson??'null')?.sourceHeadRecovery;}catch{head=undefined;}
    if(head!==undefined)return input.sceneVersion===12&&await (await import('./source-head-recovery')).sourceHeadCompositionEvidenceMatches(db,
      {gameId:input.gameId,hideId:input.hideId,receipt:JSON.parse(input.judgeJson!)});
    let gap: unknown;
    try { gap = JSON.parse(input.judgeJson ?? 'null')?.sourceBodyGapFill; } catch { gap = undefined; }
    if (gap !== undefined) {
      const marker = (await import('../../domain/generation/source-body-gap')).sourceBodyGapSchema.safeParse(gap);
      const row = marker.success ? await db.targetVariantAsset.findUnique({ where: { id: marker.data.rowId }, select: { judgeJson: true } }) : null;
      if (!row?.judgeJson || !equal(JSON.parse(row.judgeJson), JSON.parse(input.judgeJson!))) return false;
      const base = marker.success ? await (await import('./source-body-gap')).sourceBodyGapBaseline(db, input.gameId, marker.data) : null;
      if (!marker.success || !base || input.assetId !== undefined && input.assetId !== base.assetId
        || input.variantId !== undefined && input.variantId !== base.variantId) return false;
      return authoredLocalPatchPublicationMatches(db, { ...input, judgeJson: base.previousJudgeJson, assetId: marker.data.baselineAssetId });
    }
    if (input.assetId?.startsWith('ast_bgp_')) return false;
    // A crown tab changes only its own rows (its own verifier checks them): every other authored
    // proof is checked against the authenticated baseline the tab was derived from.
    let claimed: unknown;
    try { claimed = JSON.parse(input.judgeJson ?? "null")?.crownTab; } catch { claimed = undefined; }
    if (claimed !== undefined) {
      const marker = crownTabSchema.safeParse(claimed);
      const base = marker.success ? await (await import("./crown-tab")).crownTabBaseline(db, input.gameId, marker.data) : null;
      if (!marker.success || !base || base.previous?.crownTab !== undefined || input.assetId !== undefined && input.assetId !== base.assetId
        || input.variantId !== undefined && input.variantId !== base.variantId) return false;
      return authoredLocalPatchPublicationMatches(db, Object.assign({}, input, { judgeJson: base.previousJudgeJson, assetId: marker.data.baselineAssetId,
        imageSha256: marker.data.baselineShippingSha256, geometrySha256: marker.data.baselineGeometrySha256 }));
    }
    const placementContext = await resolveLocalPatchBoardsForGame(db, input.gameId, input.sceneVersion);
    let receipt: AuthoredLocalPatchReceipt | null;
    try { receipt = JSON.parse(input.judgeJson ?? "null"); } catch { return !placementContext.release; }
    if (input.assetId !== undefined && input.assetId.startsWith("ast_giza_") !== (receipt?.gizaFootwearReturn !== undefined)) return false;
    const board = placementContext.boards.find(b => b.hides.some(h => h.id === input.hideId)), hide = board?.hides.find(h => h.id === input.hideId);
    const claims = receipt?.compositionVersion === AUTHORED_PATCH_COMPOSITION_VERSION || receipt?.compositionVersion === AUTHORED_RECOVERY_COMPOSITION_VERSION
      || receipt?.authoredReturn !== undefined || receipt?.authoredRecovery !== undefined;
    if (!claims && !hide?.returnRect) return true;
    if (!board || !hide || !authoredLocalPatchReturnMatches(receipt, board, hide, input.sceneVersion, true, placementContext)) return false;
    if (input.assetId?.startsWith('ast_fgr_') && (receipt as Record<string, unknown>)?.sourceFigureReturn === undefined) return false;
    if(input.assetId?.startsWith("ast_crown_")&&receipt?.crownReturn===undefined)return false;
    if(receipt?.crownReturn!==undefined&&!await (await import("./source-crown-pixels")).sourceCrownCompositionMatches(db,input))return false;
    if (input.assetId?.startsWith("ast_prop_") && receipt?.propJoinCorrection === undefined) return false;
    if (receipt?.propJoinCorrection !== undefined && !await (await import("./prop-join-repair")).propJoinPublicationMatches(db,input)) return false;
    if (receipt?.authoredRecovery === undefined && receipt?.gizaFootwearReturn === undefined && !sourceBodyForHide(placementContext,input.hideId)) return true;
    const row = input.variantId ? await db.targetVariantAsset.findUnique({ where: { id: input.variantId }, select: { promptVersion: true } }) : null;
    return !!row && await authoredLocalPatchRecoveryEvidenceMatches(db, { gameId: input.gameId, board, hide, sceneVersion: input.sceneVersion,
      receipt:receipt!, placementContext, promptVersion: row.promptVersion });
  } catch (error) { propagateWriteConflict(error); return false; }
}

/** Only prospective v4 answers carry this attestation in immutable paid bytes.
 * A recovery also attests the exact derived window and paid lineage. */
export function authoredLocalPatchReviewBinding(input: { hideId: string; imageSha256: string;
  geometrySha256: string; identitySha256: string; authoredReturn?: unknown; authoredRecovery?: unknown }): string | undefined {
  if (input.authoredReturn === undefined) {
    if (input.authoredRecovery !== undefined) throw Error("LOCAL_PATCH: recovery has no authored parent");
    return undefined;
  }
  const c = input.authoredReturn as AuthoredLocalPatchReturnContract;
  const canonical = authoredLocalPatchReturnContract({ contentVersion: c?.contentVersion, boardId: c?.boardId, hideId: c?.hideId,
    source: c?.source, crop: c?.crop, child: c?.child, authored: c?.local, ...(c?.sourcePlacement ? { sourcePlacement: c.sourcePlacement } : {}) });
  if (!equal(c, canonical) || input.hideId !== canonical.hideId
    || ![input.imageSha256, input.geometrySha256, input.identitySha256].every(value => /^[a-f0-9]{64}$/.test(value)))
    throw Error("LOCAL_PATCH: authored review candidate binding is invalid");
  const recovery = input.authoredRecovery !== undefined ? readAuthoredLocalPatchRecovery(canonical, input.authoredRecovery) : null;
  return createHash("sha256").update(JSON.stringify({ version: "authored-return-review-binding/v1", hideId: input.hideId,
    imageSha256: input.imageSha256, geometrySha256: input.geometrySha256, identitySha256: input.identitySha256,
    authoredReturn: canonical, ...(recovery ? { authoredRecovery: recovery } : {}) })).digest("hex");
}
