import { createHash } from 'node:crypto';
import { kingdomRelease26 } from '@/domain/generation/planner/image26';
import type { BoardFacts } from '@/domain/generation/planner/approval26';
import { catalog26, type Ready26 } from '../../decision-replay/outbox26';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const raw = JSON.stringify({ identity: 'ok', age: 'ok', face: 'ok', anatomy: 'ok', style: 'ok',
  difficulty: 'ok', hitArea: 'ok', composition: 'ok', seam: 'none', play: 'clear', zoom: 'clear', reason: '' });

/** Real board contracts, synthetic approvals and synthetic storage observations only.
 * A PostgreSQL test must re-read facts::text and use the database approval seals. */
export function ready26(world: Ready26['world'] = 'journey', level: Ready26['level'] = 'detectives',
    order = 'synthetic-game-26', identity = sha(order + '-identity')): Ready26 {
  const { catalog, boards, version } = catalog26(world, level);
  const scope = { order, world, ownerEpoch: 2, authorizationEpoch: 3, identity, policy: 'strict' };
  const owner = 'synthetic-owner';
  const assets: Ready26['assets'][number][] = [];
  const projections = boards.map(({ board, hides }) => {
    const candidates = hides.map(({ slot, position, click, geometry }) => {
      const key = 'candidate-' + position, asset = 'asset-' + position, receipt = 'resp_review-' + position;
      const pixels = sha(order + '-' + asset);
      const current = { ...scope, asset, assetEpoch: 1, geometry, click, pixels };
      const reviewed = { ...current, board, catalog, version, slot, position, receipt };
      assets.push({ id: asset, order, owner, epoch: 1, access: 'GAME', reachable: true, authorized: true, pixels });
      return { key, slot, position, current, reviewed, receipt, settled: true, stored: true, raw };
    });
    const facts: BoardFacts = { ...scope, source: 'synthetic', contract: 'offline-approval/v1', board,
      revision: 1, paid: true, allowed: true, catalog, version, level, candidates, triples: [hides.map(h => h.position)] };
    const snapshot = JSON.stringify(facts), seal = sha(snapshot);
    return { snapshot, claims: candidates.map(({ key, slot, position }) => ({ key, slot, position, seal })) };
  });
  return { ...scope, source: 'synthetic', owner, catalog, level, version,
    release: kingdomRelease26(world, level) ?? null,
    configSha256: sha(order + '-config'), verified: true, permitted: true, cancelled: false, deleted: false,
    refunded: false, refundUnknown: false, status: 'READY', recipient: sha(owner + '-destination'),
    link: { order, id: 'synthetic-player', kind: 'PLAYER', active: true, revoked: false, expiresAt: null,
      tokenSha256: sha(order + '-player'), verifiedTokenSha256: sha(order + '-player') },
    boards: projections, assets };
}
