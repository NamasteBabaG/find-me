import { z } from 'zod';
import { qaProgressDeadline, type QaProgressWait } from './qa-generation-watch';
import { fullSourceChecks } from './identity-recovery26';

export const QA_IDENTITY_SELECTION = 'board-wizard:identity-style-reviewed';
export const QA_HIDE_PUBLICATION = 'local-patch:published-by-policy';

// Read only the progress projection of the engine's committed SYSTEM receipts.
// The publishers authenticate the actual images, policy and charges. This
// projection has no authority to release artwork or to manufacture a pass.
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const selection = z.object({
  approved: z.literal(true), checks: fullSourceChecks.refine(fields => Object.values(fields).every(v => v === 'pass')),
  identityAssetId: z.string(), sheetSha256: digest, fingerprint: digest,
  provenance: z.object({ photoAssetId: z.string() }),
  automaticSelection: z.object({
    policy: z.literal('identity-best-of-two/v1'), selectedIdentityAssetId: z.string(),
    candidates: z.array(z.string()).min(1), sourceFingerprint: digest,
  }),
});
const publication = z.object({
  decision: z.literal('allowed-by-policy'), policy: z.string().min(1),
  gameId: z.string(), hideId: z.string().min(1), sceneVersion: z.number().int(),
  identityAssetId: z.string(), identitySha256: digest, variantId: z.string(),
  assetId: z.string(), attempts: z.number().int().nonnegative(), imageSha256: digest,
  judgeSha256: digest, geometrySha256: digest,
});

type Event = { action: string; entityId: string; createdAt: Date; metaJson: string | null };
type Slot = { id: string; assetId: string; attempts: number; version: number };
function read(row: Event): unknown {
  try { return JSON.parse(row.metaJson ?? 'null'); } catch { return null; }
}

/** Measure a contiguous sequence of customer-visible milestones. A result
 * arriving after a missed deadline cannot conceal that gap between two ticks.
 * A second receipt for a slot never extends its original deadline. */
export function qaMilestones(input: {
  gameId: string; paidAt: number; now: number;
  identity: { id: string; photoAssetId: string } | null;
  slots: readonly Slot[]; events: readonly Event[];
  waits?: readonly QaProgressWait[];
  avatarResumeUntil?: number | null;
}) {
  const { paidAt, identity, gameId, now } = input;
  let progress = paidAt;
  let sheet: string | undefined;
  const slots = new Map(input.slots.map(v => [v.id, v]));
  const first = new Map<string, number>();
  const approved = new Set<string>();
  const events = input.events.filter(row => row.createdAt.getTime() >= paidAt && row.createdAt.getTime() <= now)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  if (identity) for (const row of events) {
    if (row.action !== QA_IDENTITY_SELECTION || row.entityId !== identity.id) continue;
    const r = selection.safeParse(read(row)).data;
    if (!r || r.identityAssetId !== identity.id || r.provenance.photoAssetId !== identity.photoAssetId ||
        r.automaticSelection.selectedIdentityAssetId !== identity.id || !r.automaticSelection.candidates.includes(identity.id) ||
        r.automaticSelection.sourceFingerprint !== r.fingerprint) continue;
    if (row.createdAt.getTime() >= Math.max(qaProgressDeadline(paidAt, input.waits), input.avatarResumeUntil ?? 0)) break;
    sheet = r.sheetSha256;
    progress = row.createdAt.getTime();
    break;
  }
  if (sheet && identity) for (const row of events) {
    const at = row.createdAt.getTime();
    if (row.action !== QA_HIDE_PUBLICATION || row.entityId !== gameId || at < progress) continue;
    const r = publication.safeParse(read(row)).data;
    if (!r || r.gameId !== gameId || r.identityAssetId !== identity.id || r.identitySha256 !== sheet) continue;
    const slot = slots.get(r.variantId);
    if (!slot || r.sceneVersion !== slot.version || approved.has(slot.id)) continue;
    if (!first.has(slot.id)) first.set(slot.id, at);
    if (slot.assetId !== r.assetId || slot.attempts !== r.attempts) continue;
    approved.add(slot.id);
  }
  for (const [id, at] of first) {
    if (!approved.has(id)) continue;
    if (at >= qaProgressDeadline(progress, input.waits)) break;
    progress = at;
  }
  return { progress, approved: approved.size, identityApproved: !!sheet };
}
