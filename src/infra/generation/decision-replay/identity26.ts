import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { isSafeFixedSourceRequestId } from '../fixed-source-diagnostics';
import { duplicates } from '@/domain/generation/planner/evidence';
import { canEditSelection26, selectedInput26, type EditAuthority26 } from './selection26';
import { IDENTITY26 as pin, CROP26, IMAGE26, identity26Route, usage26, type Image26Scope } from '@/domain/generation/planner/image26';
import type { WorldChargeEvidence } from '@/domain/generation/world-budget';
import type { CharacterInput, CharacterOutput } from '../types';
import { AVATAR_SIZE, avatarFromSheet } from '../avatar-cut';
import { characterPrompt } from '../character-prompt';
import { prepareCharacterPhoto } from '../openai';
import { isSunburstImagePolicy, LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256 } from '../openai-local-patch';

export type Image26Client = Readonly<{
  kind: 'offline'; authority?: EditAuthority26; edit(endpoint: typeof pin.endpoint, payload: string, signal: AbortSignal): Promise<Response>;
}>;
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const limit = 8 * 1024 * 1024;
// A typed, metadata-only loss record. It is never opened as an image.
const absent = Buffer.from('identity-sheet/sunburst-2.6/receipt-without-pixels/v1');
// Pre-upgrade loss receipts are ambiguous. Only an explicit, empty completion
// can enter the separate investigation flow. It still cannot authorize a retry.
const empty = Buffer.from('identity-sheet/sunburst-2.6/empty-completion/v1');
const denied = Buffer.from('identity-sheet/sunburst-2.6/refused/v1');
export const emptyReceiptHash = hash(empty);
async function bounded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let stop!: () => void;
  const deadline = new Promise<never>((_,reject) => {
    stop = () => reject(Error('TIME_LIMIT'));
    signal.addEventListener('abort', stop, {once:true});
  });
  try { return await Promise.race([work(),deadline]); }
  finally { signal.removeEventListener('abort',stop); }
}
const prepared = (bytes: Buffer) => sharp(bytes, { limitInputPixels: 1024 * 1024, failOn: 'warning' });
async function square(bytes: Buffer) {
  if (!bytes.length || bytes.length > limit) throw Error('SIZE');
  const m = await prepared(bytes).metadata();
  if (m.format !== 'png' || m.width !== 1024 || m.height !== 1024 || (m.pages ?? 1) !== 1 ||
      (m.orientation ?? 1) !== 1) throw Error('SHEET');
  await prepared(bytes).raw().toBuffer(); // header-only PNGs are not usable sheets
}

export async function prepare26(snapshot: Image26Scope, input: CharacterInput) {
  const scope = structuredClone(snapshot);
  const restricted = scope.identityPin === CROP26.version;
  const profile = restricted ? CROP26 : pin;
  if (identity26Route(scope) !== 'CREATE' || input.identityRepair || !Number.isInteger(input.ageYears) ||
      !input.ageYears || input.ageYears < 1 || input.ageYears > 17) throw Error('CONTRACT');
  const style = input.qaStyleContract, atlas = input.styleRef && Buffer.from(input.styleRef);
  if (!atlas || style?.version !== profile.style || style.catalogSha256 !== scope.catalog ||
      style.atlasSha256 !== scope.atlas || hash(atlas) !== scope.atlas) throw Error('ATLAS');
  const paint = LOCAL_PATCH_SUNBURST_IMAGE_POLICY;
  if (!isSunburstImagePolicy(paint) || paint.model !== IMAGE26 || paint.quality !== 'high' ||
      paint.complexity !== 'low' || paint.rateCard.id !== pin.rateCard) throw Error('PAINT');
  const prompt = characterPrompt({ styled: true, ageYears: input.ageYears, qaStyleContractVersion: profile.style });
  const photo = Buffer.from(input.originalPhoto), crop = input.crop && { ...input.crop };
  const role = { ...input, originalPhoto: photo, crop };
  await square(atlas);
  const images = restricted ? [await selectedInput26(scope, role), atlas]
    : [await prepareCharacterPhoto(photo, crop), atlas, await prepareCharacterPhoto(photo, null)];
  // Single-shot JSON Image API. This serialized payload stays in memory only.
  const body = JSON.stringify({ model: pin.model, quality: pin.quality, complexity: pin.complexity, size: pin.size,
    output_format: 'png', n: 1, store: false, prompt,
    images: images.map(b => ({ image_url: 'data:' + 'image/png;base64,' + b.toString('base64') })) });
  const r = scope.selection;
  const contract = restricted && r ? [profile, r.sourceSha256, r.normalizedSha256, r.ageYears,
    r.x, r.y, r.w, r.h, r.project, r.grantVersion] : pin;
  const fingerprint = hash(JSON.stringify([contract, scope.worldId, scope.epoch, scope.world, scope.version, scope.kingdomRelease,
    scope.level, scope.catalog, scope.atlas, localPatchRenderPolicySha256(paint), hash(body)]));
  let used = false;
  const authorized = async (client: Image26Client) => {
    if (client.kind !== 'offline') return false;
    if (!restricted) return true;
    return bounded(AbortSignal.timeout(5000), () => canEditSelection26(scope, client.authority)).catch(() => false);
  };
  return Object.freeze({ fingerprint, authorized, async send(client: Image26Client, signal: AbortSignal) {
    if (client.kind !== 'offline' || used || signal.aborted) throw Error('NO_GRANT');
    used = true;
    if (!await bounded(signal, () => authorized(client))) throw Error('NO_GRANT');
    let response: Response;
    try { response = await bounded(signal, () => client.edit(pin.endpoint, body, signal)); } catch { throw Error('TRANSPORT'); }
    if (response.status !== 200) throw Error('HTTP_FAILURE');
    const reader = response.body?.getReader();
    if (!reader) throw Error('EMPTY');
    let length = 0;
    const chunks: Buffer[] = [];
    try {
      while (true) {
        const part = await bounded(signal, () => reader.read());
        if (part.done) break;
        length += part.value.byteLength;
        if (length > 12 * 1024 * 1024 || signal.aborted) { throw Error('INTERRUPTED'); }
        chunks.push(Buffer.from(part.value));
      }
    } catch { void reader.cancel().catch(() => {}); throw Error('BODY_INTERRUPTED'); } finally { reader.releaseLock(); }
    let json;
    try {
      const wire = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks));
      json = JSON.parse(wire);
      if (duplicates(wire)) throw Error('AMBIGUOUS');
    }
    catch { throw Error('INVALID_JSON'); }
    if (!json || json.error || (json.model !== undefined && json.model !== pin.model)) throw Error('UNBOUND_RESULT');
    const encoded = json.data?.[0]?.b64_json;
    const output = Array.isArray(json.data) && json.data.length === 1 && typeof encoded === 'string' &&
      encoded && encoded.length <= Math.ceil(limit / 3) * 4 ? Buffer.from(encoded, 'base64') : null;
    const refused = json.refusal != null || json.status === 'refused' ||
      (Array.isArray(json.data) && json.data.some((v: unknown) => v && typeof v === 'object' && 'refusal' in v));
    const finished = (json.status === undefined || json.status === 'completed') && json.incomplete_details == null &&
      (json.size === undefined || json.size === pin.size) && (json.quality === undefined || json.quality === pin.quality) &&
      (json.output_format === undefined || json.output_format === 'png');
    const explicitEmpty = finished && json.model === pin.model && Array.isArray(json.data) && json.data.length === 0 &&
      Object.keys(json).every(k => ['created','data','usage','model','status','size','quality','output_format'].includes(k));
    const bytes = refused ? Buffer.from(denied) :
      finished && output && output.toString('base64') === encoded ? output : Buffer.from(explicitEmpty ? empty : absent);
    const usage = usage26(json.usage);
    const id = response.headers.get('x-request-id');
    if (!usage || !isSafeFixedSourceRequestId(id)) return { bytes, unknownReason: 'unverified-receipt' };
    const evidence: WorldChargeEvidence = { ...usage, providerNamespace: 'offline:image26', providerRequestId: id,
      usageId: id, model: pin.model, costBasis: 'conservative-upper-estimate' };
    return { bytes, evidence };
  } });
}

/** Invoked after the ledger has recorded the receipt, including for an unusable image. */
export async function materialize26(bytes: Buffer, bill: WorldChargeEvidence): Promise<CharacterOutput> {
  const raw = bill.rawUsage;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('totalTokens' in raw)) throw Error('BILL');
  const computed = usage26({ input_tokens: raw.inputTokens, output_tokens: raw.outputTokens, total_tokens: raw.totalTokens,
    input_tokens_details: { text_tokens: raw.textInputTokens, image_tokens: raw.imageInputTokens } });
  if (!isSafeFixedSourceRequestId(bill.providerRequestId) || bill.model !== IMAGE26 || bill.providerNamespace !== 'offline:image26' || bill.usageId !== bill.providerRequestId ||
      !computed || computed.amountMicroUsd !== bill.amountMicroUsd || bill.amountMicroUsd > pin.holdMicroUsd) throw Error('BILL');
  if (bytes.equals(denied)) throw Error('REFUSAL');
  if (bytes.equals(empty) || bytes.equals(absent)) throw Error('MISSING_PIXELS');
  await square(bytes);
  const sheetPng = await prepared(bytes).png().toBuffer();
  return { sheetPng, sheetWidth: 1024, sheetHeight: 1024, avatarPng: await avatarFromSheet(sheetPng, 1024),
    avatarWidth: AVATAR_SIZE, avatarHeight: AVATAR_SIZE, usage: computed.rawUsage, costCents: bill.amountMicroUsd / 10000,
    model: bill.model, providerRequestId: bill.providerRequestId, attempts: 1, durationMs: 0 };
}
