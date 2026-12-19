import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { CharacterInput } from '../types';
import { CROP26, identity26Route, type Image26Scope } from '@/domain/generation/planner/image26';
import { providerEligibility, type Grant } from '@/domain/generation/planner/provider-authority';

export type EditAuthority26 = () => Promise<Readonly<{
  credentialProject: string; grants: readonly Grant[]; now: number;
}>>;

/** Require a live, unambiguous synthetic grant for this specific contract.
 * Read from the purchasing boundary, never from an uploaded image or form. */
export async function canEditSelection26(s: Image26Scope, authority?: EditAuthority26) {
  if (!authority || s.identityPin !== CROP26.version || !s.selection || identity26Route(s) !== 'CREATE') return false;
  try {
    const { credentialProject, grants, now } = await authority();
    const use = { environment: 'offline', project: s.selection.project, credentialProject,
      endpoint: CROP26.endpoint, model: CROP26.model, background: false, store: false, files: false,
      tools: false, data: 'synthetic' as const };
    return providerEligibility(use, grants, now) === 'RECHECK_BEFORE_SEND' &&
      grants.some(row => row.version === s.selection!.grantVersion &&
        providerEligibility(use, [row], now) === 'RECHECK_BEFORE_SEND');
  } catch { return false; }
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** Only the selected pixels enter the resize pipeline. Crop first and strip
 * metadata before resizing so a resampling kernel cannot mix in neighbors.
 * Coordinates refer to normalized, upright wizard input. Never guess a rotation. */
export async function selectedInput26(s: Image26Scope, input: CharacterInput) {
  const box = input.crop;
  const r = s.selection;
  if (!r || s.identityPin !== CROP26.version || identity26Route(s) !== 'CREATE' ||
      !box || box.x !== r.x || box.y !== r.y || box.w !== r.w || box.h !== r.h ||
      input.ageYears !== r.ageYears || input.identityRepair) throw Error('SELECTION_REQUIRED');
  const bytes = Buffer.from(input.originalPhoto);
  if (hash(bytes) !== r.sourceSha256) throw Error('SOURCE_CHANGED');
  const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 24_000_000 });
  const meta = await image.metadata();
  const w = meta.width, h = meta.height;
  if (!w || !h || (meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1 ||
      !['png','jpeg','webp'].includes(meta.format ?? '')) throw Error('SOURCE_FORMAT');
  // Round inward. Even a fraction of a pixel outside the approved box is excluded.
  const left = Math.ceil(r.x * w), top = Math.ceil(r.y * h);
  const width = Math.floor((r.x + r.w) * w) - left;
  const height = Math.floor((r.y + r.h) * h) - top;
  if (width < 1 || height < 1 || (width === w && height === h)) throw Error('UNSAFE_CROP');
  const cut = await image.extract({ left, top, width, height }).flatten({ background: '#ffffff' }).png().toBuffer();
  const selected = await sharp(cut).resize(1024, 1024, { fit: 'contain', background: '#ffffff' }).png().toBuffer();
  if (hash(selected) !== r.normalizedSha256) throw Error('SELECTION_CHANGED');
  return selected;
}
