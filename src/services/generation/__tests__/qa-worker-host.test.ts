import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function check(command: string) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
  for (const key of ['SystemRoot', 'PATH', 'TMP', 'TEMP', 'FINDME_REPLAY_BASIS', 'FINDME_EGRESS_MARKER'])
    if (process.env[key]) env[key] = process.env[key];
  if (env.FINDME_EGRESS_MARKER) env.NODE_OPTIONS = '--require=' + resolve('scripts/engine-replay/offline.cjs');
  return spawnSync(process.execPath, ['scripts/qa-worker-host.mjs', command], {
    env, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  });
}

describe('private QA host', () => {
  it('keeps an active supervisor open past both soft cutoffs and preserves independent hard cutoffs', () => {
    const { stopReason } = createRequire(import.meta.url)(resolve('scripts/qa-sandbox-supervisor-meter.cjs'));
    const bounds = { deadline: 1_000, drainAt: 4_400_000_000, cap: 4_800_000_000 };
    const sample = { version: 2, at: 400, deadline: bounds.deadline, bytes: 9_100_000_000,
      drainAt: 9_000_000_000, cap: 12_000_000_000, draining: true, outboundBytes: bounds.drainAt,
      outboundDrainAt: bounds.drainAt, outboundCap: bounds.cap, drainLeadSeconds: 360 };
    const received = sample.bytes - sample.outboundBytes;
    expect(stopReason(bounds, 401, sample.outboundBytes, received, sample)).toBeNull();
    expect(stopReason(bounds, 401, sample.outboundBytes, received, sample, true)).toBe('infrastructure-already-draining');
    expect(stopReason(bounds, 401, bounds.cap, received, sample)).toBe('infrastructure-hard-cutoff');
    expect(stopReason(bounds, 401, sample.outboundBytes, sample.cap - sample.outboundBytes, sample)).toBe('infrastructure-hard-cutoff');
    expect(stopReason(bounds, bounds.deadline, sample.outboundBytes, received, sample)).toBe('infrastructure-deadline');
    expect(stopReason(bounds, 406, sample.outboundBytes, received, sample)).toBe('infrastructure-meter-unavailable');
    expect(stopReason({ ...bounds, cap: bounds.cap - 1 }, 401, sample.outboundBytes, received, sample)).toBe('infrastructure-meter-unavailable');
    const lastRound = { ...sample, bytes: 8_440_000_000, outboundBytes: 3_326_025_774, draining: false };
    expect(stopReason(bounds, 401, lastRound.outboundBytes, lastRound.bytes - lastRound.outboundBytes, lastRound, true)).toBeNull();
  });

  it('verifies both worlds and release files without a database or worker token', () => {
    const result = check('--layout');
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({ kind: 'layout-verified', files: 89 });
  }, 35_000);
  it('rejects a runtime without matching provenance and never runs a job through the host checker', () => {
    for (const command of ['--runtime', '--run', '--archive']) {
      const result = check(command);
      expect(result.status).toBe(2);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toEqual({ kind: 'host-check-failed' });
    }
  });
  it('ships a separate inert Vercel template, isolated from the application deployment', () => {
    const template = JSON.parse(readFileSync('deploy/qa-worker/vercel.template.json', 'utf8'));
    expect(template.git.deploymentEnabled).toBe(false);
    expect(template.daemons).toEqual({ 'findme-qa': { root: 'worker/', entrypoint: 'Dockerfile',
      instances: { iad1: 0 }, resources: { requests: { memory: '2Gi' } }, terminationGracePeriodSeconds: 360 } });
    expect(JSON.parse(readFileSync('vercel.json', 'utf8')).daemons).toBeUndefined();
    const dockerfile = readFileSync('deploy/qa-worker/Dockerfile', 'utf8');
    expect(dockerfile).not.toMatch(/^ARG |^EXPOSE |^ADD |--mount=type=secret/m);
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('--runtime && exec node --import tsx scripts/qa-generation-worker.ts --run');
  });
  it('uses explicit activation, restart after a crash and enough time for cooperative drain', () => {
    const unit = readFileSync('deploy/qa-worker/findme-qa-worker.service', 'utf8');
    expect(unit).not.toMatch(/^\[Install\]|^WantedBy=|^Listen/m);
    for (const setting of ['Restart=on-failure', 'RestartPreventExitStatus=2', 'RestartSec=30s', 'TimeoutStopSec=360s',
      'SocketBindDeny=any', 'KillSignal=SIGTERM', 'StandardError=null', 'ProtectSystem=strict',
      'ExecCondition=/usr/bin/node scripts/qa-worker-host.mjs --runtime',
      'ExecStart=/usr/bin/node --import tsx scripts/qa-generation-worker.ts --run'])
      expect(unit.split(/\r?\n/)).toContain(setting);
  });
});
