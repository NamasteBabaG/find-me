import { newChildAgeAllowed } from '../../child-appearance';
import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD, isCurrency } from '../../package';
import { verifiedRetryOrder, type SpendOrder } from '../../spend-policy';
import { duplicates } from './evidence';
import { CROP26, IMAGE26, identity26Route, type Image26Scope, type Selection26 } from './image26';
import { digest26, id26, type Catalog26 } from './outbox26';

/** Projection of Game with its ordered scenes, child profile and all orders
 * including accepted webhook events. Never a browser or redirect payload. */
export type Wizard26Order = SpendOrder & {
  id: string; gameId: string; amountAgorot: number; currency: string; packageTier: string;
  events: { orderId: string; provider: string; providerEventId: string; kind: string; payloadJson: string }[];
};
export type Wizard26Scene = { gameId: string; sceneSlug: string; sceneVersion: number; orderIndex: number };

/** Immutable, separately authorized enrollment of a new synthetic game.
 * No missing field is supplied from today's defaults or an existing V1 game. */
export type Wizard26Pin = {
  contract: 'offline-new-wizard26/v1'; source: 'synthetic'; trial: 'authorized-copy';
  gameId: string; ownerId: string; childProfileId: string; orderId: string; paidEventId: string;
  epoch: number; world: 'journey' | 'kingdom'; level: Image26Scope['level']; version: number;
  kingdomRelease?: string; catalog: string; atlas: string;
  identityPin: string; identityModel: string; artworkPin: string; allowedChanges: readonly string[];
};
export type Wizard26Facts = {
  game: {
    id: string; ownerId: string | null; childProfileId: string | null; styleVersion: string;
    status: string; paidAt: Date | null; deletedAt: Date | null; searchLevel: string | null;
    packageTier: string | null; sceneCount: number; scenes: Wizard26Scene[]; orders: Wizard26Order[];
    childProfile: null | {
      id: string; ownerId: string | null; ageYears: number | null; deletedAt: Date | null;
      originalPhotoAssetId: string | null; identityAssetId: string | null; photoCropJson: string | null;
    };
  };
  pin: Wizard26Pin; epoch: number; permitted: boolean; modelAvailable: boolean;
  /** The selected private source, or the already approved private sheet. */
  asset: { id: string; ownerId: string | null; type: string; visibility: string; status: string; deletedAt: Date | null; mimeType: string };
  selection: Selection26 | null;
  prior: null | (NonNullable<Image26Scope['prior']> & {
    epoch: number; assetId: string; childProfileId: string; sheetSha256: string; ageYears: number;
    /** This game's adoption of an already approved identity. */
    orderId: string; catalog: string;
  });
};
const date = (v: unknown) => v instanceof Date && Number.isFinite(v.getTime());

function record(text: string | null) {
  if (!text || text.length > 4096 || duplicates(text)) return null;
  const value: unknown = JSON.parse(text);
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function paid({ game: g, pin: p }: Wizard26Facts) {
  if (!date(g.paidAt) || !verifiedRetryOrder(g.orders, g.ownerId, 'mock')) return false;
  const order = g.orders[0]!;
  if (order.gameId !== g.id || order.id !== p.orderId || order.packageTier !== g.packageTier ||
      order.providerPaymentId !== 'mockpay_' + order.id || !date(order.paidAt) || order.refundedAt !== null ||
      !Number.isSafeInteger(order.amountAgorot) || order.amountAgorot <= 0 || !isCurrency(order.currency) ||
      order.events.some(event => event.orderId !== order.id)) return false;
  const event = order.events.find(e => e.kind === 'PAID')!;
  // The mock webhook handler persists the signed event body as payloadJson.
  // Its PAID event must belong to this exact charge, even after a restart.
  const body = record(event.payloadJson);
  return event.providerEventId === p.paidEventId && body?.eventId === event.providerEventId &&
    body.orderId === order.id && body.kind === 'PAID' && body.amountAgorot === order.amountAgorot &&
    body.currency === order.currency;
}

/** Pure checks against the separately reconstructed, versioned route. */
export function bindWizard26(f: Wizard26Facts, gameId: string, catalog: Catalog26): Image26Scope | null {
  const { game: g, pin: p, asset, selection, prior } = f;
  const child = g.childProfile;
  if (!child || p.contract !== 'offline-new-wizard26/v1' || p.source !== 'synthetic' ||
      p.trial !== 'authorized-copy' || ![gameId,p.ownerId,p.childProfileId,p.orderId,asset.id].every(id26) ||
      p.gameId !== gameId || g.id !== gameId || p.ownerId !== g.ownerId || g.childProfileId !== p.childProfileId ||
      child.id !== g.childProfileId || child.ownerId !== p.ownerId || child.deletedAt !== null ||
      !newChildAgeAllowed(child.ageYears) || g.deletedAt !== null || !['PAID','AVATAR_GENERATING'].includes(g.status) ||
      g.packageTier !== 'ONE_WORLD' || g.styleVersion !== 'local-patch-world-v1' || !paid(f) ||
      f.permitted !== true || f.epoch !== p.epoch || !Number.isSafeInteger(p.epoch) || p.epoch < 1 ||
      asset.ownerId !== g.ownerId || asset.visibility !== 'PRIVATE' || asset.status !== 'READY' || asset.deletedAt !== null ||
      p.identityPin !== CROP26.version || p.identityModel !== IMAGE26 || p.artworkPin !== IMAGE26 ||
      !digest26(p.atlas) || !digest26(p.catalog) || catalog.catalog !== p.catalog || catalog.version !== p.version ||
      g.searchLevel !== p.level ||
      g.sceneCount !== BOARDS_PER_WORLD || g.scenes.length !== BOARDS_PER_WORLD ||
      catalog.boards.length !== BOARDS_PER_WORLD || new Set(g.scenes.map(s => s.sceneSlug)).size !== BOARDS_PER_WORLD ||
      !catalog.boards.every(({ board, hides }, i) => {
        const row = g.scenes[i];
        return row?.gameId === gameId && row.sceneSlug === board && row.orderIndex === i && row.sceneVersion === p.version &&
          hides.length === MISSIONS_PER_BOARD && new Set(hides.map(h => h.position)).size === MISSIONS_PER_BOARD;
      })) return null;

  // An existing sheet cannot silently turn into a new purchase if its
  // approval, ownership or bytes are missing. Reuse does not need the photo.
  if (!Array.isArray(p.allowedChanges)) return null;
  if (prior !== null) {
    if (selection !== null || asset.type !== 'IDENTITY_SHEET' || asset.mimeType !== 'image/png' ||
        child.identityAssetId !== asset.id || prior.orderId !== p.orderId || prior.catalog !== catalog.catalog ||
        prior.assetId !== asset.id || prior.childProfileId !== child.id || prior.epoch !== f.epoch ||
        prior.ageYears !== child.ageYears || !digest26(prior.sheetSha256) || p.allowedChanges.length !== 0) return null;
  } else {
    const box = record(child.photoCropJson);
    if (child.identityAssetId !== null || asset.type !== 'ORIGINAL_PHOTO' || child.originalPhotoAssetId !== asset.id ||
        !selection || !box || Object.keys(box).length !== 4 || selection.ageYears !== child.ageYears ||
        !(['x','y','w','h'] as const).every(key => box[key] === selection[key]) ||
        p.allowedChanges[0] !== CROP26.version || !(p.allowedChanges.length === 1 ||
          p.allowedChanges.length === 2 && p.allowedChanges[1] === CROP26.replacement)) return null;
  }
  const scope: Image26Scope = {
    source: p.source, trial: p.trial, worldId: gameId, epoch: f.epoch, world: p.world, level: p.level,
    version: p.version, ...(p.kingdomRelease === undefined ? {} : { kingdomRelease: p.kingdomRelease }),
    catalog: p.catalog, atlas: p.atlas,
    verified: true, permitted: true, modelAvailable: f.modelAvailable, identityPin: p.identityPin,
    identityModel: p.identityModel, artworkPin: p.artworkPin, prior, selection: selection ?? undefined,
  };
  return identity26Route(scope) === (prior ? 'REUSE' : 'CREATE') ? scope : null;
}
