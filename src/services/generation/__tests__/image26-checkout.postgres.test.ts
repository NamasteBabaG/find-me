import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DETECTIVES_OPERATIONAL_RELEASE } from '@/domain/generation/detectives-operational-policy';
import { IMAGE26 } from '@/domain/generation/planner/image26';
import { WorldBudget } from '@/domain/generation/world-budget';
import { PrismaWorldBudgetStore } from '@/infra/db/prisma-world-budget-store';
import { CasWorldBudgetRepository } from '@/infra/db/world-budget-repository';
import { DbStorage } from '@/infra/storage/db';
import { readWorkerFileBlob, withWorkerFileBlobs, type FileBlobReadClient } from '@/infra/db/worker-file-blobs';
import type { Container } from '../../container';
import { boardsOfWorlds } from '../../world-catalog.service';
import { pinIdentitySourceRelease } from '../identity-source-release';
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from '../lean-release';
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from '../painter-release';
import { pinDetectiveSourceScope, sealDetectiveSourceFamily } from '../source-family-scope';
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from '../visual-review-release';
import { pinWorldCostRule, WORLD_COST_RULE } from '../world-cost-rule';
import { image26EnrollmentOf, image26TrialGameIds, Image26TrialFull, retryImage26Checkout, sealImage26 } from '../image26-enrollment';
import { dailyGenerationSpend } from '../daily-generation-spend';
import { localPatchImageCapacity, nextFundedImageCapacity, pendingImageCapacity, providerImageCapacitySince } from '../local-patch-image-capacity';
import { claimProductionWorkerTurn, releaseProductionWorkerTurn, PRODUCTION_WORKER_TURNS } from '../worker-turn-limit';
import { bill, seedApprovedGame } from './local-patch-fixtures';

// Opt-in disposable PostgreSQL test. A fresh schema and a distinct Prisma
// client directory let this run beside the photo-lock suite in the same DB.
const database = process.env.FINDME_PG_LOCK_URL;
const trial = 'synthetictrialpg26';
const source = Buffer.from('synthetic checkout contention');
vi.mock('@/lib/env', () => ({
  env: () => ({ APP_ENV: 'qa', GENERATION_ENABLED: 'on', QA_AUTO_APPROVE: 'false',
    QA_DELIVER_WITH_PROBLEMS: 'false', PAYMENT_PROVIDER: 'mock', QA_WIZARD_MOCK: 'off',
    LOCAL_PATCH_PAINTER: 'sunburst-v1', LOCAL_PATCH_PROMPT_RELEASE: 'v19', LOCAL_PATCH_IDENTITY_SOURCE: 'full-source-v1',
    GENERATION_PROVIDER: 'openai', GENERATION_MODEL: IMAGE26, GENERATION_QUALITY: 'medium', KINGDOM_GENERATION_RELEASE: 'v8',
    ALERT_EMAILS: 'ops@example.invalid', QA_IMAGE26_TRIAL: trial, QA_IMAGE26_SYNTHETIC_SHA256: createHash('sha256').update(source).digest('hex') }),
  flag: () => false, adminEmails: () => [], spendGuard: () => ({ appEnv: 'qa', realGeneration: true, testers: [] }),
}));

describe.skipIf(!database)('IMAGE26 checkout seat contention on disposable PostgreSQL', () => {
  const suffix = randomBytes(8).toString('hex');
  const schema = 'findme_image26_' + suffix;
  const clients: PrismaClient[] = [];
  let setup: PrismaClient | undefined;
  const denied = vi.fn(async () => { throw Error('No provider calls in checkout contention tests'); });

  beforeAll(async () => {
    vi.stubGlobal('fetch', denied);
    if (!database || !URL.canParse(database)) throw Error('Disposable PostgreSQL URL required');
    const local = new URL(database);
    if (!['postgresql:', 'postgres:'].includes(local.protocol) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(local.hostname)) throw Error('Local PostgreSQL only');
    // Discard all user-supplied connection options, including host overrides.
    local.search = '';
    local.hash = '';
    local.searchParams.set('schema', schema);
    local.searchParams.set('connection_limit', '1');
    local.searchParams.set('pool_timeout', '12');
    const dir = path.resolve('node_modules', '.prisma-pg-image26-' + suffix);
    const schemaFile = path.join(dir, 'schema.prisma'), index = path.join(dir, 'client', 'index.js');
    mkdirSync(dir);
    writeFileSync(schemaFile, readFileSync(path.join('prisma', 'schema.prisma'), 'utf8')
      .replace(/generator client \{[^}]*\}/, 'generator client {\n  provider = "prisma-client-js"\n  output = "./client"\n}')
      .replace(/provider\s*=\s*"sqlite"/, 'provider = "postgresql"')
      .replace('env("DATABASE_URL")', 'env("FINDME_IMAGE26_PG_SCHEMA_URL")'));
    function prisma(...args: string[]) {
      try {
        execFileSync(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), ...args, '--schema', schemaFile],
          { stdio: 'pipe', env: { ...process.env, FINDME_IMAGE26_PG_SCHEMA_URL: local.toString(),
            CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1', PRISMA_GENERATE_SKIP_AUTOINSTALL: '1' } });
      } catch { throw Error('Isolated PostgreSQL Prisma setup failed during ' + args[0]); }
    }
    prisma('generate');
    writeFileSync(index, readFileSync(index, 'utf8').replaceAll("require('./runtime/library.js')", "require('@prisma/client/runtime/library.js')"));
    const Client = (createRequire(index)(index) as { PrismaClient: new (options: object) => PrismaClient }).PrismaClient;
    setup = new Client({ datasources: { db: { url: local.toString() } } });
    prisma('db', 'push', '--skip-generate');
    local.searchParams.set('pgbouncer', 'true');
    for (let i = 0; i < 4; i++) clients.push(new Client({ datasources: { db: { url: local.toString() } } }));
  }, 300_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    try {
      await Promise.all(clients.map(db => db.$disconnect()));
      if (setup && /^findme_image26_[a-f0-9]{16}$/.test(schema)) {
        await setup.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      }
    } finally { await setup?.$disconnect(); }
    expect(denied).not.toHaveBeenCalled();
  }, 30_000);

  async function freshDraft(db: PrismaClient, gameId: string) {
    // The unapproved draft helper only uses DB storage. No provider is wired.
    const c = { db, storage: new DbStorage(db) } as unknown as Container;
    const f = await seedApprovedGame(c, db, { gameId, approved: false, styleVersion: 'local-patch-world-v1',
      status: 'DRAFT', scenes: boardsOfWorlds(['journey']).map(slug => ({ slug, version: 13 })) });
    const child = { id: 'chl-' + gameId };
    await db.fileBlob.update({ where: { key: 'private/photo-' + gameId + '.jpg' }, data: { data: new Uint8Array(source) } });
    await db.childProfile.update({ where: child, data: { originalPhotoAssetId: null, identityAssetId: null } });
    await db.game.update({ where: { id: gameId }, data: { searchLevel: 'detectives' } });
    await db.$transaction(async tx => {
      await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
      await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
      await pinIdentitySourceRelease(tx, gameId);
      await pinDetectiveSourceScope(tx, gameId, DETECTIVES_OPERATIONAL_RELEASE, c.storage.id);
      await pinWorldCostRule(tx, gameId, WORLD_COST_RULE);
      await pinLocalPatchPainter(tx, gameId, LOCAL_PATCH_SUNBURST_PAINTER);
      await tx.game.update({ where: { id: gameId }, data: { status: 'PACKAGE_SELECTED' } });
      await tx.childProfile.update({ where: child, data: { originalPhotoAssetId: 'ast-photo-' + gameId } });
    }, { timeout: 20_000 });
    return f;
  }

  it('rechecks the current worker identity across turns on real PostgreSQL', async () => {
    const db = setup!, other = clients[1]!;
    const url = new URL(database!);
    url.search = '';
    url.hash = '';
    url.searchParams.set('schema', schema);
    const ownerId = 'cache-owner', gameId = 'cache-game', childProfileId = 'cache-child', assetId = 'ast_cache_sheet';
    const key = `private/${assetId}.png`;
    await db.user.createMany({ data: [
      { id: ownerId, email: 'cache-owner@example.invalid' },
      { id: 'cache-other', email: 'cache-other@example.invalid' },
    ] });
    await db.childProfile.create({ data: { id: childProfileId, ownerId, displayName: 'Synthetic fixture', identityAssetId: assetId } });
    await db.game.create({ data: { id: gameId, ownerId, childProfileId, status: 'TARGETS_GENERATING' } });
    await db.asset.create({ data: { id: assetId, ownerId, type: 'IDENTITY_SHEET', visibility: 'PRIVATE', storagePath: key, mimeType: 'image/png' } });
    await db.fileBlob.create({ data: { key, contentType: 'image/png', data: Buffer.from('first pixels') } });
    const outcomes: string[] = [];
    const client = { fileBlob: db.fileBlob, async $queryRaw(sql: Prisma.Sql) {
      const rows = await db.$queryRaw<[{ data: Uint8Array | null }?]>(sql);
      outcomes.push(rows[0] ? rows[0].data === null ? 'hit' : 'full' : 'missing');
      return rows;
    } } as unknown as FileBlobReadClient;
    const read = () => withWorkerFileBlobs(url.toString(), gameId, () => readWorkerFileBlob(client, key));
    expect(Buffer.from((await read())!.data).toString()).toBe('first pixels');
    expect(Buffer.from((await read())!.data).toString()).toBe('first pixels');
    await other.fileBlob.update({ where: { key }, data: { data: Buffer.from('second pixels') }, select: { key: true } });
    expect(Buffer.from((await read())!.data).toString()).toBe('second pixels');
    await other.asset.update({ where: { id: assetId }, data: { ownerId: 'cache-other' } });
    await read();
    await other.fileBlob.delete({ where: { key }, select: { key: true } });
    expect(await read()).toBeNull();
    expect(outcomes).toEqual(['full', 'hit', 'full', 'full', 'missing']);
  });

  it('retries conflicting transactions, commits three orders and rolls back the full-trial loser', async () => {
    const db = setup!;
    const drafts = await Promise.all(clients.map((client, i) => freshDraft(client, 'pg26-checkout-' + i)));
    let release!: () => void;
    const together = new Promise<void>(resolve => { release = resolve; });
    const attempts = [0, 0, 0, 0];
    let arrived = 0;
    const calls = drafts.map(({ gameId, userId }, i) => retryImage26Checkout(() =>
      clients[i]!.$transaction(async tx => {
        attempts[i] = attempts[i]! + 1;
        if (attempts[i] === 1) {
          // Establish all four serializable snapshots before anyone writes.
          const seats = await image26TrialGameIds(tx);
          if (++arrived === 4) release();
          await together;
          expect(seats).toEqual([]);
        }
        await sealDetectiveSourceFamily(tx, gameId);
        await sealImage26(tx, gameId, 'mock');
        await tx.order.create({ data: { id: 'ord-' + gameId, gameId, userId, amountAgorot: 3900, provider: 'mock',
          packageTier: 'ONE_WORLD', paymentStatus: 'PENDING', checkoutKey: 'world-checkout:' + gameId } });
        await tx.game.update({ where: { id: gameId }, data: { status: 'CHECKOUT_PENDING' } });
        return gameId;
      }, { isolationLevel: 'Serializable', timeout: 25_000 })));
    const timeout = setTimeout(release, 15_000);
    const results = await Promise.allSettled(calls).finally(() => clearTimeout(timeout));
    const won = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []).sort();
    const failed = results.filter(result => result.status === 'rejected');
    expect(arrived).toBe(4);
    expect(attempts.filter(n => n > 1).length).toBeGreaterThanOrEqual(3);
    expect(won).toHaveLength(3);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.reason).toBeInstanceOf(Image26TrialFull);
    expect(await image26TrialGameIds(db)).toEqual(won);
    expect((await db.order.findMany({ select: { gameId: true } })).map(row => row.gameId).sort()).toEqual(won);
    for (const { gameId } of drafts) {
      const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, select: { status: true } });
      if (won.includes(gameId)) {
        expect(await image26EnrollmentOf(db, gameId)).toMatchObject({ trial, gameId, world: 'journey', level: 'detectives' });
        expect(game.status).toBe('CHECKOUT_PENDING');
      } else {
        expect(await db.auditLog.findUnique({ where: { id: 'aud_image26_' + gameId } })).toBeNull();
        expect(game.status).toBe('PACKAGE_SELECTED');
      }
    }
  }, 90_000);

  it('keeps the ceiling and preserves arrival order across independent dispatchers', async () => {
    const ask = (client: PrismaClient, game: string) => claimProductionWorkerTurn(client, game, Date.now() + 300_000);
    const games = Array.from({ length: PRODUCTION_WORKER_TURNS }, (_, i) => 'capacity-game-' + i);
    const claims = await Promise.all(games.map((game, index) => ask(clients[index % clients.length]!, game)));
    const active = claims.filter(token => token !== null);
    expect(active.length).toBeGreaterThan(0);
    expect(active.length).toBeLessThanOrEqual(PRODUCTION_WORKER_TURNS);
    for (const [index, game] of games.entries()) {
      if (claims[index]) continue;
      const token = await ask(setup!, game);
      expect(token).not.toBeNull();
      active.push(token!);
    }
    expect(await ask(clients[0]!, 'oldest-waiting')).toBeNull();
    expect(await ask(clients[1]!, 'second-waiting')).toBeNull();
    expect(await ask(clients[2]!, games[0]!)).toBeNull();
    const release = (token: string) => releaseProductionWorkerTurn(setup!, token);
    await release(active.shift()!);
    expect(await ask(clients[2]!, 'new-arrival')).toBeNull();
    expect(await ask(clients[3]!, 'second-waiting')).toBeNull();
    const oldest = await ask(clients[3]!, 'oldest-waiting');
    expect(oldest).not.toBeNull();
    await release(oldest!);
    expect(await ask(clients[2]!, 'new-arrival')).toBeNull();
    const second = await ask(clients[0]!, 'second-waiting');
    expect(second).not.toBeNull();
    for (const token of [...active, second!]) await release(token);
    const newest = await ask(clients[1]!, 'new-arrival');
    expect(newest).not.toBeNull();
    await release(newest!);
  }, 60_000);

  it('expires a vanished waiter without leaving a free slot blocked', async () => {
    const now = Date.now(), until = now + 300_000;
    const active: string[] = [];
    for (let i = 0; i < PRODUCTION_WORKER_TURNS; i++) {
      const token = await claimProductionWorkerTurn(setup!, 'expiry-game-' + i, until);
      expect(token).not.toBeNull(); active.push(token!);
    }
    expect(await claimProductionWorkerTurn(clients[0]!, 'vanished-waiter', until)).toBeNull();
    await releaseProductionWorkerTurn(setup!, active.shift()!);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 3 * 60_000 + 10_000);
    try {
      const token = await claimProductionWorkerTurn(clients[1]!, 'next-waiter', until);
      expect(token).not.toBeNull(); active.push(token!);
    } finally {
      clock.mockRestore();
      await Promise.all(active.map(token => releaseProductionWorkerTurn(setup!, token)));
    }
  }, 60_000);

  it('admits only two simultaneous 15-cent holds across three worlds under a shared 30-cent daily ceiling', async () => {
    const db = setup!;
    const cents = 30, assessed: number[] = [];
    class DailyLimit extends Error {}
    const wallets = await Promise.all(clients.slice(0, 3).map(async (client, index) => {
      const worldId = 'pg26-daily-' + index + ':board-wizard';
      await client.$transaction(tx => PrismaWorldBudgetStore.createEmptyForFirstClaim(tx, worldId));
      const store = PrismaWorldBudgetStore.withPendingGuard(client, async tx => {
        const { totalCents } = await dailyGenerationSpend(tx);
        assessed.push(totalCents);
        if (totalCents > cents) throw new DailyLimit('Shared daily ceiling exceeded');
      });
      const input = { requestKey: 'daily-hold', scope: 'image' as const, reserveMicroUsd: 150_000,
        operationFingerprint: createHash('sha256').update(worldId).digest('hex') };
      return { worldId, input, store };
    }));
    expect(await dailyGenerationSpend(db)).toMatchObject({ totalCents: 0 });

    // Force three independent reads at revision zero before any guarded
    // write starts. All writes use the actual PostgreSQL implementation.
    let release!: () => void;
    const together = new Promise<void>(resolve => { release = resolve; });
    let arrived = 0;
    const contenders = wallets.map(({ worldId, input, store }) => {
      let first = true;
      const budget = new WorldBudget(new CasWorldBudgetRepository({
        read: async id => {
          const row = await store.read(id);
          if (first) {
            first = false;
            if (++arrived === 3) release();
            await together;
            expect(row?.revision).toBe(0);
          }
          return row;
        },
        insertIfAbsent: (id, next) => store.insertIfAbsent(id, next),
        compareAndSwap: (id, revision, next) => store.compareAndSwap(id, revision, next),
      }));
      return { budget, worldId, input, store };
    });
    const timeout = setTimeout(release, 10_000);
    const outcomes = await Promise.allSettled(contenders.map(w => w.budget.reserve(w.worldId, w.input)))
      .finally(() => clearTimeout(timeout));
    expect(arrived).toBe(3);
    const acquired = contenders.filter((_, index) => {
      const outcome = outcomes[index]!;
      return outcome.status === 'fulfilled' && outcome.value.acquired;
    });
    expect(acquired).toHaveLength(2);
    const rejected = outcomes.filter(outcome => outcome.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(DailyLimit);
    expect(assessed).toContain(45);
    const losing = contenders.find(w => !acquired.includes(w))!;
    expect(await losing.store.read(losing.worldId)).toMatchObject({ revision: 0, snapshot: { requests: [] } });
    expect(await dailyGenerationSpend(db)).toMatchObject({ totalCents: 30, reservationsMicroUsd: 300_000 });

    const checks = assessed.length;
    for (const w of acquired) {
      expect(await w.budget.reserve(w.worldId, w.input)).toMatchObject({ acquired: false, request: { state: 'pending' } });
      expect((await w.store.read(w.worldId))?.revision).toBe(1);
    }
    const first = acquired[0]!;
    await first.budget.settle(first.worldId, first.input.requestKey, bill('pg26-daily-settled', 150_000));
    expect(await first.budget.reserve(first.worldId, first.input)).toMatchObject({ acquired: false, request: { state: 'settled' } });
    expect(assessed).toHaveLength(checks);
    expect(await dailyGenerationSpend(db)).toMatchObject({ totalCents: 30, reservationsMicroUsd: 150_000, ledgerMicroUsd: 300_000 });
    await expect(losing.budget.reserve(losing.worldId, losing.input)).rejects.toBeInstanceOf(DailyLimit);
    expect(await losing.store.read(losing.worldId)).toMatchObject({ revision: 0, snapshot: { requests: [] } });
  }, 60_000);

  it('persists a verified image wait and lets exactly one restarted worker claim its reservation', async () => {
    const gameId = 'pg-image-capacity';
    const db = setup!;
    await freshDraft(db, gameId);
    const worldId = gameId + ':board-wizard';
    const request = { requestKey: 'capacity-image', reserveMicroUsd: 150_000,
      operationFingerprint: createHash('sha256').update(worldId).digest('hex') };
    const binding = { worldId, ...request };
    const ledger = new WorldBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db)));
    await ledger.reserve(worldId, { ...request, scope: 'image' });
    const permit = (client: PrismaClient) => localPatchImageCapacity({ db: client } as Container, gameId);
    const retryAt = await permit(db).defer(binding, 60_000);
    const since = await providerImageCapacitySince(db, gameId);
    expect(since).toBe(retryAt - 60_000);
    expect(await permit(clients[0]!).claim(binding)).toEqual({ retryAt });
    expect(await pendingImageCapacity(db, gameId)).toEqual(new Map([[binding.requestKey, retryAt]]));
    const time = vi.spyOn(Date, 'now').mockReturnValue(retryAt + 1);
    try {
      const results = await Promise.all(clients.slice(0, 2).map(client => permit(client).claim(binding)));
      expect(results.filter(result => result === 'claimed')).toHaveLength(1);
      expect(await permit(db).claim(binding)).toBeNull();
      expect(await providerImageCapacitySince(db, gameId)).toBeNull();
    } finally { time.mockRestore(); }
    const saved = await ledger.readRequest(worldId, binding.requestKey);
    expect(saved).toMatchObject({ state: 'pending', reserveMicroUsd: 150_000, unknownReasons: [] });
    const blockedUntil = await permit(db).defer(binding, 0, true);
    expect(await providerImageCapacitySince(db, gameId)).toBe(since);
    const overdue = blockedUntil + 6 * 60 * 60_000;
    expect(await nextFundedImageCapacity(db, gameId, overdue)).toBeNull();
    expect(await providerImageCapacitySince(db, gameId)).toBe(since);
    const later = vi.spyOn(Date, 'now').mockReturnValue(blockedUntil + 1);
    try {
      expect(await permit(clients[1]!).claim(binding)).toMatchObject({ retryAt: expect.any(Number) });
      expect((await pendingImageCapacity(db, gameId)).get(binding.requestKey)).toBeGreaterThan(blockedUntil);
    } finally { later.mockRestore(); }
  }, 60_000);
});
