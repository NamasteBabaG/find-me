import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshQaTrafficSample, qaSandboxTrafficOpen } from '../qa-sandbox-traffic';

const now = 1_800_000_000;
const sample = { version: 1, at: now, deadline: now + 60, bytes: 8_999_999_999,
  drainAt: 9_000_000_000, cap: 12_000_000_000, draining: false };
const dual = { ...sample, version: 2, deadline: now + 600, outboundBytes: 3_299_999_999,
  outboundDrainAt: 4_400_000_000, outboundCap: 4_800_000_000, drainLeadSeconds: 360 };
afterEach(() => vi.unstubAllEnvs());

describe('QA sandbox traffic reservation meter', () => {
  it('reads historical v1 samples with their original combined threshold', () => {
    expect(freshQaTrafficSample(JSON.stringify(sample), now)).toMatchObject({ draining: false });
    expect(freshQaTrafficSample(JSON.stringify({ ...sample, at: now - 5 }), now)).toMatchObject({ draining: false });
  });

  it.each([{ bytes: 9_000_000_000 }, { bytes: 12_000_000_000 }, { draining: true },
    { at: now - 6 }, { at: now + 1 }, { deadline: now }, { deadline: now + 6901 }, { version: 2 },
    { cap: 13_000_000_000 }, { drainAt: 12_000_000_000 }, { bytes: -1 }])('fails closed for %j', patch => {
    expect(freshQaTrafficSample(JSON.stringify({ ...sample, ...patch }), now)).toBeNull();
  });

  it('fails closed on a partial update', () => {
    expect(freshQaTrafficSample('{"version":1,', now)).toBeNull();
  });

  it('distinguishes confirmed drain evidence from a stale or malformed sample', () => {
    const draining = JSON.stringify({ ...sample, draining: true, bytes: 9_000_000_000 });
    expect(freshQaTrafficSample(draining, now)).toMatchObject({ draining: true });
    expect(freshQaTrafficSample(draining, now + 6)).toBeNull();
  });

  it('keeps v2 open below both traffic thresholds and outside the timer drain', () => {
    expect(freshQaTrafficSample(JSON.stringify(dual), now)).toEqual(dual);
    const priorCloudRound = { ...dual, bytes: 8_440_000_000, outboundBytes: 3_326_025_774 };
    expect(freshQaTrafficSample(JSON.stringify(priorCloudRound), now)).toEqual(priorCloudRound);
  });

  it.each([
    { bytes: dual.drainAt },
    { bytes: 8_400_000_000, outboundBytes: dual.outboundDrainAt },
    { deadline: now + dual.drainLeadSeconds },
  ])('requires drain at either traffic threshold or the deadline margin %j', patch => {
    expect(freshQaTrafficSample(JSON.stringify({ ...dual, ...patch }), now)).toBeNull();
    expect(freshQaTrafficSample(JSON.stringify({ ...dual, ...patch, draining: true }), now)).toMatchObject({ draining: true });
  });

  it('closes reservations when the clock crosses the timer margin between samples', () => {
    const before = JSON.stringify({ ...dual, deadline: now + dual.drainLeadSeconds + 1 });
    expect(freshQaTrafficSample(before, now)).toMatchObject({ draining: false });
    expect(freshQaTrafficSample(before, now + 1)).toMatchObject({ draining: true });
    expect(freshQaTrafficSample(before, now + 6)).toBeNull();
  });

  it.each([
    { outboundBytes: dual.outboundCap, draining: true }, { bytes: dual.cap, draining: true },
    { outboundBytes: -1 }, { bytes: dual.outboundBytes - 1 }, { outboundCap: dual.outboundCap + 1 },
    { outboundDrainAt: dual.outboundCap }, { outboundDrainAt: 0 }, { outboundCap: undefined },
    { drainLeadSeconds: 0 }, { deadline: now },
  ])('rejects invalid v2 evidence and either hard cutoff %j', patch => {
    expect(freshQaTrafficSample(JSON.stringify({ ...dual, ...patch }), now)).toBeNull();
  });

  it('requires the meter in authorized QA even if its flag is unset', async () => {
    vi.stubEnv('FINDME_QA_TRAFFIC_DRAIN', undefined);
    vi.stubEnv('FINDME_QA_WORKER', 'authorized-qa');
    expect(await qaSandboxTrafficOpen()).toBe(false);
    vi.stubEnv('FINDME_QA_WORKER', 'simulation');
    expect(await qaSandboxTrafficOpen()).toBe(true);
  });
});
