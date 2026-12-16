import type { Prisma } from '@prisma/client';
import { kingdomGenerationWindows, KINGDOM_GENERATION_WINDOWS_SHA256,
  KINGDOM_GENERATION_WINDOWS_V2_SHA256 } from '../../../content/detectives/retained-window-v1';
import { KINGDOM_DETECTIVE_SOURCE_PLACEMENT_RELEASE_SHA256 } from '../../../content/detectives/kingdom/source-placement-release';
import { KINGDOM_FALLBACK_PLACEMENT_SHA256 } from '../../../content/detectives/kingdom/fallback-placement-v1';
import { sourcePlacementSha256 } from '../../domain/scene/source-placement-release';
import { env } from '../../lib/env';
import { engineEnvironment, engineLaunched } from '../../lib/engine-env';
import { KINGDOM_COMPACT_REVIEW, KINGDOM_FLEX_OVERLOAD_COOLDOWN_MS, KINGDOM_PLAYABILITY_REVIEW, KINGDOM_GAMEPLAY_NEIGHBOR_REVIEW } from '../../domain/generation/kingdom-generation';
import { LOCAL_PATCH_SUNBURST_PAINTER, localPatchPainterRelease } from './painter-release';
import { BOARD_WIZARD_CAP_MICRO_USD, type BoardWizardBudgetCeiling } from './board-wizard-budget';
import { isIsolatedParallelPilotWorld } from './parallel-hide-release';

export const KINGDOM_GENERATION_RELEASE = 'kingdom-generation/v1';
export const KINGDOM_GENERATION_V2 = 'kingdom-generation/v2';
const KINGDOM_GENERATION_V3 = 'kingdom-generation/v3';
const KINGDOM_GENERATION_V4 = 'kingdom-generation/v4';
const KINGDOM_GENERATION_V5 = 'kingdom-generation/v5';
export const KINGDOM_GENERATION_V6 = 'kingdom-generation/v6';
/** kingdom-generation/v6 (Guy, 2026-11-19): about $4 is the target and is never a stop; above $5 the
 * service is told once and the world keeps going; $7 is the hard ceiling, where the world closes and the
 * order is refunded. Every UNKNOWN still counts in full; nothing is released on silence. */
export const KINGDOM_V6_CEILING_MICRO_USD = 7_000_000;
export const KINGDOM_V6_ALERT_MICRO_USD = 5_000_000;
export const KINGDOM_V6_TARGET_MICRO_USD = 4_000_000;
/** kingdom-generation/v7 (Guy, 2026-11-20): the same $4 target and $5 alert, a $6 ceiling, and at the ceiling the
 * world STOPS and the service is told, with no automatic refund: a person tries to save it first. Every v6 recovery
 * applies. v6 is unchanged for the worlds pinned to it. */
export const KINGDOM_GENERATION_V7 = 'kingdom-generation/v7';
export const KINGDOM_GENERATION_V8 = 'kingdom-generation/v8';
export const KINGDOM_GENERATION_V9 = 'kingdom-generation/v9';
export const KINGDOM_V7_CEILING_MICRO_USD = 6_000_000;
const KINGDOM_QUALIFICATION_CAP_MICRO_USD = 4_000_000;
const KINGDOM_GENERATION_POLICY = Object.freeze({
  version: KINGDOM_GENERATION_RELEASE, world: 'kingdom', prospectiveOnly: true,
  windowsSha256: KINGDOM_GENERATION_WINDOWS_SHA256,
  flexOverloadCooldownMs: KINGDOM_FLEX_OVERLOAD_COOLDOWN_MS, paintAhead: 1,
  worldCapMicroUsd: 4_000_000, automaticBudgetExtension: false, includesUnknownReservations: true,
} as const);
const KINGDOM_GENERATION_POLICY_V2 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY, version: KINGDOM_GENERATION_V2,
  windowsSha256: KINGDOM_GENERATION_WINDOWS_V2_SHA256, stopFlexAfterOverload: true,
} as const);
const KINGDOM_GENERATION_POLICY_V3 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY_V2, version: KINGDOM_GENERATION_V3,
  initialTier: 'default', reviewEvidence: KINGDOM_COMPACT_REVIEW,
} as const);
const KINGDOM_GENERATION_POLICY_V4 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY_V3, version: KINGDOM_GENERATION_V4, reviewEvidence: KINGDOM_PLAYABILITY_REVIEW,
} as const);
const KINGDOM_GENERATION_POLICY_V5 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY_V4, version: KINGDOM_GENERATION_V5, reviewEvidence: KINGDOM_GAMEPLAY_NEIGHBOR_REVIEW,
} as const);
const KINGDOM_GENERATION_POLICY_V6 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY_V5, version: KINGDOM_GENERATION_V6, worldCapMicroUsd: KINGDOM_V6_CEILING_MICRO_USD,
  alertAboveMicroUsd: KINGDOM_V6_ALERT_MICRO_USD, targetMicroUsd: KINGDOM_V6_TARGET_MICRO_USD, ceilingOutcome: 'refund',
} as const);
const KINGDOM_GENERATION_POLICY_V7 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY_V6, version: KINGDOM_GENERATION_V7, worldCapMicroUsd: KINGDOM_V7_CEILING_MICRO_USD, ceilingOutcome: 'hold',
} as const);
const KINGDOM_GENERATION_POLICY_V8 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY_V7, version: KINGDOM_GENERATION_V8, fallbackPlacementSha256: KINGDOM_FALLBACK_PLACEMENT_SHA256,
} as const);
const KINGDOM_GENERATION_POLICY_V9 = Object.freeze({
  ...KINGDOM_GENERATION_POLICY_V8, version: KINGDOM_GENERATION_V9, worldCapMicroUsd: KINGDOM_QUALIFICATION_CAP_MICRO_USD,
  alertAboveMicroUsd: KINGDOM_QUALIFICATION_CAP_MICRO_USD,
} as const);
const kingdomPolicies = {
  v1: KINGDOM_GENERATION_POLICY, v2: KINGDOM_GENERATION_POLICY_V2,
  v3: KINGDOM_GENERATION_POLICY_V3, v4: KINGDOM_GENERATION_POLICY_V4, v5: KINGDOM_GENERATION_POLICY_V5,
  v6: KINGDOM_GENERATION_POLICY_V6, v7: KINGDOM_GENERATION_POLICY_V7, v8: KINGDOM_GENERATION_POLICY_V8,
};
export function newKingdomGenerationPolicy(gameId?: string) {
  const settings = env();
  if (gameId && settings.APP_ENV === 'qa' && settings.PAYMENT_PROVIDER === 'mock' && gameId === settings.KINGDOM_QA_FOUR_DOLLAR_GAME_ID)
    return KINGDOM_GENERATION_POLICY_V9;
  return kingdomPolicies[settings.KINGDOM_GENERATION_RELEASE] ?? KINGDOM_GENERATION_POLICY;
}
const id = (gameId: string) => 'aud_kingdom_generation_' + gameId;
type Reader = Pick<Prisma.TransactionClient, 'auditLog'>;

async function receipt(db: Reader, gameId: string, policy: ReturnType<typeof newKingdomGenerationPolicy>) {
  kingdomGenerationWindows(policy.windowsSha256);
  const family = await db.auditLog.findUnique({ where: { id: 'aud_source_family_' + gameId } });
  const saved: { gameId?: string; worldSlug?: string; familyId?: string; manifestSha256?: string } | null =
    JSON.parse(family?.metaJson ?? 'null');
  if (family?.action !== 'generation:source-family-policy' || family.actorType !== 'SYSTEM' || family.actorId !== null
    || family.entityType !== 'Game' || family.entityId !== gameId || saved?.gameId !== gameId
    || saved.familyId !== 'kingdom-detectives/v1' || saved.worldSlug !== 'kingdom'
    || saved.manifestSha256 !== KINGDOM_DETECTIVE_SOURCE_PLACEMENT_RELEASE_SHA256
    || await localPatchPainterRelease(db, gameId) !== LOCAL_PATCH_SUNBURST_PAINTER)
    throw Error('KINGDOM_GENERATION: original Kingdom and Sunburst pins required');
  return {
    version: policy.version, gameId, worldId: gameId + ':board-wizard',
    sourceFamilySha256: sourcePlacementSha256(family.metaJson),
    windowsSha256: policy.windowsSha256,
    flexOverloadCooldownMs: policy.flexOverloadCooldownMs, paintAhead: policy.paintAhead,
    worldCapMicroUsd: policy.worldCapMicroUsd, automaticBudgetExtension: policy.automaticBudgetExtension,
    ...('stopFlexAfterOverload' in policy ? { stopFlexAfterOverload: policy.stopFlexAfterOverload } : {}),
    ...('reviewEvidence' in policy ? { initialTier: policy.initialTier, reviewEvidence: policy.reviewEvidence } : {}),
    // v6 only: older receipts keep their exact bytes.
    ...('alertAboveMicroUsd' in policy ? { alertAboveMicroUsd: policy.alertAboveMicroUsd, targetMicroUsd: policy.targetMicroUsd,
      ceilingOutcome: policy.ceilingOutcome } : {}),
    ...('fallbackPlacementSha256' in policy ? { fallbackPlacementSha256: policy.fallbackPlacementSha256 } : {}),
  };
}

/** The v6 recoveries (kingdom-unreadable-recovery/v1, kingdom-rate-limit-recovery/v1, kingdom-image-interruption/v1,
 * the orphan closer) apply from v6; every older pin keeps its historical park. */
export async function kingdomV6RecoveryOf(db: Reader, gameId: string): Promise<boolean> {
  const version = (await kingdomGenerationReleaseOf(db, gameId))?.version;
  return version === KINGDOM_GENERATION_V6 || version === KINGDOM_GENERATION_V7
    || version === KINGDOM_GENERATION_V8 || version === KINGDOM_GENERATION_V9;
}

/** The cost thresholds of a v6 (refund at $7) or v7 (stop and hold at $6) world, or null for every older pin. */
export async function kingdomCostPolicyOf(db: Reader, gameId: string) {
  const pin = await kingdomGenerationReleaseOf(db, gameId);
  if (!pin || typeof pin.alertAboveMicroUsd !== 'number' || typeof pin.targetMicroUsd !== 'number') return null;
  const outcome = pin.version === KINGDOM_GENERATION_V6 && pin.ceilingOutcome === 'refund' && pin.worldCapMicroUsd === KINGDOM_V6_CEILING_MICRO_USD ? 'refund' as const
    : pin.ceilingOutcome === 'hold' && (
      (pin.version === KINGDOM_GENERATION_V7 || pin.version === KINGDOM_GENERATION_V8) && pin.worldCapMicroUsd === KINGDOM_V7_CEILING_MICRO_USD
      || pin.version === KINGDOM_GENERATION_V9 && pin.worldCapMicroUsd === KINGDOM_QUALIFICATION_CAP_MICRO_USD) ? 'hold' as const : null;
  if (!outcome) return null;
  return { version: pin.version, ceilingMicroUsd: pin.worldCapMicroUsd, alertAboveMicroUsd: pin.alertAboveMicroUsd, targetMicroUsd: pin.targetMicroUsd,
    ceilingOutcome: outcome };
}

/** Effective ceiling of a Kingdom world with a cost policy or a pilot enrollment. */
export async function kingdomCeilingMicroUsdOf(db: Reader, gameId: string): Promise<number | null> {
  const policy = await kingdomCostPolicyOf(db, gameId);
  if (await isIsolatedParallelPilotWorld(db, gameId)) return BOARD_WIZARD_CAP_MICRO_USD;
  return policy?.ceilingMicroUsd ?? null;
}

/** Checkout calls this only within its new family seal, before the order or any paid work. */
export async function pinKingdomGenerationRelease(tx: Prisma.TransactionClient, gameId: string) {
  const sunburst = await localPatchPainterRelease(tx, gameId) === LOCAL_PATCH_SUNBURST_PAINTER;
  // engine-launch/v1: a launched production never sells a Kingdom world without its money rule. QA's historical
  // silent skip (an older painter keeps the four-dollar park) would leave it on the generic ceiling, so it refuses.
  if (engineLaunched()) {
    if (!sunburst) throw Error('KINGDOM_GENERATION: the launched engine seals Kingdom only with its Sunburst painter');
  } else if (env().APP_ENV !== 'qa' || !sunburst) return;
  const value = await receipt(tx, gameId, newKingdomGenerationPolicy(gameId));
  await tx.auditLog.create({ data: {
    id: id(gameId), actorType: 'SYSTEM', action: 'generation:' + value.version, entityType: 'Game', entityId: gameId, metaJson: JSON.stringify(value),
  } });
}

export async function kingdomGenerationReleaseOf(db: Reader, gameId: string) {
  const row = await db.auditLog.findUnique({ where: { id: id(gameId) } });
  if (!row) return null;
  const policy = [...Object.values(kingdomPolicies), KINGDOM_GENERATION_POLICY_V9].find(candidate => row.action === 'generation:' + candidate.version);
  if (!policy) throw Error('KINGDOM_GENERATION: invalid or changed release pin');
  const value = await receipt(db, gameId, policy);
  if (row.actorType !== 'SYSTEM' || row.actorId !== null || row.action !== 'generation:' + value.version || row.entityType !== 'Game'
    || row.entityId !== gameId || row.metaJson !== JSON.stringify(value))
    throw Error('KINGDOM_GENERATION: invalid or changed release pin');
  return value;
}

/** The prospective receipt is a ceiling (QA or the launched engine); historical completion grants are resolved separately. */
export async function readKingdomGenerationBudget(db: Reader, worldId: string): Promise<BoardWizardBudgetCeiling | null> {
  const suffix = ':board-wizard';
  if (!engineEnvironment() || !worldId.endsWith(suffix)) return null;
  const gameId = worldId.slice(0, -suffix.length);
  const pin = await kingdomGenerationReleaseOf(db, gameId);
  if (await isIsolatedParallelPilotWorld(db, gameId)) return null;
  return pin ? { worldId, capMicroUsd: pin.worldCapMicroUsd, authorizationSha256: sourcePlacementSha256(pin) } : null;
}
