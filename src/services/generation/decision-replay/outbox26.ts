import { createHash } from 'node:crypto';
import journey from '../../../../content/worlds/journey/world.json';
import kingdom from '../../../../content/worlds/kingdom/world.json';
import { boardSlugs } from '@/domain/world';
import { localPatchBoardForVersion } from '@/domain/scene/local-patch-catalog';
import { assertPlaceable, cropOf, maskOf } from '@/domain/scene/local-patch-hides';
import { DETECTIVES_SCENE_VERSION, INTEGRATED_COLLECTION_VERSION } from '@/domain/scene/local-patch-versions';
import { checkNotice26, digest26, finishDispatch26, inventory26, stepNotice26, time26, type Catalog26, type Change26, type Dispatch26,
  type Frame26, type Notice26, type Ready26, type Receipt26 } from '@/domain/generation/planner/outbox26';

export type { BoardProjection26, Catalog26, Change26, Dispatch26, Frame26, Notice26,
  Ready26, Receipt26 } from '@/domain/generation/planner/outbox26';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const hash = (...v: unknown[]) => sha(JSON.stringify(v));

/** Offline catalog contract. These are authored envelopes and mission IDs.
 * A generated patch would additionally require its measured hit area and visual evidence. */
export function catalog26(world: Ready26['world'], level: Ready26['level']): Catalog26 {
  if (!['journey', 'kingdom'].includes(world) || !['explorers', 'detectives'].includes(level))
    throw Error('UNKNOWN_OFFLINE_CATALOG');
  const version = level === 'detectives' ? DETECTIVES_SCENE_VERSION : INTEGRATED_COLLECTION_VERSION;
  const boards = boardSlugs(world === 'journey' ? journey : kingdom).map(board => {
    const definition = localPatchBoardForVersion(board, version);
    if (!definition || definition.hides.length !== 3) throw Error('MISSING_OFFLINE_BOARD');
    assertPlaceable(definition, { width: 3840, height: 2160 });
    return { board, hides: definition.hides.map((hide, slot) => ({
      slot, position: hide.id, geometry: hash(board, version, definition.art, cropOf(hide), hide),
      click: hash(board, version, hide.targetId, maskOf(hide), hide.hint),
    })) };
  });
  return { version, boards, catalog: hash('offline-catalog/v1', world, level, version, boards) };
}

// Local synthetic messages contain fingerprints only. A single order cannot mint
// another initial ready notification by changing a recipient or revising the game.
function binding(r: Ready26) {
  const rows = inventory26(r, catalog26(r.world, r.level), sha);
  if (!rows) return null;
  const key = hash('offline-ready/v1', r.order);
  const manifest = hash(r.order, r.owner, r.ownerEpoch, r.authorizationEpoch, r.world, r.catalog,
    r.identity, r.policy, r.configSha256, rows.selections);
  const payload = hash(key, manifest, r.recipient, r.link.id, r.link.tokenSha256);
  return { key, manifest, payload, recipient: r.recipient, ownerEpoch: r.ownerEpoch,
    approved: rows.approved, uniquePositions: rows.uniquePositions };
}

/** Create-only, alongside the synthetic READY commit. All clocks are virtual seconds. */
export function freezeNotice26(r: Ready26, now = 0, deadline = now + 43_200): Notice26 | null {
  try {
    if (!time26(now) || !time26(deadline) || deadline <= now) return null;
    const pins = binding(r);
    if (!pins) return null;
    const notice: Notice26 = {
      key: pins.key, manifest: pins.manifest, payload: pins.payload, ownerEpoch: pins.ownerEpoch,
      authorizationEpoch: r.authorizationEpoch, recipient: pins.recipient, source: 'offline-ready/v1', createdAt: now, deadline, firstSent: null,
      attempts: 0, leaseUntil: 0, phase: 'PENDING', providerId: null, deliveredAt: null, receivedAt: null,
      followup: { owner: 'sender', checkAt: now, deadline, action: 'SEND' },
    };
    return checkNotice26(r, notice, now, pins) === 'SEND' ? notice : null;
  } catch { return null; }
}

/** transact locks the event and re-reads all contributing facts, applies next
 * atomically and returns only after commit. dispatch is a separate, durable,
 * local-only idempotency ledger. Never run network I/O in this transaction. */
export type OutboxPort26 = {
  kind: 'local-stub';
  transact(key: string, work: (frame: Frame26) => Promise<Change26>): Promise<Change26>;
  dispatch(message: Dispatch26): Promise<Receipt26 | null>;
};

/** One due turn. A lost transaction reply is never interpreted as a new
 * authorization. The persisted lease owns reconciliation across a restart. */
export async function runOutbox26(port: OutboxPort26, key: string): Promise<{ kind: Change26['kind'] }> {
  if (port.kind !== 'local-stub' || !digest26(key)) return { kind: 'FAULT' };
  const inspect = (frame: Frame26, claim?: Notice26) => {
    const { ready, notice, now } = frame;
    let current: ReturnType<typeof binding> = null;
    try { current = ready && binding(ready); }
    catch { /* Corrupt catalog, projection or link has no send authority. */ }
    return stepNotice26(frame, key, checkNotice26(ready, notice, now, current), claim);
  };
  // An adapter retry must reload the durable lease through a new run, never
  // invoke a previous transaction's callback against a saved frame.
  const once = async (work: (frame: Frame26) => Promise<Change26>) => {
    let open = true;
    try {
      return await port.transact(key, async frame => {
        if (!open) return { kind: 'FAULT', next: null };
        open = false;
        return work(frame);
      });
    } finally { open = false; }
  };
  let claim: Notice26 | null = null;
  try {
    const acquired = await once(async frame => {
      const result = inspect(frame);
      if (result.kind === 'SENDING' && result.next) claim = structuredClone(result.next);
      return result;
    });
    if (acquired.kind !== 'SENDING') return { kind: acquired.kind };
    if (!claim || !acquired.next) return { kind: 'FAULT' };
    const expected = claim;
    const committed = await once(async frame => {
      const checked = inspect(frame, expected);
      if (checked.kind !== 'SENDING') return checked;
      const { notice, now } = frame;
      let response: Receipt26 | null;
      try { response = await port.dispatch({ key, payload: notice.payload }); }
      catch { response = null; }
      return finishDispatch26(notice, now, response);
    });
    return { kind: committed.kind };
  } catch {
    return { kind: claim ? 'RECONCILE_DELIVERY' : 'FAULT' };
  }
}
