import { c, db } from './image26-fixture';
import { Prisma } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import * as settings from '@/lib/env';
import { requestOwnerArtChoice } from '../owner-art-choice';
import { OWNER_ART_LIFETIME_MS, OWNER_ART_RETRY_MS, ownerArtNoticeDue, claimOwnerArtRequestAttempt, ownerArtIsPending, ownerArtRecord, ownerArtId, ownerArtToken, ownerArtTokenMatches, parseOwnerArtToken, storeOwnerArtRequest, updateOwnerArtRequest, grantOwnerArtRetry, ownerArtMayRetry, ownerArtRetryAuthorized, ownerArtRetryProof, reopenOwnerArtRequest, verifyOwnerArtToken } from '../owner-art-choice-record';

const scope = { gameId: 'synthetic-art-hold', variantId: 'synthetic-slot', hideId: 'synthetic-hide', sceneVersion: 13 as const,
  identitySha256: '1'.repeat(64) };
const checkpoint = '2'.repeat(64);

it('limits repeated creation attempts for the same unresolved artwork', async () => {
  const start = Date.UTC(2026, 11, 24);
  const claim = (offset: number) => db.$transaction(tx => claimOwnerArtRequestAttempt(tx, scope, checkpoint, start + offset));
  await expect(claim(0)).resolves.toBe('claimed');
  await expect(claim(1)).resolves.toBe('deferred');
  await expect(claim(OWNER_ART_RETRY_MS)).resolves.toBe('claimed');
  await expect(claim(2 * OWNER_ART_RETRY_MS)).resolves.toBe('claimed');
  await expect(claim(3 * OWNER_ART_RETRY_MS)).resolves.toBe('exhausted');
  await expect(claim(OWNER_ART_LIFETIME_MS)).resolves.toBe('exhausted');
});

it('exhausts bounded database retries when the owner claim fails before any journal can commit', async () => {
  const to = 'owner@example.invalid';
  const env = vi.spyOn(settings, 'env').mockReturnValue({ ...settings.env(),
    LOCAL_PATCH_OWNER_ART_CHOICE: 'v1', GENERATION_RECOVERY_OWNER_EMAIL: to,
    SESSION_SECRET: 'synthetic-operator-approval-fixture-secret' });
  const send = vi.fn(async () => ({ id: 'synthetic' }));
  const context = { ...c, email: { id: 'resend' as const, send }, alertEmails: [to] };
  const conflict = new Prisma.PrismaClientKnownRequestError('Synthetic persisted contention', { code: 'P2034', clientVersion: 'synthetic' });
  const fence = vi.fn(async () => { throw conflict; });
  const stopped = { id: scope.variantId, attempts: 2, status: 'FAILED', assetId: null, judgeJson: null, rejectedAssetIdsJson: null };
  const count = () => db.auditLog.count({ where: { entityId: scope.gameId } });
  try {
    const before = await count();
    await expect(requestOwnerArtChoice(context, scope, stopped, fence, undefined, Date.now() + 10_000))
      .resolves.toBe('short-slice');
    expect(fence).not.toHaveBeenCalled();
    expect(await count()).toBe(before);
    await expect(requestOwnerArtChoice(context, scope, stopped, fence)).resolves.toBe('exhausted');
    expect(fence).toHaveBeenCalledTimes(3);
    expect(await count()).toBe(before);
    expect(send).not.toHaveBeenCalled();
  } finally { env.mockRestore(); }
});

it('allows an explicit timely stop and bounds the wait when there are no approvable candidates', async () => {
  const issuedAt = Date.UTC(2026, 11, 24);
  const record = await storeOwnerArtRequest(db, { ...scope, attempts: 2, stoppedShotSha256: checkpoint,
    recipientSha256: '3'.repeat(64), issuedAt, candidates: [] });
  expect(record).not.toBeNull();
  const pending = record!.choice;
  expect(ownerArtIsPending(pending, issuedAt)).toBe(true);
  expect(ownerArtIsPending(pending, issuedAt + OWNER_ART_LIFETIME_MS)).toBe(false);

  const secret = 'owner-art-synthetic-secret-only';
  expect(() => ownerArtToken(pending, 1, secret)).toThrow('Invalid owner art action');
  const token = parseOwnerArtToken(ownerArtToken(pending, 'stop', secret));
  expect(ownerArtTokenMatches(pending, token!, secret)).toBe(true);
  const stopped = { ...pending, decision: { action: 'stop' as const, at: issuedAt + 1 } };
  expect(await updateOwnerArtRequest(db, record!.metaJson, stopped)).toBe(true);
  expect(await updateOwnerArtRequest(db, record!.metaJson, stopped)).toBe(false);
  expect((await ownerArtRecord(db, ownerArtId(pending)))?.choice.decision).toEqual(stopped.decision);
});

it('settles competing signed choices against one checkpoint and leaves every link bound to that decision', async () => {
  const issuedAt = Date.UTC(2026, 11, 24);
  const candidate = { attempt: 2 as const, assetId: 'ast_lp_' + 'a'.repeat(24), imageSha256: 'b'.repeat(64),
    geometrySha256: 'c'.repeat(64), shotSha256: 'd'.repeat(64), reason: 'lighting' as const };
  const record = await storeOwnerArtRequest(db, { ...scope, variantId: 'synthetic-competing-slot', attempts: 2,
    stoppedShotSha256: checkpoint, recipientSha256: '3'.repeat(64), issuedAt, candidates: [candidate] });
  expect(record).not.toBeNull();
  const pending = record!.choice;
  const secret = 'owner-art-synthetic-secret-only';
  const approve = parseOwnerArtToken(ownerArtToken(pending, 2, secret))!;
  const stop = parseOwnerArtToken(ownerArtToken(pending, 'stop', secret))!;
  expect(ownerArtTokenMatches({ ...pending, stoppedShotSha256: '4'.repeat(64) }, approve, secret)).toBe(false);

  const results = await Promise.all([approve, stop].map(({ action }) => updateOwnerArtRequest(db, record!.metaJson, {
    ...pending, decision: { action, at: issuedAt + 1 },
  })));
  expect(results.filter(Boolean)).toHaveLength(1);
  const saved = (await ownerArtRecord(db, ownerArtId(pending)))!.choice;
  expect(saved.decision?.action).toBe(results[0] ? 2 : 'stop');
  expect(ownerArtTokenMatches(saved, approve, secret)).toBe(true);
  expect(ownerArtTokenMatches(saved, stop, secret)).toBe(true);
});

const openChoice = (over: Record<string, unknown> = {}) => ({ ...scope, variantId: 'synthetic-open-slot', attempts: 2,
  open: 'owner-art-open/v1' as const, stoppedShotSha256: checkpoint, recipientSha256: '3'.repeat(64),
  issuedAt: Date.UTC(2026, 11, 24), candidates: [{ attempt: 2 as const, assetId: 'ast_lp_' + 'a'.repeat(24), imageSha256: 'b'.repeat(64),
    geometrySha256: 'c'.repeat(64), shotSha256: 'd'.repeat(64), reason: 'neighbours' as const }], ...over });

it('waits for the owner without an end, with or without a picture to approve', () => {
  const later = openChoice().issuedAt + 30 * OWNER_ART_LIFETIME_MS;
  expect(ownerArtIsPending(openChoice(), later)).toBe(true);
  expect(ownerArtIsPending(openChoice({ candidates: [] }), later)).toBe(true);
});

it('reminds after two hours and then every twelve, never twice for one reminder', () => {
  const issuedAt = openChoice().issuedAt, hour = 60 * 60_000;
  const due = (noticeCount: number | undefined, noticeAt: number | undefined, at: number) =>
    ownerArtNoticeDue(openChoice({ noticeCount, noticeAt }), issuedAt + at);
  expect(due(undefined, undefined, 0)).toBe(true);
  expect(due(1, issuedAt, 2 * hour - 1)).toBe(false);
  expect(due(1, issuedAt, 2 * hour)).toBe(true);
  expect(due(2, issuedAt + 2 * hour, 14 * hour - 1)).toBe(false);
  expect(due(2, issuedAt + 2 * hour, 14 * hour)).toBe(true);
  expect(due(9, issuedAt + 98 * hour, 110 * hour)).toBe(true);
});

it('keeps the first link valid after a reminder and accepts an answer days later', async () => {
  const secret = 'owner-art-synthetic-secret-only';
  const record = (await storeOwnerArtRequest(db, openChoice()))!;
  const first = parseOwnerArtToken(ownerArtToken(record.choice, 2, secret))!;
  const reminded = { ...record.choice, noticeAt: record.choice.issuedAt + 1, noticeCount: 2 };
  expect(await updateOwnerArtRequest(db, record.metaJson, reminded)).toBe(true);
  expect(ownerArtTokenMatches(reminded, first, secret)).toBe(true);
  const saved = (await ownerArtRecord(db, ownerArtId(reminded)))!;
  expect(await updateOwnerArtRequest(db, saved.metaJson, { ...saved.choice,
    decision: { action: 2, at: saved.choice.issuedAt + 3 * OWNER_ART_LIFETIME_MS } })).toBe(true);
  expect((await ownerArtRecord(db, ownerArtId(reminded)))?.choice.decision?.action).toBe(2);
});

it('grants exactly one more painting per press and asks again after it, keeping every earlier grant', async () => {
  const secret = 'owner-art-synthetic-secret-only';
  const first = (await storeOwnerArtRequest(db, openChoice({ variantId: 'synthetic-retry-slot' })))!;
  const old = parseOwnerArtToken(ownerArtToken(first.choice, 'retry', secret))!;
  expect(old.action).toBe('retry');
  const granted = grantOwnerArtRetry(first.choice, first.choice.issuedAt + 1);
  expect(granted.grants).toEqual([{ attempt: 3, at: first.choice.issuedAt + 1, stoppedShotSha256: checkpoint }]);
  expect(await updateOwnerArtRequest(db, first.metaJson, granted)).toBe(true);
  expect(await updateOwnerArtRequest(db, first.metaJson, granted)).toBe(false);

  const retry = { gameId: granted.gameId, variantId: granted.variantId, hideId: granted.hideId, sceneVersion: granted.sceneVersion };
  const marked = (attempts: number) => ({ ...retry, attempts, judgeJson: JSON.stringify({ ownerArtRetry: ownerArtRetryProof(granted, attempts) }) });
  expect(await ownerArtRetryAuthorized(db, marked(3))).toBe(true);
  expect(await ownerArtRetryAuthorized(db, { ...marked(3), judgeJson: '{}' })).toBe(false);
  expect(await ownerArtRetryAuthorized(db, { ...marked(3), hideId: 'another-hide' })).toBe(false);
  expect(() => ownerArtRetryProof(granted, 4)).toThrow();

  const next = openChoice({ variantId: 'synthetic-retry-slot', attempts: 3, stoppedShotSha256: '5'.repeat(64),
    issuedAt: granted.issuedAt + 10 });
  const again = (await reopenOwnerArtRequest(db, next))!;
  expect(again.choice).toMatchObject({ attempts: 3, grants: granted.grants });
  expect(again.choice.decision).toBeUndefined();
  expect(ownerArtIsPending(again.choice)).toBe(true);
  // The old link is genuine, but it no longer names what is waiting now.
  expect(verifyOwnerArtToken(old, secret)).toBe(true);
  expect(ownerArtTokenMatches(again.choice, old, secret)).toBe(false);
  expect(await ownerArtRetryAuthorized(db, marked(3))).toBe(true);
});

it('never reopens a game its owner stopped, and offers no try past the last one', async () => {
  const record = (await storeOwnerArtRequest(db, openChoice({ variantId: 'synthetic-stopped-slot' })))!;
  await updateOwnerArtRequest(db, record.metaJson, { ...record.choice, decision: { action: 'stop', at: record.choice.issuedAt } });
  expect(await reopenOwnerArtRequest(db, openChoice({ variantId: 'synthetic-stopped-slot', attempts: 3, stoppedShotSha256: '6'.repeat(64) }))).toBeNull();
  const last = openChoice({ attempts: 5 });
  expect(ownerArtMayRetry(openChoice())).toBe(true);
  expect(ownerArtMayRetry(last)).toBe(false);
  expect(() => grantOwnerArtRetry(last, last.issuedAt)).toThrow();
  expect(() => ownerArtToken(last, 'retry', 'owner-art-synthetic-secret-only')).toThrow('Invalid owner art action');
});
