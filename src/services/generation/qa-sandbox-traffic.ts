import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { z } from 'zod';

const directory = '/dev/shm/findme-qa-traffic-v1';
const path = directory + '/sample.json';
const common = {
  at: z.number().int().positive(),
  deadline: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  drainAt: z.literal(9_000_000_000),
  cap: z.literal(12_000_000_000),
  draining: z.boolean(),
};
const sample = z.discriminatedUnion('version', [
  z.strictObject({ ...common, version: z.literal(1) }),
  z.strictObject({ ...common, version: z.literal(2),
    outboundBytes: z.number().int().nonnegative(),
    outboundDrainAt: z.number().int().positive(),
    outboundCap: z.number().int().positive().max(4_800_000_000),
    drainLeadSeconds: z.literal(360),
  }),
]);
type QaTrafficSample = z.infer<typeof sample>;

function shouldDrain(sample: QaTrafficSample, at: number) {
  return sample.bytes >= sample.drainAt || sample.version === 2 &&
    (sample.outboundBytes >= sample.outboundDrainAt || sample.deadline - at <= sample.drainLeadSeconds);
}

export function freshQaTrafficSample(text: string, now: number) {
  try {
    const result = sample.parse(JSON.parse(text));
    const { at, deadline, bytes, cap, draining } = result;
    if (at > now || now - at > 5 || deadline <= now || deadline - at > 6900 || bytes >= cap ||
        draining !== shouldDrain(result, at)) return null;
    if (result.version === 2 && (result.outboundDrainAt >= result.outboundCap ||
        result.outboundBytes >= result.outboundCap || result.outboundBytes > bytes)) return null;
    // The deadline can enter its drain window between two valid samples.
    return !draining && shouldDrain(result, now) ? { ...result, draining: true } : result;
  } catch { return null; }
}

export function qaSandboxTrafficRequired() {
  return process.env.FINDME_QA_WORKER === 'authorized-qa' || process.env.FINDME_QA_TRAFFIC_DRAIN !== undefined;
}

export async function qaSandboxTrafficSample(): Promise<QaTrafficSample | null> {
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
      if (bytesRead !== info.size) return null;
      const meter = freshQaTrafficSample(text.subarray(0, bytesRead).toString('utf8'), Math.floor(Date.now() / 1000));
      // v1 remains readable for historical evidence. It cannot authorize a launch.
      return meter?.version === 2 ? meter : null;
    } finally { await file.close(); }
  } catch { return null; }
}

/** An authorized QA worker requires a live meter. Direct offline replay
 * can still run without one and uses its own simulated provider. */
export async function qaSandboxTrafficOpen(): Promise<boolean> {
  return !qaSandboxTrafficRequired() || (await qaSandboxTrafficSample())?.draining === false;
}
