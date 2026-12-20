import { c, db, draft, state, sqliteCheckoutWriter } from './image26-fixture';
import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LEGAL_VERSION } from '@/domain/legal';
import { verifiedRetryOrder } from '@/domain/spend-policy';
import { DETECTIVES_OPERATIONAL_RELEASE } from '@/domain/generation/detectives-operational-policy';
import { EXPLORERS_OPERATIONAL_RELEASE } from '@/domain/generation/explorers-operational-policy';
import { MockPaymentProvider } from '@/infra/payment/mock';
import * as settings from '@/lib/env';
import { ensureUser } from '../../auth.service';
import { handlePaymentWebhook, startCheckout } from '../../order.service';
import { image26EnrollmentOf, image26TrialGameIds } from '../image26-enrollment';
import { qaWorkerJobs, qaWorkerPreflight } from '../qa-generation-worker';
import { DUAL_VISUAL_REVIEW_V3 } from '../visual-review-release';
import { LOCAL_PATCH_LEAN_RELEASE } from '../lean-release';
import { LOCAL_PATCH_SUNBURST_PAINTER } from '../painter-release';
import { WORLD_COST_RULE } from '../world-cost-rule';

const appUrl = 'https://checkout.example.invalid';
const scope = { mode: 'authorized-qa', commit: 'c'.repeat(40) } as const;
const dbError = (code: string) => new Prisma.PrismaClientKnownRequestError('Synthetic database fault',
  { code, clientVersion: 'test' });

beforeEach(() => {
  state.face = true;
  vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(), SEARCH_LEVEL_CHOICE: 'on',
    LOCAL_PATCH_VISUAL_REVIEW: 'dual-high-v3', LOCAL_PATCH_LEAN: 'lean-v1', DETECTIVES_WINDOW_RELEASE: 'v1' });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('@/lib/env');
  vi.doUnmock('@/lib/server/session');
  vi.doUnmock('@/lib/server/qa-access');
  vi.doUnmock('@/services/container');
  vi.doUnmock('@/services/admin-alert.service');
});

function checkoutContext() {
  const payment = new MockPaymentProvider(appUrl, 'synthetic-checkout-only');
  const create = vi.spyOn(payment, 'createCheckout');
  const ctx: typeof c = { ...c, appUrl, payment, pinDualVisualReview: true, dualVisualReviewRelease: DUAL_VISUAL_REVIEW_V3,
    visualReview: { request: async () => { throw Error('Review forbidden during checkout'); } },
    leanRelease: LOCAL_PATCH_LEAN_RELEASE, localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER,
    detectivesOperationalRelease: DETECTIVES_OPERATIONAL_RELEASE,
    explorersOperationalRelease: EXPLORERS_OPERATIONAL_RELEASE, worldCostRule: WORLD_COST_RULE };
  return { ctx, payment, create };
}

// Start at the ordinary wizard's package step. All photos and draft tokens
// are isolated fixtures. Checkout, seat seals, signed webhook and queue are real.
async function anonymousDraft(n: number, email: string, detectives = false) {
  const f = await draft('checkout-' + state.trial + '-' + n, 'journey', detectives);
  const draftToken = 'fixture-' + f.gameId;
  await db.game.update({ where: { id: f.gameId }, data: { ownerId: null, draftToken, locale: 'en' } });
  await db.childProfile.update({ where: { id: f.claim.childId }, data: { ownerId: null } });
  await db.asset.update({ where: { id: f.claim.photoAssetId }, data: { ownerId: null } });
  state.testers.push(email.trim().toLowerCase());
  return { gameId: f.gameId, currency: 'ILS', legalVersion: LEGAL_VERSION, email,
    access: { draftToken, userId: null } } as const;
}

it('resolves only an exact normalized account after a first-user unique collision', async () => {
  const email = 'race@example.invalid';
  const winner = await ensureUser(c, email);
  const upsert = vi.spyOn(db.user, 'upsert');
  const unique = dbError('P2002');
  upsert.mockRejectedValueOnce(unique);
  expect(await ensureUser(c, '  RACE@example.invalid ')).toEqual(winner);
  upsert.mockRejectedValueOnce(unique);
  await expect(ensureUser(c, 'absent@example.invalid')).rejects.toBe(unique);
  const connection = dbError('P1001');
  upsert.mockRejectedValueOnce(connection);
  await expect(ensureUser(c, email)).rejects.toBe(connection);
});

it('retries only a rolled-back adoption before a single provider session', async () => {
  const input = await anonymousDraft(1, 'retry@example.invalid');
  const { ctx, create } = checkoutContext();
  let attempts = 0;
  const fault = db.$extends({ query: { user: { async updateMany({ args, query }) {
    const result = await query(args);
    if (++attempts < 5) throw dbError('P2034');
    return result;
  } } } });
  const outcome = await startCheckout({ ...ctx, db: fault as unknown as typeof db }, input);
  expect(outcome).toMatchObject({ ok: true });
  expect(attempts).toBe(5);
  expect(create).toHaveBeenCalledOnce();
  expect(await db.order.count({ where: { gameId: input.gameId } })).toBe(1);
  expect(await image26TrialGameIds(db)).toEqual([input.gameId]);
  expect(await db.user.findUnique({ where: { email: input.email } })).toMatchObject({ locale: 'en' });
});

it('restarts a rolled-back trial seal without losing seats or dispatching a second checkout', async () => {
  const input = await anonymousDraft(1, 'seal@example.invalid', true);
  const { ctx, create } = checkoutContext();
  let attempts = 0;
  const fault = db.$extends({ query: { auditLog: { async create({ args, query }) {
    const result = await query(args);
    if (args.data.action === 'generation:synthetic-image26/v1' && ++attempts < 5) throw dbError('P2034');
    return result;
  } } } });
  expect(await startCheckout({ ...ctx, db: fault as unknown as typeof db }, input)).toMatchObject({ ok: true });
  expect(attempts).toBe(5);
  expect(create).toHaveBeenCalledOnce();
  expect(await db.order.count({ where: { gameId: input.gameId } })).toBe(1);
  expect(await image26TrialGameIds(db)).toEqual([input.gameId]);
  expect(await image26EnrollmentOf(db, input.gameId)).toMatchObject({ gameId: input.gameId, trial: state.trial });
}, 20_000);

it('never retries an ambiguous adoption or a provider exception even if its code resembles a DB conflict', async () => {
  const input = await anonymousDraft(1, 'ambiguous@example.invalid');
  const { ctx, create } = checkoutContext();
  const timeout = dbError('P2028');
  const tx = vi.spyOn(db, '$transaction').mockRejectedValueOnce(timeout);
  await expect(startCheckout(ctx, input)).rejects.toBe(timeout);
  expect(tx).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
  expect(await image26TrialGameIds(db)).toEqual([]);
  tx.mockRestore();
  create.mockRejectedValueOnce(dbError('P2034'));
  expect(await startCheckout(ctx, input)).toMatchObject({ ok: false });
  expect(create).toHaveBeenCalledOnce();
  expect(await db.order.count({ where: { gameId: input.gameId } })).toBe(1);
});

it.each(['mock', 'payplus'] as const)('restarts only the DB transaction after %s callback conflicts', async provider => {
  // The payment interface is simulated in both cases. Exercise the actual
  // hosted-sale confirmation branch without a provider, mail or a trial PIN.
  const owner = await ensureUser(c, provider + '@example.invalid');
  const gameId = 'payment-' + provider, orderId = 'order-' + provider;
  await db.game.create({ data: { id: gameId, ownerId: owner.id, status: 'CHECKOUT_PENDING', locale: 'en' } });
  await db.order.create({ data: { id: orderId, gameId, userId: owner.id, amountAgorot: 3900, currency: 'ILS',
    provider, providerPaymentId: 'stored-session', paymentStatus: 'PENDING', packageTier: 'ONE_WORLD' } });
  const signer = new MockPaymentProvider(appUrl, 'synthetic-checkout-only');
  const raw = JSON.stringify({ eventId: 'event-' + provider, orderId, kind: 'PAID', amountAgorot: 3900, currency: 'ILS' });
  const parseWebhook = vi.fn(signer.parseWebhook.bind(signer));
  const confirmCallbackCharge = vi.fn(async () => 'matching-charge' as const);
  const forbidden = vi.fn(async () => { throw Error('External operation forbidden'); });
  const track = vi.fn(), sendAdminAlert = vi.fn();
  vi.doMock('@/services/admin-alert.service', () => ({ sendAdminAlert }));
  let attempts = 0;
  const fault = db.$extends({ query: { paymentEvent: { async create({ args, query }) {
    const result = await query(args);
    if (++attempts < 5) throw dbError('P2034');
    return result;
  } } } });
  const ctx: typeof c = { ...c, db: fault as unknown as typeof db, analytics: { id: 'none', track },
    payment: { id: provider, createCheckout: forbidden, refund: forbidden, parseWebhook, confirmCallbackCharge } };
  expect(await handlePaymentWebhook(ctx, raw, { 'x-mock-signature': signer.sign(raw) })).toEqual({ status: 200, body: 'ok' });
  expect(attempts).toBe(5);
  expect(parseWebhook).toHaveBeenCalledOnce();
  expect(confirmCallbackCharge).toHaveBeenCalledTimes(provider === 'mock' ? 0 : 1);
  expect(forbidden).not.toHaveBeenCalled();
  expect(track).toHaveBeenCalledOnce();
  expect(sendAdminAlert).toHaveBeenCalledTimes(provider === 'mock' ? 0 : 1);
  expect(await db.paymentEvent.count({ where: { orderId } })).toBe(1);
  expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ paymentStatus: 'PAID' });
  expect(await db.game.findUnique({ where: { id: gameId } })).toMatchObject({ status: 'PAID' });
}, 20_000);

it('retries a rolled-back family link for just the paid game, without repeating payment or the team notice', async () => {
  const owner = await ensureUser(c, 'family-checkout@example.invalid');
  const gameId = 'paid-family', siblingId = 'paid-sibling';
  for (const id of [gameId, siblingId]) {
    await db.childProfile.create({ data: { id: 'child-' + id, ownerId: owner.id, displayName: 'Synthetic child' } });
    await db.game.create({ data: { id, childProfileId: 'child-' + id, ownerId: owner.id, locale: 'en',
      status: id === gameId ? 'CHECKOUT_PENDING' : 'PAID' } });
    await db.order.create({ data: { id: 'ord-' + id, gameId: id, userId: owner.id, amountAgorot: 3900, currency: 'ILS',
      provider: 'payplus', providerPaymentId: 'session-' + id, paymentStatus: id === gameId ? 'PENDING' : 'PAID',
      paidAt: id === gameId ? null : new Date(), packageTier: 'ONE_WORLD' } });
  }
  const signer = new MockPaymentProvider(appUrl, 'synthetic-checkout-only');
  const raw = JSON.stringify({ eventId: 'family-event', orderId: 'ord-' + gameId, kind: 'PAID', amountAgorot: 3900, currency: 'ILS' });
  const confirmCallbackCharge = vi.fn(async () => 'matching-charge' as const);
  const forbidden = vi.fn(async () => { throw Error('External operation forbidden'); });
  const track = vi.fn(), sendAdminAlert = vi.fn();
  vi.doMock('@/services/admin-alert.service', () => ({ sendAdminAlert }));
  let links = 0, payments = 0;
  const fault = db.$extends({ query: {
    paymentEvent: { async create({ args, query }) { payments++; return query(args); } },
    familyChild: { async upsert({ args, query }) {
      const result = await query(args);
      if (++links < 5) throw dbError('P2034');
      return result;
    } },
  } });
  const ctx: typeof c = { ...c, db: fault as unknown as typeof db, analytics: { id: 'none', track },
    payment: { id: 'payplus', createCheckout: forbidden, refund: forbidden,
      parseWebhook: signer.parseWebhook.bind(signer), confirmCallbackCharge } };
  const deliver = () => handlePaymentWebhook(ctx, raw, { 'x-mock-signature': signer.sign(raw) });
  expect(await deliver()).toEqual({ status: 200, body: 'ok' });
  expect(await deliver()).toEqual({ status: 200, body: 'duplicate event ignored' });
  expect({ links, payments }).toEqual({ links: 5, payments: 1 });
  expect(confirmCallbackCharge).toHaveBeenCalledOnce();
  expect(forbidden).not.toHaveBeenCalled();
  expect(track).toHaveBeenCalledOnce();
  expect(sendAdminAlert).toHaveBeenCalledOnce();
  expect(await db.familyChild.count({ where: { ownerId: owner.id } })).toBe(1);
  expect(await db.game.findUnique({ where: { id: gameId } })).toMatchObject({ status: 'PAID', familyChildId: expect.any(String) });
  expect(await db.game.findUnique({ where: { id: siblingId } })).toMatchObject({ familyChildId: null });
}, 20_000);

it('admits three concurrent checkouts for one account, keeps each verified mock sale unique and discovers all three', async () => {
  const { ctx, payment, create } = checkoutContext();
  const email = 'parallel@example.invalid';
  const inputs = [await anonymousDraft(1, email), await anonymousDraft(2, email.toUpperCase(), true), await anonymousDraft(3, email)];
  // Race all six callers through SQLite's single writer. Parallel writers
  // and actual transaction aborts run against PostgreSQL in the CI replay.
  const writer = sqliteCheckoutWriter();
  const checkout = { ...ctx, db: writer };
  const pairs = await Promise.all(inputs.map(input => Promise.all([startCheckout(checkout, input), startCheckout(checkout, input)])))
    .finally(() => writer.$disconnect());
  for (const pair of pairs) {
    expect(pair.some(r => r.ok)).toBe(true);
    for (const r of pair) if (!r.ok) expect(['DRAFT_LOCKED', 'DRAFT_NOT_FOUND', 'CHECKOUT_IN_PROGRESS']).toContain(r.code);
  }
  const owner = await db.user.findUniqueOrThrow({ where: { email } });
  expect(pairs.flat().every(r => !r.ok || r.userId === owner.id)).toBe(true);
  const ids = inputs.map(input => input.gameId).sort();
  expect(await image26TrialGameIds(db)).toEqual(ids);
  const jobs = qaWorkerJobs(ctx, scope, async () => true);
  expect((await jobs.discover()).generation).toHaveLength(0);
  const orders = await db.order.findMany({ where: { userId: owner.id }, orderBy: { gameId: 'asc' } });
  expect(orders.map(o => o.gameId)).toEqual(ids);
  expect(create).toHaveBeenCalledTimes(3);
  expect(new Set(create.mock.calls.map(([request]) => request.idempotencyKey)).size).toBe(3);
  for (const gameId of ids) {
    const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
    expect(game.ownerId).toBe(owner.id);
    expect(game.childProfile?.ownerId).toBe(owner.id);
    expect(await db.asset.findUnique({ where: { id: game.childProfile!.originalPhotoAssetId! } })).toMatchObject({ ownerId: owner.id });
    expect(await image26EnrollmentOf(db, gameId)).toMatchObject({ gameId, trial: state.trial });
  }

  // Simulate an older till whose first PAID response was lost. The other
  // two sales start at the current HTTP route. Never dispatch a generation.
  const old = orders[0]!;
  const raw = JSON.stringify({ eventId: 'evt_' + old.id + '_PAID_1000', orderId: old.id, kind: 'PAID',
    amountAgorot: old.amountAgorot, currency: old.currency });
  expect(await handlePaymentWebhook(ctx, raw, { 'x-mock-signature': payment.sign(raw) })).toEqual({ status: 200, body: 'ok' });
  vi.doMock('@/lib/env', () => ({ ...settings, isLiveShop: () => false }));
  vi.doMock('@/lib/server/qa-access', () => ({ qaAccessDenied: async () => null }));
  vi.doMock('@/lib/server/session', () => ({ currentUser: async () => owner, draftTokenFromCookie: async () => null, isAdminEmail: () => false }));
  vi.doMock('@/services/container', () => ({ getContainer: () => ctx }));
  const { POST } = await import('@/app/api/dev/mock-pay/route');
  const pay = (orderId: string) => POST(new Request(appUrl + '/api/dev/mock-pay', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId, kind: 'PAID' }) }));
  for (const response of await Promise.all(orders.flatMap(o => [pay(o.id), pay(o.id)]))) expect(response.status).toBe(200);
  for (const response of await Promise.all(orders.map(o => pay(o.id)))) expect(await response.json()).toMatchObject({ ok: true, body: 'duplicate event ignored' });
  for (const order of orders) {
    const current = await db.order.findUniqueOrThrow({ where: { id: order.id }, include: { events: true } });
    expect(verifiedRetryOrder([current], owner.id, 'mock')).toBe(true);
    expect(current.events.map(event => event.providerEventId)).toEqual([
      'evt_' + order.id + '_PAID' + (order.id === old.id ? '_1000' : '')]);
  }
  expect(await qaWorkerPreflight(ctx, scope)).toMatchObject({ seats: 3, verified: 3 });
  expect((await jobs.discover()).generation.sort()).toEqual(ids);
  expect(await db.generationJob.count({ where: { gameId: { in: ids } } })).toBe(0);
  expect(create).toHaveBeenCalledTimes(3);

  // An altered old receipt cannot authorize a new event or be rewritten.
  await db.paymentEvent.updateMany({ where: { orderId: old.id }, data: { payloadJson: '{}' } });
  expect((await pay(old.id)).status).toBe(409);
  expect(await db.paymentEvent.count({ where: { orderId: old.id } })).toBe(1);
}, 45_000);
