import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { identityTail26 } from '@/domain/generation/planner/identity-tail26';
import replay from '../../../../../scripts/engine-replay/contract.json';
import { boardWizardWorldId } from '../../board-conditioned-wizard';
import { priceFor } from '@/domain/package';
import { CROP26, IMAGE26, kingdomRelease26, type Image26Scope } from '@/domain/generation/planner/image26';
import { WorldBudget } from '@/domain/generation/world-budget';
import { CasWorldBudgetRepository, type VersionedWorldBudgetSnapshot } from '@/infra/db/world-budget-repository';
import type { CharacterInput } from '@/infra/generation/types';
import type { RetainedPurchase } from '../../paid-operation';
import type { Intent } from '../../decision-replay/dispatch';
import { catalog26 } from '../../decision-replay/outbox26';
import type { Wizard26Boundary, Wizard26Facts } from '../../decision-replay/wizard26';

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const square = (width: number, background: string) =>
  sharp({ create: { width, height: width, background, channels: 3 } }).png();

/** No DB, image files, credentials, Vitest side effects or network. The red
 * border is deliberately outside the approved square. Use the actual world
 * budget and CAS repository over a fresh, process-local store per fixture. */
export async function makeWizard26(world: Parameters<typeof catalog26>[0] = 'journey',
    level: Image26Scope['level'] = 'detectives', gameId = 'synthetic-game') {
  const { version, catalog, boards } = catalog26(world, level);
  const kingdomRelease = kingdomRelease26(world, level);
  const ownerId = 'synthetic-owner', childProfileId = 'synthetic-child', orderId = 'order-' + gameId;
  const paidAt = new Date(1000), paidEventId = 'evt_' + orderId + '_PAID_1000';
  const epoch = 3, currency = 'ILS', amountAgorot = priceFor('ONE_WORLD', currency);
  const center = await square(256, '#008800').toBuffer();
  const originalPhoto = await square(512, '#ff0022').composite([{ input: center, left: 128, top: 128 }]).toBuffer();
  const normalized = await square(1024, '#008800').toBuffer();
  const atlas = await square(1024, '#549ed0').toBuffer();
  const sheet = await square(1024, '#efc47a').toBuffer();
  const crop = { x: .25, y: .25, w: .5, h: .5 }, ageYears = 8;
  const input: CharacterInput = { originalPhoto, styleRef: atlas, crop, ageYears,
    childName: '', mimeType: 'image/png', qaStyleContract: { version: CROP26.style,
      catalogSha256: catalog, atlasSha256: hash(atlas) } };
  const facts: Wizard26Facts = {
    game: {
      id: gameId, ownerId, childProfileId, styleVersion: 'local-patch-world-v1',
      status: 'PAID', paidAt, deletedAt: null, searchLevel: level, packageTier: 'ONE_WORLD',
      sceneCount: boards.length, scenes: boards.map(({ board }, orderIndex) =>
        ({ gameId, orderIndex, sceneSlug: board, sceneVersion: version })),
      childProfile: { id: childProfileId, ownerId, ageYears, deletedAt: null, identityAssetId: null,
        originalPhotoAssetId: 'synthetic-source', photoCropJson: JSON.stringify(crop) },
      orders: [{ id: orderId, gameId, userId: ownerId, amountAgorot, currency, packageTier: 'ONE_WORLD',
        provider: 'mock', providerPaymentId: 'mockpay_' + orderId, paymentStatus: 'PAID', paidAt, refundedAt: null,
        events: [{ orderId, kind: 'PAID', provider: 'mock', providerEventId: paidEventId,
          payloadJson: JSON.stringify({ eventId: paidEventId, orderId, kind: 'PAID', amountAgorot, currency }) }] }],
    },
    pin: { contract: 'offline-new-wizard26/v1', source: 'synthetic', trial: 'authorized-copy',
      gameId, ownerId, childProfileId, orderId, paidEventId, world, level, version, epoch, catalog,
      ...(kingdomRelease === undefined ? {} : { kingdomRelease }),
      atlas: hash(atlas), identityPin: CROP26.version, identityModel: IMAGE26, artworkPin: IMAGE26,
      allowedChanges: [CROP26.version] },
    epoch, permitted: true, modelAvailable: true, prior: null,
    selection: { ...crop, ageYears, worldId: gameId, epoch, project: 'synthetic-project', grantVersion: 'grant-1',
      faces: 1, completeFace: true, safety: 'pass', sourceSha256: hash(originalPhoto), normalizedSha256: hash(normalized) },
    asset: { id: 'synthetic-source', ownerId, type: 'ORIGINAL_PHOTO', mimeType: 'image/png',
      visibility: 'PRIVATE', status: 'READY', deletedAt: null },
  };
  const rows = new Map<string, VersionedWorldBudgetSnapshot>();
  const repository = new CasWorldBudgetRepository({
    read: async id => structuredClone(rows.get(id) ?? null),
    async insertIfAbsent(id, snapshot) {
      if (rows.has(id)) return false;
      rows.set(id, { revision: 0, snapshot: structuredClone(snapshot) });
      return true;
    },
    async compareAndSwap(id, revision, snapshot) {
      if (rows.get(id)?.revision !== revision) return false;
      rows.set(id, { revision: revision + 1, snapshot: structuredClone(snapshot) });
      return true;
    },
  });
  // A fixture may seed other existing work on the very same wallet. Only
  // the scope-limited view is exposed to progressWizard26.
  const existingWork = new WorldBudget(repository);
  const ledger = new WorldBudget(repository,identityTail26(boardWizardWorldId(gameId),replay.caseDefaults.fakeMaxMicroUSD));
  const at = (w: string, k: string) => w + '/' + k;
  const key = (i: Intent) => at(i.worldId, i.requestKey);
  const retained = new Map<string, RetainedPurchase>();
  const claims = new Map<string, { intent: Intent; issued: boolean }>();
  const calls: string[] = [], reads: string[] = [];
  const grant = { environment: 'offline', project: 'synthetic-project', endpoint: CROP26.endpoint, model: IMAGE26,
    background: false, store: false, files: false, tools: false, data: 'synthetic' as const, validFrom: 0,
    validUntil: 200, ownerApproval: 'fixture', version: 'grant-1', zdr: false, retirement: null };
  const deps: Wizard26Boundary = {
    readWizard: async id => id === gameId ? facts : null,
    async readPrivateAsset(id) {
      reads.push(id);
      return id === 'synthetic-source' ? originalPhoto : id === 'synthetic-sheet' ? sheet : null;
    },
    readAtlas: async digest => digest === hash(atlas) ? atlas : null,
    client: {
      kind: 'offline',
      authority: async () => ({ credentialProject: grant.project, grants: [grant], now: 1 }),
      async edit(_endpoint, body) {
        calls.push(body);
        return new Response(JSON.stringify({ model: IMAGE26, data: [{ b64_json: sheet.toString('base64') }],
          usage: { input_tokens: 103, output_tokens: 11, total_tokens: 114,
            input_tokens_details: { text_tokens: 3, image_tokens: 100 } } }),
          { headers: { 'x-request-id': 'req-wizard-' + calls.length } });
      },
    },
    ledger, now: () => 1,
    gate: {
      async prepare(i) { if (!claims.has(key(i))) claims.set(key(i), { intent: structuredClone(i), issued: false }); },
      async read(i) {
        const row = claims.get(key(i));
        return !row ? 'ABSENT' : !isDeepStrictEqual(row.intent, i) ? 'MISMATCH' : row.issued ? 'ISSUED' : 'PREPARED';
      },
      async issue(i) {
        const row = claims.get(key(i));
        if (!row || row.issued || !isDeepStrictEqual(row.intent, i)) return false;
        return row.issued = true;
      },
      close: async () => false,
    },
    store: {
      get: async (w, k) => retained.get(at(w, k)) ?? null,
      async put(w, k, receipt) {
        if (retained.has(at(w, k))) throw Error('DUPLICATE_RECEIPT');
        retained.set(at(w, k), receipt);
      },
    },
    markUnknownIfPending: async () => {}, investigation: async () => null, reserveReplacement: async () => false,
  };
  return { facts, deps, input, calls, reads, normalized, sheet, ledger, existingWork, claims, retained, times: { checkAt: 90, deadline: 180 } };
}
