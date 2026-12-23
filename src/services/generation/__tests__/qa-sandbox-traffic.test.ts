import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshQaTrafficSample, qaSandboxTrafficOpen } from '../qa-sandbox-traffic';

const now = 1_800_000_000;
const sample = { version: 1, at: now, deadline: now + 60, bytes: 8_999_999_999,
  drainAt: 9_000_000_000, cap: 12_000_000_000, draining: false };
afterEach(() => vi.unstubAllEnvs());

describe('QA sandbox traffic reservation meter', () => {
  it('admits new reservations only with a recent sample below the drain threshold', () => {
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

  it('requires the meter in authorized QA even if its flag is unset', async () => {
    vi.stubEnv('FINDME_QA_TRAFFIC_DRAIN', undefined);
    vi.stubEnv('FINDME_QA_WORKER', 'authorized-qa');
    expect(await qaSandboxTrafficOpen()).toBe(false);
    vi.stubEnv('FINDME_QA_WORKER', 'simulation');
    expect(await qaSandboxTrafficOpen()).toBe(true);
  });
});
