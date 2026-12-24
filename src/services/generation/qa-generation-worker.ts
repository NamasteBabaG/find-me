import { withTrialWriteCoordination } from '@/infra/db/retry-write-conflict';
import { isDeepStrictEqual } from 'node:util';
import { QA_WIZARD_MOCK_STYLE } from '@/domain/generation/qa-wizard-mock';
import { qaTrialOperatorsConfigured } from '@/domain/generation/qa-generation-watch';
import { parseGameConfig, type SpriteRef } from '@/domain/game/config';
import { localPatchBoardForVersion } from '@/domain/scene/local-patch-catalog';
import { spendAllowedFor, verifiedRetryOrder } from '@/domain/spend-policy';
import { selectWithPoolRetry } from '@/infra/db/generation-admission';
import { PrismaWorldBudgetStore } from '@/infra/db/prisma-world-budget-store';
import { env, spendGuard } from '@/lib/env';
import type { Container } from '../container';
import { deliverLocalPatchNotifications } from '../local-patch-notifications';
import { boardWizardWorldId, readBoardWizardBudgetAuthority } from './board-conditioned-wizard';
import { image26EnrollmentOf, image26Selection, image26TrialGameIds, permittedSyntheticSource } from './image26-enrollment';
import { composeLocalPatchGame } from './local-patch-player';
import { scheduledGenerationGames, scheduledRecoveryGames, runScheduledGeneration } from './queue';
import { WORLD_COST_RULE_CEILING_MICRO_USD as cap, worldCeilingMicroUsdOf } from './world-cost-rule';
import { acquireQaWorkerLease, qaWorkerRuntimeStatus, type QaWorkerScope } from './qa-worker-lease';
import { runQaWorkerLoop, superviseQaWorker, type QaWorkerJobs, type WorkerReport } from './qa-worker-loop';
import { qaWorkerCommand } from './qa-worker-gate';
import { watchQaTrial } from './qa-generation-watch';
import { collectSubmittedReviews } from './collect-submitted-reviews';
import { qaSandboxTrafficOpen, qaSandboxTrafficSample } from './qa-sandbox-traffic';
import { QA_TRIAL_CAP_MICRO_USD as groupCap, qaTrialPurchasesOpen, qaTrialStopped,
  qaTrialWalletAudit, withQaTrialAuthority } from './qa-trial-stop';

const demand = (ok: unknown) => { if (!ok) throw Error('QA_WORKER_SCOPE_UNVERIFIED'); };

/** Read only. Count every seat, including withdrawn orders. A deleted world's
 * unavailable ledger cannot silently become fresh budget for a fourth game. */
async function verifyTrial(c: Container, scope: QaWorkerScope) {
  const simulation = scope.mode === 'simulation';
  const ids = simulation ? [] : await image26TrialGameIds(c.db);
  demand(ids.length <= 3 && new Set(ids).size === ids.length && cap === 6_000_000);
  let settled = 0, reserved = 0, unavailable = 0, invalidSelection = 0, conflict = false;
  const usable: string[] = [];
  const store = PrismaWorldBudgetStore.forReadOnlyTransaction(c.db);
  for (const id of ids) {
    const game = await c.db.game.findUnique({ where: { id }, select: { deletedAt: true, status: true,
      styleVersion: true, searchLevel: true, scenes: { select: { sceneSlug: true, sceneVersion: true } },
      jobs: { select: { attempts: true } } } });
    const worldId = boardWizardWorldId(id);
    const ledger = await store.read(worldId);
    let blocked = false;
    if (ledger) {
      const { audit, hold, additionalMicroUsd } = qaTrialWalletAudit(ledger.snapshot);
      demand(audit.worldId === worldId);
      // Count the whole wallet even if this seat cannot accept a new turn
      // or an ordinary collection. Sibling wallets retain their own limits.
      blocked = !!hold;
      if (blocked) conflict = true;
      settled += audit.settledMicroUsd;
      reserved += audit.reservedMicroUsd;
      unavailable += additionalMicroUsd;
    }
    if (!game || game.deletedAt || ['REFUNDED', 'CANCELLED', 'DELETED'].includes(game.status)) {
      if (!ledger) unavailable += cap;
      continue;
    }
    const enrollment = await image26EnrollmentOf(c.db, id);
    const authority = await readBoardWizardBudgetAuthority(c, worldId);
    demand(enrollment && enrollment.trial === env().QA_IMAGE26_TRIAL && authority?.worldId === worldId &&
      authority.capMicroUsd === cap && await worldCeilingMicroUsdOf(c.db, id) === cap);
    // Only isolate mutable order data after the roster, seal, budget and
    // ledger were verified. Never catch a failed financial or database read.
    let selection;
    try { selection = image26Selection(game.scenes, game.searchLevel); } catch { selection = null; }
    if (!selection || game.styleVersion !== 'local-patch-world-v1' ||
        selection.world !== enrollment!.world || selection.level !== enrollment!.level) {
      invalidSelection++;
      if (!ledger) unavailable += cap;
      continue;
    }
    if (!ledger && (game.jobs.some(job => job.attempts > 0) ||
        !['PACKAGE_SELECTED', 'CHECKOUT_PENDING', 'PAYMENT_FAILED', 'PAID'].includes(game.status))) {
      // An interrupted first claim may be between acquiring its job and
      // reserving the identity. Recheck later without blocking other seats.
      unavailable += cap;
      continue;
    }
    if (!blocked) usable.push(id);
  }
  const exceeded = settled + reserved + unavailable > groupCap;
  return { usable, conflict, exceeded, proof: { mode: scope.mode, commit: scope.commit, generationEnabled: env().GENERATION_ENABLED === 'on',
    seats: ids.length, verified: usable.length, invalidSelection,
    worldCapMicroUsd: simulation ? 0 : cap, groupCapMicroUsd: simulation ? 0 : groupCap,
    settledMicroUsd: settled, reservedMicroUsd: reserved, unavailableMicroUsd: unavailable } };
}

export async function trialInspection(c: Container, scope: QaWorkerScope) {
  // The caller may retry a failed read. Never turn a missing authority or
  // failed ledger audit into a smaller list of seats and continue spending.
  try { return await verifyTrial(c, scope); }
  catch { throw Error('QA_WORKER_SCOPE_UNVERIFIED'); }
}

export async function qaWorkerPreflight(c: Container, scope: QaWorkerScope) {
  demand(scope.mode === 'simulation' || qaTrialOperatorsConfigured(env().ALERT_EMAILS));
  const result = await trialInspection(c, scope);
  demand(!result.exceeded);
  return result.proof;
}

// A later read can re-sign the same GAME asset. Compare the asset and all
// geometry against the product's current publication proofs, not the TTL.
function publishedImage(sprite?: SpriteRef) {
  if (sprite?.kind !== 'image') return null;
  const url = sprite.url.split('?')[0];
  return url && /^\/api\/assets\/[^/]+$/.test(url) ? { ...sprite, url } : null;
}

/** The scheduler only offers work. Verify the tester, paid event and current
 * trial again immediately before using the regular scheduled queue entry. */
async function eligible(c: Container, scope: QaWorkerScope, id: string, delivery: boolean) {
  if (scope.mode !== 'simulation') {
    const result = await trialInspection(c, scope);
    if (!result.usable.includes(id) || !delivery && result.exceeded) return false;
  }
  return authorizedSeat(c, scope, id, delivery);
}

export async function authorizedSeat(c: Container, scope: QaWorkerScope, id: string, delivery: boolean) {
  const simulation = scope.mode === 'simulation';
  const g = await c.db.game.findUnique({ where: { id }, select: {
    ownerId: true, paidAt: true, status: true, styleVersion: true, deletedAt: true, searchLevel: true,
    configJson: delivery, owner: { select: { email: true } },
    childProfile: { select: { ownerId: true, deletedAt: true, originalPhotoAssetId: true,
      identityAssetId: true, retainOriginalPhoto: true, ageYears: true } },
    scenes: { select: { sceneSlug: true, sceneVersion: true } },
    orders: { select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true,
      paidAt: true, refundedAt: true, events: { select: { provider: true, providerEventId: true, kind: true } } } },
  } });
  if (!g || !g.owner || g.deletedAt || !g.paidAt || !g.childProfile ||
      g.childProfile.deletedAt || g.childProfile.ownerId !== g.ownerId || !verifiedRetryOrder(g.orders, g.ownerId, 'mock') ||
      !spendAllowedFor(spendGuard(), g.owner.email)) return false;
  if (simulation) return g.styleVersion === QA_WIZARD_MOCK_STYLE && g.childProfile.originalPhotoAssetId;
  const pin = await image26EnrollmentOf(c.db, id);
  if (!pin || pin.trial !== env().QA_IMAGE26_TRIAL || g.styleVersion !== 'local-patch-world-v1') return false;
  const selected = image26Selection(g.scenes, g.searchLevel);
  if (selected.world !== pin.world || selected.level !== pin.level) return false;
  if (g.childProfile.originalPhotoAssetId) {
    const original = await c.db.asset.findFirst({ where: { id: g.childProfile.originalPhotoAssetId, deletedAt: null,
      ownerId: g.ownerId, type: 'ORIGINAL_PHOTO', visibility: 'PRIVATE', status: 'READY' }, select: { storagePath: true } });
    if (!original || !permittedSyntheticSource(await c.storage.get(original.storagePath))) return false;
    if (!delivery) return g.childProfile.originalPhotoAssetId;
  }
  if (!delivery || !g.ownerId || !g.configJson || !['READY', 'DELIVERED'].includes(g.status)) return false;
  if (!g.childProfile.originalPhotoAssetId) {
    const { image26PurgedDelivery } = await import('./image26-delivery');
    if (!await image26PurgedDelivery(c, id, g.ownerId, g.childProfile, pin.version, g.configJson)) return false;
  }
  const config = parseGameConfig(g.configJson);
  const boards = new Set(g.scenes.map(s => s.sceneSlug));
  const complete = config.gameId === id && config.styleVersion === g.styleVersion && config.scenes.length === 9 &&
    config.scenes.every(scene => {
      const board = localPatchBoardForVersion(scene.slug, pin.version);
      const targets = new Set(scene.targets.map(t => t.id));
      return boards.delete(scene.slug) && scene.version === pin.version && scene.targets.length === 3 &&
        board?.hides.length === 3 && board.hides.every(hide => targets.delete(hide.targetId));
    });
  if (!complete) return false;
  // Verify the persisted publication again before retrying a delayed notice.
  // The regular assembler checks current identity, assets, pixels and policy.
  const verified = await composeLocalPatchGame(c, id);
  const assets = new Set<string>();
  return verified.scenes.length === 9 && config.scenes.every(scene => {
    const board = verified.scenes.find(s => s.slug === scene.slug);
    return board?.version === scene.version && board.targets.length === 3 && scene.targets.every(target => {
      const expected = publishedImage(board.targets.find(t => t.id === target.id)?.sprite);
      if (!expected || assets.has(expected.url) || !isDeepStrictEqual(expected, publishedImage(target.sprite))) return false;
      assets.add(expected.url);
      return (['A', 'B'] as const).every(v => isDeepStrictEqual(expected, publishedImage(target.spriteByVariant?.[v])));
    });
  }) && assets.size === 27;
}

export function qaWorkerJobs(c: Container, scope: QaWorkerScope, current: () => Promise<boolean>,
    admitted?: (id: string, source: string) => void, report?: WorkerReport): QaWorkerJobs {
  const simulation = scope.mode === 'simulation';
  const trial = simulation ? undefined : env().QA_IMAGE26_TRIAL;
  const active = async () => !!trial && trial === env().QA_IMAGE26_TRIAL && await current();
  let reportedDrain = false;
  return {
    ...(!trial ? {} : {
      async watch() {
        const result = await watchQaTrial(c, { deadlineAt: Date.now() + 45_000, current: active });
        if (result.failed) throw Error('QA_WATCH_UNCONFIRMED');
      },
      async collect() {
        const deadlineAt = Date.now() + 45_000;
        const { usable: ids } = await trialInspection(c, scope);
        if (!ids.length || !await active()) return;
        const settled = await Promise.allSettled(ids.map(async id => {
          // No job-state or retry-window filter. An already paid GET may be
          // due while this world is parked or its regular turn is running.
          if (typeof await authorizedSeat(c, scope, id, false) !== 'string' || !await active() || Date.now() >= deadlineAt) return;
          await withTrialWriteCoordination(c.databaseUrl, () => collectSubmittedReviews(c, id, { deadlineAt, current: active }));
        }));
        if (settled.some(result => result.status === 'rejected')) throw Error('QA_COLLECTION_INCOMPLETE');
      },
    }),
    async discover() {
      if (trial && !reportedDrain && !await qaSandboxTrafficOpen()) { reportedDrain = true; report?.('traffic-drain'); }
      const inspection = simulation ? null : await trialInspection(c, scope);
      const ids = inspection?.usable ?? (await c.db.game.findMany({ where: { styleVersion: QA_WIZARD_MOCK_STYLE,
        paidAt: { not: null }, deletedAt: null }, select: { id: true } })).map(g => g.id);
      // Record every new HOLD before filtering the purchase lanes. A durable
      // stop never suppresses an owed delivery or independent collection.
      // The traffic gate is in the reservation transaction. These turns
      // also collect, settle and publish assets that are already paid for.
      const scheduled = (!trial || await qaTrialPurchasesOpen(c.db, trial)) && !inspection?.exceeded;
      if (!ids.length) return { generation: [], recovery: [], notices: [], failures: 0 };
      const allowed = new Set(ids);
      if (scheduled && trial) for (const id of ids) {
        if (await qaTrialStopped(c.db, trial, id)) allowed.delete(id);
      }
      const [normal, held, mail] = await Promise.allSettled([
        scheduled && allowed.size ? selectWithPoolRetry(() => scheduledGenerationGames(c), Date.now() + 30_000) : [],
        scheduled && allowed.size ? scheduledRecoveryGames(c) : { games: [], discoveryFailed: 0 },
        c.db.auditLog.findMany({ where: { actorType: 'SYSTEM', entityType: 'Game',
          action: 'local-patch:notification-pending', entityId: { in: ids } }, select: { entityId: true } }),
      ]);
      return {
        generation: normal.status === 'fulfilled' ? normal.value.filter(id => allowed.has(id)) : [],
        recovery: held.status === 'fulfilled' ? held.value.games.filter(id => allowed.has(id)) : [],
        notices: mail.status === 'fulfilled' ? [...new Set(mail.value.map(row => row.entityId))] : [],
        failures: Number(normal.status === 'rejected') + Number(mail.status === 'rejected') +
          (held.status === 'fulfilled' ? held.value.discoveryFailed : 1),
      };
    },
    async run(id, recovery) {
      const source = await eligible(c, scope, id, false);
      if (typeof source !== 'string' || !source || !await current()) return false;
      if (trial && !await qaTrialPurchasesOpen(c.db, trial, id)) return false;
      admitted?.(id, source);
      const work = () => runScheduledGeneration(c, id, 30_000, 270_000, recovery);
      if (!trial) { await work(); return; }
      try { await withTrialWriteCoordination(c.databaseUrl, () => withQaTrialAuthority(trial, current, work)); }
      finally {
        // A terminal job can be saved without throwing. Close its seat
        // before the next scan, regardless of watch or notification health.
        await qaTrialPurchasesOpen(c.db, trial);
      }
    },
    async deliver(id) {
      if (!await eligible(c, scope, id, true) || !await current()) return false;
      const send = () => deliverLocalPatchNotifications(c, id, { deadlineAt: Date.now() + 20_000 });
      const outcome = trial ? await withTrialWriteCoordination(c.databaseUrl, send) : await send();
      if (outcome.failed) throw Error('QA_WORKER_NOTIFICATION_UNCONFIRMED');
      if (!outcome.sent) return false;
    },
  };
}

export async function startQaGenerationWorker(args: readonly string[], signal: AbortSignal, report: WorkerReport) {
  const command = await qaWorkerCommand(args);
  if (!command || signal.aborted) return { kind: 'refused' } as const;
  if (command.mode === 'authorized-qa') {
    const meter = await qaSandboxTrafficSample();
    if (!meter || command.action === 'preflight' && meter.draining) return { kind: 'refused' } as const;
  }
  const { getContainer } = await import('../container');
  const c = getContainer(), scope = { mode: command.mode, commit: command.commit };
  try {
    demand(c.databaseUrl === env().DATABASE_URL && c.payment.id === 'mock' && c.storage.id === 'db' &&
      c.avatars.id === env().GENERATION_PROVIDER && c.email.id === env().EMAIL_PROVIDER && !c.deliverWithProblems);
    if (command.action === 'preflight') {
      const proof = await qaWorkerPreflight(c, scope);
      const runtime = await qaWorkerRuntimeStatus(c, scope);
      if (scope.mode === 'authorized-qa') demand((await qaSandboxTrafficSample())?.draining === false);
      return { kind: 'preflight', proof, ...runtime } as const;
    }
    const trial = env().QA_IMAGE26_TRIAL;
    const kind = await superviseQaWorker(async () => {
      const checked = await qaWorkerCommand(args);
      if (checked?.action !== 'run' || checked.mode !== scope.mode || checked.commit !== scope.commit ||
          env().QA_IMAGE26_TRIAL !== trial) return 'refused';
      if (scope.mode === 'authorized-qa' && !await qaSandboxTrafficSample()) return 'unavailable';
      // Missing recipients block a new trial and new checkouts. A restarted
      // worker must still collect, serve and notify orders already admitted.
      // A restart with an audited conflict can still monitor and collect
      // submitted replies on other seats. Discovery and each actual turn
      // require a fresh, successful full-group admission before dispatch.
      const { proof, conflict, exceeded } = await trialInspection(c, scope);
      if (conflict || exceeded) report('scope-unverified');
      if (scope.mode !== 'simulation' && !proof.seats && !qaTrialOperatorsConfigured(env().ALERT_EMAILS)) return 'refused';
      if (signal.aborted) return 'stopped';
      const ownership = await acquireQaWorkerLease(c, scope);
      if (!ownership) return 'standby';
      const jobs = qaWorkerJobs(c, scope, async () => !signal.aborted && await ownership.current() && !signal.aborted,
        ownership.admitted, report);
      // A stale scheduler withdraws its own readiness and drains. An
      // in-flight send on a lost lease stops its game at the final fence.
      // The successor can still serve independently authorized siblings.
      return runQaWorkerLoop(jobs, ownership, signal, report);
    }, signal, report);
    return { kind };
  } finally { await c.db.$disconnect(); }
}
