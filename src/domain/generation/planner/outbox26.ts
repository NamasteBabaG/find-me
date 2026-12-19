import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD } from '../../package';
import { admission, eligibleApproval, type BoardFacts, type Claim } from './approval26';
import { duplicates } from './evidence';
import { kingdomRelease26 } from './image26';
import { deliveryDecision } from './delivery';

/** Exact serialization read by approval-store, including PostgreSQL jsonb spacing. */
export type BoardProjection26 = { snapshot: string; claims: readonly Claim[] };
export type Ready26 = {
  source: 'synthetic'; order: string; owner: string; ownerEpoch: number; authorizationEpoch: number;
  world: 'journey' | 'kingdom'; level: BoardFacts['level']; version: number; release: string | null;
  catalog: string; identity: string; policy: string; configSha256: string;
  verified: boolean; permitted: boolean; cancelled: boolean; deleted: boolean;
  refunded: boolean; refundUnknown: boolean; status: 'READY' | 'DELIVERED';
  recipient: string; // digest of the current verified owner's destination, never a fallback
  link: { id: string; order: string; kind: 'PLAYER'; active: boolean; revoked: boolean;
    expiresAt: number | null; tokenSha256: string; verifiedTokenSha256: string };
  boards: readonly BoardProjection26[];
  assets: readonly { id: string; order: string; owner: string; epoch: number; access: 'GAME';
    authorized: boolean; reachable: boolean; pixels: string }[];
};
export type Catalog26 = {
  version: number; catalog: string;
  boards: { board: string; hides: { slot: number; position: string; geometry: string; click: string }[] }[];
};
export type Dispatch26 = { key: string; payload: string };
export type Receipt26 = Dispatch26 & { providerId: string; kind: 'ACCEPTED' | 'SERVER_RECEIVED' };
export type Notice26 = Dispatch26 & {
  source: 'offline-ready/v1'; manifest: string; ownerEpoch: number; authorizationEpoch: number; recipient: string;
  createdAt: number; deadline: number; firstSent: number | null; attempts: number; leaseUntil: number;
  phase: 'PENDING' | 'SENDING' | 'UNKNOWN' | 'HELD' | 'TRACK' | 'SERVER_RECEIVED' | 'CANCELLED' | 'SERVICE';
  providerId: string | null; deliveredAt: number | null; receivedAt: number | null;
  followup: { owner: 'sender' | 'reconciler' | 'support'; checkAt: number; deadline: number;
    action: 'SEND' | 'RECONCILE_PAYMENT' | 'RECOVER_ASSETS' | 'RECONCILE_DELIVERY' | 'TRACK' | 'SERVICE' } | null;
};
export type Frame26 = { notice: Notice26; ready: Ready26 | null; now: number; events: readonly Receipt26[] };
export type Change26 = { next: Notice26 | null; kind: Notice26['phase'] | 'BUSY' | 'WAIT' | 'FAULT'
  | 'RECONCILE_PAYMENT' | 'RECOVER_ASSETS' | 'RECONCILE_DELIVERY' };
export const digest26 = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
export const id26 = (x: unknown): x is string => typeof x === 'string' && /^[a-z0-9_-]{1,80}$/i.test(x);
export const time26 = (x: number) => Number.isSafeInteger(x) && x >= 0;
const validEpochs = (scope: Pick<Ready26, 'ownerEpoch' | 'authorizationEpoch'>) =>
  [scope.ownerEpoch, scope.authorizationEpoch].every(e => Number.isSafeInteger(e) && e > 0);

/** A projection cannot authorize its own board list, alternative placement or
 * bytes. Join committed claims to the catalog AND independently read GAME assets. */
export function inventory26(r: Ready26, catalog: Catalog26, sha: (raw: string) => string) {
  const count = BOARDS_PER_WORLD * MISSIONS_PER_BOARD;
  if (!validEpochs(r) || r.version !== catalog.version || r.catalog !== catalog.catalog ||
      r.release !== (kingdomRelease26(r.world, r.level) ?? null) ||
      ![r.order, r.owner, r.policy].every(id26) || ![r.identity, r.configSha256].every(digest26) ||
      !Array.isArray(r.assets) || r.assets.length !== count ||
      !Array.isArray(r.boards) || r.boards.length !== BOARDS_PER_WORLD) return null;
  const assets = new Map(r.assets.map(a => [a.id, a]));
  const projections = new Map<string, { facts: BoardFacts; seal: string; claims: readonly Claim[] }>();
  for (const { snapshot, claims } of r.boards) {
    if (typeof snapshot !== 'string' || snapshot.length > 250_000 || duplicates(snapshot) ||
        !Array.isArray(claims) || claims.length !== MISSIONS_PER_BOARD) return null;
    const facts: BoardFacts = JSON.parse(snapshot);
    if (facts.world !== r.world || facts.order !== r.order || facts.level !== r.level ||
        facts.version !== r.version || facts.policy !== r.policy || facts.catalog !== r.catalog ||
        facts.identity !== r.identity || facts.ownerEpoch !== r.ownerEpoch ||
        facts.authorizationEpoch !== r.authorizationEpoch) return null;
    projections.set(facts.board, { facts, claims, seal: sha(snapshot) });
  }
  const positions = new Set<string>(), pixels = new Set<string>();
  const selections = [];
  for (const board of catalog.boards) {
    const projection = projections.get(board.board);
    if (!projection) return null;
    const { facts, claims, seal } = projection;
    const occupied: Claim[] = [];
    for (const hide of board.hides) {
      const claim = claims.find(c => c.slot === hide.slot);
      if (!claim || claim.position !== hide.position || admission(facts, occupied, claim, seal) !== 'ADMIT') return null;
      const pick = eligibleApproval(facts, claim.key);
      if (!pick || pick.slot !== hide.slot || pick.position !== hide.position) return null;
      const binding = facts.candidates.find(c => c.key === pick.key)!.current;
      const asset = assets.get(binding.asset);
      if (!asset || asset.order !== r.order || asset.owner !== r.owner || asset.access !== 'GAME' ||
          asset.authorized !== true || asset.reachable !== true || asset.epoch !== binding.assetEpoch ||
          asset.pixels !== binding.pixels || binding.geometry !== hide.geometry || binding.click !== hide.click) return null;
      assets.delete(asset.id);
      positions.add(hide.position);
      pixels.add(asset.pixels);
      occupied.push(claim);
      selections.push([board.board, seal, hide.slot, hide.position, claim.key, asset.id, asset.epoch, asset.pixels]);
    }
  }
  if (positions.size !== count || pixels.size !== count || selections.length !== count || assets.size) return null;
  return { selections, approved: selections.length, uniquePositions: positions.size };
}

type Pins = Dispatch26 & { manifest: string; recipient: string; approved: number; uniquePositions: number };
export function checkNotice26(r: Ready26 | null, n: Notice26, now: number, current: Pins | null) {
  if (!r || r.source !== 'synthetic' || (r.status !== 'READY' && !(r.status === 'DELIVERED' && n.deliveredAt !== null)) ||
      r.permitted !== true || r.cancelled !== false || r.deleted !== false || r.verified !== true || r.refunded !== false ||
      !validEpochs(r) || r.ownerEpoch !== n.ownerEpoch || r.authorizationEpoch !== n.authorizationEpoch ||
      !digest26(r.recipient) || r.recipient !== n.recipient || !r.link || !id26(r.link.id) ||
      r.link.order !== r.order || r.link.kind !== 'PLAYER' || r.link.active !== true || r.link.revoked !== false ||
      !digest26(r.link.tokenSha256) || r.link.verifiedTokenSha256 !== r.link.tokenSha256 ||
      (r.link.expiresAt !== null && (!time26(r.link.expiresAt) || r.link.expiresAt <= now))) return 'STOP';
  if (r.refundUnknown !== false) return 'RECONCILE_PAYMENT';
  if (!current) return 'RECOVER_ASSETS';
  if (current.manifest !== n.manifest) return 'REAUTHORIZE';
  return deliveryDecision({
    now, authorized: r.permitted, verified: r.verified, refunded: r.refunded, refundUnknown: r.refundUnknown,
    ownerEpoch: r.ownerEpoch, expectedEpoch: n.ownerEpoch, manifest: current.manifest, expectedManifest: n.manifest,
    recipient: current.recipient, expectedRecipient: n.recipient, currentPayload: current.payload, storedPayload: n.payload,
    frozenKey: n.key, lastKey: current.key, firstSent: n.firstSent, accepted: n.deliveredAt !== null,
    received: n.receivedAt !== null, eligibleLink: true, reachable: true, approved: current.approved,
    uniquePositions: current.uniquePositions,
  });
}

// Match the existing notice worker's conservative retention guard, attempt cap and lease.
const retryWindow = 23 * 3600, attempts = 3, lease = 60;
const unchanged = (kind: Change26['kind']): Change26 => ({ kind, next: null });

/** Cross-check the complete row before interpreting an empty receipt as permission.
 * In particular a TRACK timer cannot become an UNKNOWN retry after a partial write. */
function valid(n: Notice26, key: string, now: number) {
  const { firstSent, deliveredAt, receivedAt, providerId, leaseUntil, deadline, followup: f } = n;
  if (n.source !== 'offline-ready/v1' || key !== n.key || !validEpochs(n) ||
      ![key, n.manifest, n.payload, n.recipient].every(digest26) ||
      ![now, n.createdAt, deadline, n.attempts, leaseUntil].every(time26) ||
      n.createdAt > now || deadline <= n.createdAt || n.attempts > attempts ||
      (firstSent === null) !== (n.attempts === 0) ||
      (firstSent !== null && (!time26(firstSent) || firstSent < n.createdAt || firstSent >= deadline ||
        now - firstSent < (n.attempts - 1) * lease)) ||
      (n.phase !== 'SENDING' && leaseUntil !== 0) ||
      (providerId !== null && (firstSent === null || !id26(providerId)))) return false;
  for (const t of [deliveredAt, receivedAt]) {
    if (t !== null && (!time26(t) || firstSent === null || providerId === null || t < firstSent || t > now)) return false;
  }
  if (receivedAt !== null && deliveredAt !== null && receivedAt < deliveredAt) return false;
  if (f !== null && (!f || !time26(f.checkAt) || !time26(f.deadline) ||
      f.checkAt < (firstSent ?? n.createdAt) || f.checkAt > f.deadline)) return false;
  const reconcile = f?.owner === 'reconciler' && f.deadline === deadline;
  const blocked = reconcile && (f.action === 'RECOVER_ASSETS' || f.action === 'RECONCILE_PAYMENT');
  const recovery = reconcile && f.action === 'RECONCILE_DELIVERY';
  const service = f?.owner === 'support' && f.action === 'SERVICE' && f.deadline === f.checkAt && f.checkAt <= now;
  const earliestRetry = Math.min(deadline, (firstSent ?? n.createdAt) + Math.max(n.attempts, 1) * lease);
  switch (n.phase) {
    case 'PENDING':
      return firstSent === null && ((f?.owner === 'sender' && f.action === 'SEND' &&
        f.checkAt === n.createdAt && f.deadline === deadline) || (blocked && f.checkAt >= earliestRetry));
    case 'SENDING':
      return firstSent !== null && providerId === null && recovery && f.checkAt === leaseUntil &&
        leaseUntil >= earliestRetry && leaseUntil <= Math.min(deadline, now + lease, firstSent + retryWindow);
    case 'UNKNOWN':
      return firstSent !== null && providerId === null && n.attempts < attempts &&
        (blocked || recovery) && f.checkAt >= earliestRetry;
    case 'HELD':
      return providerId !== null && deliveredAt === null && blocked;
    case 'TRACK':
      return deliveredAt !== null && receivedAt === null && reconcile && f.action === 'TRACK' && f.checkAt >= deliveredAt;
    case 'SERVER_RECEIVED':
      return deliveredAt !== null && receivedAt !== null && f === null;
    case 'CANCELLED':
      return providerId === null && firstSent !== null ? recovery || service : f === null;
    case 'SERVICE':
      return service;
    default:
      return false;
  }
}

function support(n: Notice26, now: number): Change26 {
  return { kind: 'SERVICE', next: { ...n, phase: 'SERVICE', leaseUntil: 0,
    followup: { owner: 'support', action: 'SERVICE', checkAt: now, deadline: now } } };
}

function follow(n: Notice26, now: number, action: 'RECONCILE_PAYMENT' | 'RECOVER_ASSETS' | 'RECONCILE_DELIVERY'): Change26 {
  if (now >= n.deadline) return support(n, now);
  return { kind: action, next: { ...n, phase: n.providerId ? 'HELD' : n.firstSent === null ? 'PENDING' : 'UNKNOWN', leaseUntil: 0,
    followup: { owner: 'reconciler', action, checkAt: Math.min(n.deadline, now + lease), deadline: n.deadline } } };
}

/** Server evidence implies provider acknowledgement. Duplicate or reversed
 * events cannot reset the first timestamps. Neither event attests inbox placement. */
function mergeReceipts(n: Notice26, now: number, events: readonly Receipt26[]) {
  let providerId = n.providerId, receivedAt = n.receivedAt;
  for (const event of events) {
    if (n.firstSent === null || !event || event.key !== n.key || event.payload !== n.payload ||
        !id26(event.providerId) || (providerId !== null && providerId !== event.providerId) ||
        (event.kind !== 'ACCEPTED' && event.kind !== 'SERVER_RECEIVED')) return null;
    providerId = event.providerId;
    if (event.kind === 'SERVER_RECEIVED') receivedAt ??= now;
  }
  return { ...n, providerId, receivedAt };
}

function acknowledge(n: Notice26, now: number): Change26 {
  const phase = n.receivedAt === null ? 'TRACK' : 'SERVER_RECEIVED';
  const recorded = { ...n, leaseUntil: 0, deliveredAt: n.deliveredAt ?? n.receivedAt ?? now };
  if (phase === 'TRACK' && now >= n.deadline) return support(recorded, now);
  return { kind: phase, next: { ...recorded, phase, followup: phase === 'TRACK' ?
    { owner: 'reconciler', checkAt: Math.min(now + lease, n.deadline), deadline: n.deadline, action: 'TRACK' } : null } };
}

export function finishDispatch26(n: Notice26, now: number, answer: Receipt26 | null): Change26 {
  if (answer === null) return n.attempts >= attempts ? support(n, now) : follow(n, now, 'RECONCILE_DELIVERY');
  const merged = mergeReceipts(n, now, [answer]);
  return merged ? acknowledge(merged, now) : support(n, now);
}

/** A lease is not send authority. The second pass requires the identical
 * monotone attempt and all current business facts in the locked frame. */
export function stepNotice26(frame: Frame26, key: string, decision: ReturnType<typeof checkNotice26>,
    claim?: Notice26): Change26 {
  const { notice: original, now, events } = frame;
  if (!valid(original, key, now) || decision === 'FAULT') return unchanged('FAULT');
  if (claim && (original.phase !== 'SENDING' || original.attempts !== claim.attempts ||
      original.leaseUntil !== claim.leaseUntil || original.firstSent !== claim.firstSent || original.leaseUntil <= now ||
      original.deadline !== claim.deadline || original.createdAt !== claim.createdAt || original.key !== claim.key ||
      original.ownerEpoch !== claim.ownerEpoch || original.authorizationEpoch !== claim.authorizationEpoch ||
      original.recipient !== claim.recipient ||
      original.manifest !== claim.manifest || original.payload !== claim.payload)) return unchanged('BUSY');
  const cancelled = original.phase === 'CANCELLED' || decision === 'STOP' || decision === 'REAUTHORIZE';
  const merged = Array.isArray(events) ? mergeReceipts(original, now, events) : null;
  if (!merged && !cancelled) {
    // A conflicting event must not silently restore eligibility when the queue
    // drains. Keep a confirmed delivery intact and park any possible dispatch.
    if (original.providerId !== null || original.phase === 'SERVICE') return unchanged('FAULT');
    return { ...support(original, now), kind: 'FAULT' };
  }
  let n = merged ?? original;
  // This owner can prove that its own reserved attempt never reached the stub.
  // An abandoned lease or an earlier unknown attempt has no such proof.
  if (claim && !n.providerId && (decision === 'STOP' || decision === 'REAUTHORIZE' ||
      decision === 'RECOVER_ASSETS' || decision === 'RECONCILE_PAYMENT')) {
    n = { ...n, attempts: n.attempts - 1, firstSent: n.attempts === 1 ? null : n.firstSent };
  }
  if (cancelled) {
    // Reconcile a possible earlier effect without restoring any send authority.
    if (n.phase === 'CANCELLED' && original.providerId === n.providerId && original.receivedAt === n.receivedAt &&
        (!n.followup || n.followup.owner === 'support' || n.followup.checkAt > now)) return unchanged('CANCELLED');
    const uncertain = n.providerId === null && n.attempts > 0;
    return { kind: 'CANCELLED', next: { ...n, phase: 'CANCELLED', leaseUntil: 0,
      followup: !uncertain ? null : now >= n.deadline
        ? { owner: 'support', action: 'SERVICE', checkAt: now, deadline: now }
        : { owner: 'reconciler', action: 'RECONCILE_DELIVERY', checkAt: Math.min(now + lease, n.deadline), deadline: n.deadline } } };
  }
  if (n.providerId !== null) {
    if (n.deliveredAt === null && (decision === 'RECOVER_ASSETS' || decision === 'RECONCILE_PAYMENT')) {
      if (n.phase === 'SERVICE' && original.providerId === n.providerId && original.receivedAt === n.receivedAt)
        return unchanged('SERVICE');
      return follow(n, now, decision);
    }
    if (n.phase === 'SERVER_RECEIVED' || (n.phase === 'TRACK' && n.receivedAt === null && n.followup && n.followup.checkAt > now) ||
        (n.phase === 'SERVICE' && n.receivedAt === null && n.deliveredAt !== null)) return unchanged(n.phase);
    return acknowledge(n, now);
  }
  if (n.phase === 'SERVICE') return unchanged('SERVICE');
  if (!claim && n.leaseUntil > now) return unchanged('BUSY');
  if (now >= n.deadline || (!claim && n.attempts >= attempts) ||
      (n.firstSent !== null && now - n.firstSent >= retryWindow)) return support(n, now);
  if (!claim && n.followup && n.followup.checkAt > now) return unchanged('WAIT');
  if (decision === 'RECOVER_ASSETS' || decision === 'RECONCILE_PAYMENT') return follow(n, now, decision);
  if (decision !== 'SEND' && decision !== 'RETRY_SAME_KEY') return unchanged('FAULT');
  if (claim) return unchanged('SENDING');
  const firstSent = n.firstSent ?? now;
  const leaseUntil = Math.min(now + lease, n.deadline, firstSent + retryWindow);
  return { kind: 'SENDING', next: { ...n, phase: 'SENDING', attempts: n.attempts + 1, firstSent, leaseUntil,
    followup: { owner: 'reconciler', action: 'RECONCILE_DELIVERY', checkAt: leaseUntil, deadline: n.deadline } } };
}
