import { createHash } from 'node:crypto';
import { CROP26, type Image26Scope } from '@/domain/generation/planner/image26';
import { WorldBudgetError } from '@/domain/generation/world-budget';
import { time26 } from '@/domain/generation/planner/outbox26';
import { bindWizard26, type Wizard26Facts } from '@/domain/generation/planner/wizard26';
import type { CharacterInput } from '@/infra/generation/types';
import { checkPhoto } from '../../asset.service';
import { normalizeBoardWizardIdentity } from '../board-wizard-identity';
import type { Intent } from './dispatch';
import { progressIdentity26, type Recovery26 } from './identity-loss26';
import { catalog26 } from './outbox26';

export type { Wizard26Facts, Wizard26Order, Wizard26Pin, Wizard26Scene } from '@/domain/generation/planner/wizard26';

/** Offline composition only. Read the immutable enrollment and current game
 * together. The receipt reader supplies only separately approved prior sheets.
 * Asset bytes are fetched lazily, after the order and route have passed. */
export type Wizard26Boundary = Omit<Recovery26, 'current'> & {
  readWizard(gameId: string): Promise<Wizard26Facts | null>;
  readPrivateAsset(assetId: string): Promise<Buffer | null>;
  readAtlas(digest: string): Promise<Buffer | null>;
};

export function wizard26Scope(facts: Wizard26Facts, gameId: string): Image26Scope | null {
  try {
    return bindWizard26(facts, gameId, catalog26(facts.pin.world, facts.pin.level));
  } catch { return null; } // missing release, corrupt webhook or crop
}

/** Identity26 already fingerprints the exact wire data. The durable dispatch
 * gate also binds the commercial and legal authority, which never goes on
 * that wire. A reassigned order cannot replay even an identical image. */
export function wizardBinding26(f: Wizard26Facts, scope: Image26Scope) {
  const p = f.pin, o = f.game.orders[0]!;
  return createHash('sha256').update(JSON.stringify([
    p.contract, p.ownerId, p.childProfileId, p.orderId, p.paidEventId, o.amountAgorot, o.currency,
    o.paidAt, f.game.paidAt, f.asset.id, f.asset.mimeType, p.allowedChanges, scope,
  ])).digest('hex');
}

async function source(deps: Wizard26Boundary, f: Wizard26Facts): Promise<CharacterInput | null> {
  const bytes = await deps.readPrivateAsset(f.asset.id);
  if (!bytes) throw Error('ASSET_MISSING');
  if (f.prior) {
    const portrait = await normalizeBoardWizardIdentity(Buffer.from(bytes));
    if (portrait.sourceSha256 !== f.prior.sheetSha256) throw Error('SHEET_CHANGED');
    return null;
  }
  const originalPhoto = Buffer.from(bytes);
  const photo = await checkPhoto(originalPhoto, f.asset.mimeType);
  if (!photo.ok || f.asset.mimeType !== photo.mimeType) throw Error('SOURCE_CHANGED');
  const atlas = await deps.readAtlas(f.pin.atlas);
  if (!atlas || !f.selection) throw Error('INPUT_MISSING');
  const { x, y, w, h, ageYears } = f.selection;
  // prepare26 verifies the photo, normalized selection and atlas hashes
  // independently. The provider prompt never needs the child's name.
  return {
    originalPhoto, mimeType: photo.mimeType, childName: '', ageYears, crop: { x, y, w, h },
    styleRef: Buffer.from(atlas),
    qaStyleContract: { version: CROP26.style, catalogSha256: f.pin.catalog, atlasSha256: f.pin.atlas },
  };
}

/** Single entry for a new synthetic wizard order or its next wake. No
 * production route, status transition, implicit V1 fallback or publication. */
export async function progressWizard26(deps: Wizard26Boundary, gameId: string,
    times: { checkAt: number; deadline: number }) {
  const stop = { kind: 'STOP' } as const;
  const firstTimes = { ...times };
  const { client, ledger } = deps;
  if (client.kind !== 'offline') return stop;
  const facts = structuredClone(await deps.readWizard(gameId));
  const scope = facts && wizard26Scope(facts, gameId);
  if (!facts || !scope) return stop;
  const binding = wizardBinding26(facts, scope);
  const bind = (i: Intent): Intent => ({ ...i, policy: i.policy + ':' + binding });
  const inTime = (now: number, i: Intent) => time26(now) && now < i.checkAt;
  let stale = false, issued: Intent | null = null;
  async function current() {
    if (stale) return false;
    const fresh = await deps.readWizard(gameId);
    const next = fresh && wizard26Scope(fresh, gameId);
    if (!fresh || !next || binding !== wizardBinding26(fresh, next)) stale = true;
    return !stale;
  }
  const input = await source(deps, facts).catch(() => false as const);
  if (input === false) return { kind: 'FAULT', reason: 'UNVERIFIED_WIZARD_ASSET' } as const;
  const canReplace = facts.pin.allowedChanges.includes(CROP26.replacement);
  // Only a rejected pre-send reservation may enter this branch. Never
  // reclassify a lost issue/write or a disputed settlement as a free retry.
  const refused = new Error('ECONOMIC_GATE_CLOSED');
  let budgetTimes = firstTimes;
  async function hold<T>(work: () => Promise<T>, window: typeof firstTimes) {
    try { return await work(); }
    catch (error) {
      if (!(error instanceof WorldBudgetError) || !['world_held','cap_exceeded'].includes(error.code)) throw error;
      budgetTimes = window;
      throw refused;
    }
  }
  const result = await progressIdentity26({
    store: deps.store, now: () => deps.now(), current,
    ledger: {
      readRequest: ledger.readRequest.bind(ledger), settle: ledger.settle.bind(ledger),
      markUnknown: ledger.markUnknown.bind(ledger),
      async reserve(worldId, intent) {
        if (!await current()) return { acquired: false };
        return hold(() => ledger.reserve(worldId, intent), firstTimes);
      },
    },
    gate: {
      async prepare(i) { if (await current()) await deps.gate.prepare(bind(i)); },
      read: i => deps.gate.read(bind(i)),
      async issue(i) {
        if (!await current() || !inTime(deps.now(), i) || !await deps.gate.issue(bind(i))) return false;
        issued = i;
        return true;
      },
      close: (i, payload) => deps.gate.close(bind(i), payload),
    },
    markUnknownIfPending: i => deps.markUnknownIfPending(bind(i)),
    investigation: async first => canReplace ? deps.investigation(first) : null,
    reserveReplacement: async (first, grant, i) =>
      canReplace && await current() && hold(() => deps.reserveReplacement(first, grant, bind(i)), i),
    client: {
      kind: 'offline', authority: client.authority?.bind(client),
      async edit(endpoint, body, signal) {
        // The provider grant itself is asynchronous. Recheck *after* it,
        // immediately before the only edit, including cancellation at issue.
        const permit = issued;
        issued = null;
        if (!permit || await deps.gate.read(bind(permit)) !== 'ISSUED' ||
            !await current() || signal.aborted || !inTime(deps.now(), permit) ||
            deps.client !== client || client.kind !== 'offline' || endpoint !== CROP26.endpoint) {
          stale = true;
          throw Error('WIZARD_DISPATCH_REVOKED');
        }
        return client.edit(endpoint, body, signal);
      },
    },
  }, scope, input, firstTimes).catch((error:unknown) => {
    if (error !== refused) throw error;
    const { checkAt, deadline } = budgetTimes;
    const now = deps.now();
    if (!time26(now) || !time26(checkAt) || !time26(deadline) || now >= checkAt || checkAt >= deadline)
      return { kind:'service', reason:'BUDGET_WINDOW_CLOSED' } as const;
    return { kind:'wait', owner:'reconciler', reason:'BUDGET_RECHECK', checkAt, deadline } as const;
  });
  if (stale) return stop;
  if (result.kind === 'stop' && result.reason === 'DISPATCH_WINDOW_CLOSED')
    return { kind:'service', reason:result.reason } as const;
  return result;
}
