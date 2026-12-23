import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { z } from 'zod';

const directory = '/dev/shm/findme-qa-traffic-v1';
const path = directory + '/sample.json';
const sample = z.object({
  version: z.literal(1),
  at: z.number().int().positive(),
  deadline: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  drainAt: z.literal(9_000_000_000),
  cap: z.literal(12_000_000_000),
  draining: z.boolean(),
}).strict();

export function freshQaTrafficSample(text: string, now: number) {
  try {
    const result = sample.parse(JSON.parse(text));
    const { at, deadline, bytes, drainAt, cap, draining } = result;
    return at <= now && now - at <= 5 && deadline > now && deadline - at <= 6900 &&
      bytes < cap && draining === (bytes >= drainAt) ? result : null;
  } catch { return null; }
}

export function qaSandboxTrafficRequired() {
  return process.env.FINDME_QA_WORKER === 'authorized-qa' || process.env.FINDME_QA_TRAFFIC_DRAIN !== undefined;
}

export async function qaSandboxTrafficSample() {
  if (process.env.FINDME_QA_TRAFFIC_DRAIN !== 'on' || process.platform !== 'linux') return null;
  try {
    const parent = await lstat(directory);
    if (!parent.isDirectory() || parent.uid !== 0 || (parent.mode & 0o022) !== 0) return null;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== 0 || (info.mode & 0o022) !== 0 || info.size > 768) return null;
      const text = Buffer.alloc(768);
      const { bytesRead } = await file.read(text, 0, text.length, 0);
      return bytesRead === info.size ? freshQaTrafficSample(text.subarray(0, bytesRead).toString('utf8'),
        Math.floor(Date.now() / 1000)) : null;
    } finally { await file.close(); }
  } catch { return null; }
}

/** An authorized QA worker requires a live meter. Direct offline replay
 * can still run without one and uses its own simulated provider. */
export async function qaSandboxTrafficOpen(): Promise<boolean> {
  return !qaSandboxTrafficRequired() || (await qaSandboxTrafficSample())?.draining === false;
}
