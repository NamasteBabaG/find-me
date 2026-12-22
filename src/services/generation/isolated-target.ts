import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { primaryImageDigest } from './pinned-image-request';
import { isQaPlacementSet, registeredPrimary, registeredSpares } from '../../../content/detectives/spare-release';
import { canChooseSpare } from '../../domain/generation/spare-choice';
import { SUNBURST_IMAGE_RESERVE_MICRO_USD } from '../../domain/generation/sunburst-painter';
import { retainedPayloadDigest } from '../../domain/generation/retained-purchase';
import { sameChargeEvidence, type WorldBudgetSnapshot, type WorldReservationInput } from '../../domain/generation/world-budget';
import { authoredRecoveryContextSchema } from '../../domain/scene/local-patch-authored-recovery';
import { localPatchHideForVersion } from '../../domain/scene/local-patch-family-hide';
import { interruptedLocalPatchImageRequest } from '../../domain/scene/local-patch-image-request';
import { SUBJECT_V2_REPAIR_CYCLES } from '../../domain/scene/local-patch-progress';
import { SELF_REPAIR_VERSION, selfRepairDecisionSchema } from '../../domain/scene/local-patch-self-repair';
import { PrismaRetainedPurchaseStore } from '../../infra/db/prisma-retained-purchase-store';
import { CURRENT_JUDGE_PRICING_VERSION, judgeCharge } from '../../infra/generation/judge';
import { backgroundRoundOfKey } from './continuity-background';
import { image26EnrollmentOf } from './image26-enrollment';
import { isTheModelWeAsked } from './local-patch-judge';
import { singleMediumReviewPolicyOf } from './single-medium-policy';
import { detectiveFamilyV2Of } from './source-family-scope';
import { boardSpareReleasesOf } from "./board-spare-release";
import { spareSceneVersion } from "../../domain/scene/spare-placement";
import { readSpareChoice } from './spare-choice';

type Reader = Prisma.TransactionClient;
type Target = { hideId: string; variantId: string; imageSha256: string };
const digest = /^[a-f0-9]{64}$/;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const worldSuffix = ':board-wizard';
const diagnosisReserve = 250_000;

function paidSource(snapshot: WorldBudgetSnapshot, key: string) {
  const source = snapshot.requests.find(r => r.requestKey === key);
  return source?.scope === 'image' && source.state === 'settled' && source.origin === 'reserved' &&
    !source.conflicts.length && !source.unknownReasons.length && digest.test(source.operationFingerprint) &&
    source.evidence.amountMicroUsd > 0 && source.evidence.amountMicroUsd <= source.reserveMicroUsd;
}

async function inventoried(db: Reader, gameId: string, requestKey: string) {
  const id = 'aud_lpsr_' + hash([gameId, requestKey]).slice(0, 28);
  const log = await db.auditLog.findUnique({ where: { id } });
  return log?.entityType === 'Game' && log.entityId === gameId && log.actorType === 'SYSTEM' &&
    log.actorId === null && log.action === 'local-patch:automatic-recovery-request' &&
    log.metaJson === JSON.stringify({ version: SELF_REPAIR_VERSION, requestKey });
}

async function paidRedraw(db: Reader, snapshot: WorldBudgetSnapshot, key: string, judgeJson: string, version: 12 | 13) {
  const { savedApplyingRepairOf, SELF_REPAIR_SETTINGS } = await import('./local-patch-self-repair');
  const state = savedApplyingRepairOf(judgeJson);
  const bill = snapshot.requests.find(r => r.requestKey === key);
  if (state?.decision?.action !== 'redraw-with-new-placement' ||
      !state.sourceKeys.includes(state.decision.sourceKey) || state.imageCostCents !== 0 ||
      bill?.state !== 'settled' || bill.origin !== 'reserved' || bill.scope !== 'judge' ||
      bill.reserveMicroUsd !== diagnosisReserve || bill.conflicts.length || bill.unknownReasons.length ||
      !digest.test(bill.operationFingerprint) || bill.evidence.amountMicroUsd <= 0 ||
      bill.evidence.amountMicroUsd > bill.reserveMicroUsd || bill.evidence.amountMicroUsd / 10_000 !== state.diagnosisCostCents ||
      bill.evidence.costBasis !== 'conservative-upper-estimate' || bill.evidence.providerNamespace !== 'openai:find-me-existing' ||
      !isTheModelWeAsked(bill.evidence.model, SELF_REPAIR_SETTINGS.model)) return false;
  const kept = await new PrismaRetainedPurchaseStore(db).original(snapshot.worldId, key);
  if (!kept?.evidence || kept.unknownReason !== null || kept.scope !== 'judge' ||
      kept.operationFingerprint !== bill.operationFingerprint || !sameChargeEvidence(kept.evidence, bill.evidence) ||
      retainedPayloadDigest(kept.bytes) !== kept.payloadSha256) return false;
  try {
    const reply = JSON.parse(kept.bytes.toString());
    if (!kept.bytes.equals(Buffer.from(JSON.stringify(reply))) || reply.finishReason !== 'stop' ||
        reply.wireFault !== null || reply.costUnknown !== false || typeof reply.raw !== 'string' ||
        reply.requestId !== bill.evidence.providerRequestId || reply.model !== bill.evidence.model ||
        !isDeepStrictEqual(reply.usage, bill.evidence.rawUsage) || hash(reply.usage) !== bill.evidence.usageId ||
        !isDeepStrictEqual(reply.authoredRecoveryContext, state.authoredContext) ||
        !isDeepStrictEqual(selfRepairDecisionSchema.parse(JSON.parse(reply.raw)), state.decision)) return false;
    const auth = state.authoredDiagnosis;
    if (version === 13 || auth || state.authoredContext) {
      if (!state.authoredContext || auth?.requestKey !== key || auth.operationFingerprint !== bill.operationFingerprint ||
          auth.rawSha256 !== retainedPayloadDigest(Buffer.from(reply.raw))) return false;
    }
    const charge = judgeCharge(reply.model, reply.usage, CURRENT_JUDGE_PRICING_VERSION);
    return !charge.costUnknown && Math.ceil(charge.costCents * 10_000) === bill.evidence.amountMicroUsd;
  } catch { return false; }
}

/** Read-only disjointness proof, never a grant. The caller has verified the trial
 * and the original holds. Run both before reservation and under the claim fence.
 * Only the exact same pending key may already exist at that second check. */
export async function isolatedTarget(db: Reader, snapshot: WorldBudgetSnapshot, next: WorldReservationInput): Promise<Target | null> {
  if (!snapshot.worldId.endsWith(worldSuffix) || !digest.test(next.operationFingerprint)) return null;
  const gameId = snapshot.worldId.slice(0, -worldSuffix.length), key = next.requestKey;
  const previous = snapshot.requests.filter(r => r.requestKey === key);
  if (!gameId || previous.length > 1 || previous.some(r => r.state !== 'pending' || r.origin !== 'reserved' ||
      r.scope !== next.scope || r.reserveMicroUsd !== next.reserveMicroUsd ||
      r.operationFingerprint !== next.operationFingerprint || r.conflicts.length || r.unknownReasons.length)) return null;
  const diagnosis = next.scope === 'judge' && /^self-repair:([a-z0-9-]+):diagnosis:([1-9]\d*)$/.exec(key);
  if (next.scope === 'judge' && !diagnosis) {
    const round = await backgroundRoundOfKey(db, gameId, snapshot.worldId, key);
    if (!round || round.claimAt !== null || round.submitted || round.terminal || round.cancelAt !== null) return null;
    const { intent } = round;
    if (!key.endsWith(':' + next.operationFingerprint) || intent.fingerprint !== next.operationFingerprint ||
        intent.reserveMicroUsd !== next.reserveMicroUsd ||
        intent.requestKey !== key || intent.worldId !== snapshot.worldId || intent.gameId !== gameId ||
        !intent.binding?.hideId || !intent.binding.variantId || !digest.test(intent.binding.imageSha256)) return null;
    const { hideId, variantId, imageSha256 } = intent.binding;
    return { hideId, variantId, imageSha256 };
  }
  if (diagnosis ? next.reserveMicroUsd !== diagnosisReserve :
      next.scope !== 'image' || next.reserveMicroUsd !== SUNBURST_IMAGE_RESERVE_MICRO_USD) return null;
  const releaseDigest = await primaryImageDigest(db, gameId, key.startsWith('self-repair:') ? key.split(':')[1]! : key.split(':')[0]!);
  const regular = interruptedLocalPatchImageRequest(key, releaseDigest);
  const redraw = /^([a-z0-9-]+):([^:]+):self-repair:([1-9]\d*)$/.exec(key);
  const spare = /^([a-z0-9-]+):([^:]+):render:3$/.exec(key);
  const hideId = regular?.hide.id ?? (diagnosis || redraw || spare)?.[1];
  if (!hideId) return null;
  const pin = await image26EnrollmentOf(db, gameId);
  if (!pin?.structuredReview || pin.gameId !== gameId) return null;
  const placement = localPatchHideForVersion(hideId, pin.version);
  if (!placement) return null;
  const { board } = placement;
  const primary = releaseDigest && registeredPrimary(releaseDigest)?.profile;
  const hide = primary && primary.hideId === hideId ? { id: hideId, targetId: primary.targetId, ...primary.replacement } : placement.hide;
  const row = await db.targetVariantAsset.findFirst({ where: { variant: 'A', provider: 'local-patch', targetInstance: {
    targetId: hide.targetId, gameScene: { gameId, sceneSlug: board.board, sceneVersion: pin.version } } } });
  if (!row) return null;
  const target = { hideId, variantId: row.id, imageSha256: '' };
  if (regular) return (regular.sceneVersion ?? 12) === pin.version && row.status === 'PENDING' &&
    row.attempts === regular.attempt && regular.hide.pose === hide.pose ? target : null;
  if (!row.judgeJson) return null;
  let j;
  try { j = JSON.parse(row.judgeJson); } catch { return null; }
  if (j?.hide !== hideId || !digest.test(j.judgedSha256)) return null;
  target.imageSha256 = j.judgedSha256;
  // A primary gets the ordinary render policy. A third attempt is never a spare grant here.
  if (spare && primary) return null;
  if (spare) {
    if (row.status !== 'PENDING' || row.attempts !== 3 || !digest.test(j.spareChoiceSha256)) return null;
    const matches = ({ profile: p }: { profile: import("../../domain/scene/spare-placement").SpareProfile }) =>
      p.hideId === hideId && p.boardId === board.board && p.targetId === hide.targetId &&
      p.replacement.pose === spare[2] && spareSceneVersion(p) === pin.version;
    let release = (await boardSpareReleasesOf(db, gameId)).find(matches);
    if (!release && pin.version === 13 && pin.world === 'journey' && pin.level === 'detectives') {
      const family = await detectiveFamilyV2Of(db, gameId);
      if (family.worldSlug === pin.world && isQaPlacementSet(family.sparePlacementSha256))
        release = registeredSpares(family.sparePlacementSha256).find(matches);
    }
    if (!release) return null;
    const choice = await readSpareChoice(db, gameId, release);
    if (!choice || choice.requestKey !== key || choice.choiceSha256 !== j.spareChoiceSha256 ||
        choice.second.rowId !== row.id || choice.second.imageSha256 !== j.judgedSha256 ||
        choice.second.identitySha256 !== (await singleMediumReviewPolicyOf(db, gameId))?.identitySha256 ||
        [choice.first, choice.second].some(f => f.renderRequestKey !== [hideId, hide.pose, 'render', f.attempt].join(':') ||
          f.reviewRequestKey !== 'self-repair:board:' + board.board + ':' + f.reviewFingerprint) ||
        !canChooseSpare(choice.first, choice.second, snapshot.requests.filter(r => r.requestKey !== key), choice.pairPolicy)) return null;
    return target;
  }
  const cycle = Number(diagnosis ? diagnosis[2] : redraw?.[3]);
  const state = j.selfRepair;
  if (row.status !== 'FAILED' || row.attempts < 1 || row.attempts > 3 || j.spareChoiceSha256 !== undefined ||
      !Number.isSafeInteger(cycle) || cycle > SUBJECT_V2_REPAIR_CYCLES || state?.version !== SELF_REPAIR_VERSION ||
      state.cycle !== cycle || state.subjectV2Cycles !== cycle || !digest.test(state.contextSha256) ||
      (pin.version === 13 || state.authoredContext !== undefined) && !authoredRecoveryContextSchema.safeParse(state.authoredContext).success ||
      !Array.isArray(state.sourceKeys) || !state.sourceKeys.length || state.sourceKeys.some((source: string) => {
        if (typeof source !== 'string' || !paidSource(snapshot, source)) return true;
        const original = interruptedLocalPatchImageRequest(source, releaseDigest);
        if (original?.hide.id === hideId && original.attempt <= row.attempts) return false;
        if (row.attempts === 3 && source === hideId + ':' + hide.pose + ':render:3') return false;
        return !Array.from({ length: cycle - 1 }, (_, i) => hideId + ':' + hide.pose + ':self-repair:' + (i + 1)).includes(source);
      }) || !await inventoried(db, gameId, key)) return null;
  if (diagnosis) return state.phase === 'diagnosing' && state.decision === null && state.authoredDiagnosis === undefined &&
    state.diagnosisCostCents === 0 && state.imageCostCents === 0 ? target : null;
  const diagnosisKey = 'self-repair:' + hideId + ':diagnosis:' + cycle;
  if (redraw?.[2] !== hide.pose ||
      !await inventoried(db, gameId, diagnosisKey) || !await paidRedraw(db, snapshot, diagnosisKey, row.judgeJson, pin.version)) return null;
  return target;
}
