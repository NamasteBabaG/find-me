import { timeEntry, timeWorld } from "../../../../content/time-travel/registry";
import { DETECTIVES_SCENE_VERSION, INTEGRATED_COLLECTION_VERSION } from '../../scene/local-patch-versions';
/** A separate pin for NEW synthetic requests. V1 receipts and V1 release flags never change. */
export const IMAGE26 = 'gpt-image-2.6-sunburst' as const;
export const IDENTITY26 = Object.freeze({
  version: 'identity-sheet/sunburst-2.6/v1', model: IMAGE26, quality: 'medium', complexity: 'high',
  size: '1024x1024', style: 'board-matched-identity/v6', endpoint: '/v1/images/edits',
  rateCard: 'sunburst-2.6-standard-5-8-30-20261109-v1', holdMicroUsd: 500_000,
});
/** A separate two-input contract for a *new* authorized copy. The older
 * three-input experiment cannot inherit or override a crop authorization.
 * Reuse the two-image hair/likeness prompt. The v6 prompt requires Image 3. */
export const CROP26 = Object.freeze({
  ...IDENTITY26, version: 'identity-sheet/sunburst-2.6/crop-v1', style: 'board-matched-identity/v5',
  replacement: 'identity-sheet/sunburst-2.6/crop-loss-v1', sources: 2,
} as const);
export const FACE_CROP = "face-crop-v1";
export const FACE_IDENTITY26 = Object.freeze({
  ...IDENTITY26, version: "identity-sheet/sunburst-2.6/face-v1", source: FACE_CROP, sources: 2,
  prompt: "character-face-crop/v1", review: "identity-face-crop-seven/v1",
} as const);

export type FaceSelection = { x: number; y: number; w: number; h: number };
export function validFaceSelection(value: unknown): value is FaceSelection {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { x, y, w, h } = value as FaceSelection;
  return [x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
    x + w <= 1 && y + h <= 1 && (w < 1 || h < 1);
}
export type Selection26 = Readonly<{
  worldId: string; epoch: number; sourceSha256: string; normalizedSha256: string;
  x: number; y: number; w: number; h: number; ageYears: number;
  safety: 'pass'; faces: 1; completeFace: true; grantVersion: string; project: string;
}>;
export function validSelection26(s: Pick<Image26Scope, 'selection' | 'worldId' | 'epoch'>) {
  const r = s.selection;
  return !!r && r.worldId === s.worldId && r.epoch === s.epoch && r.safety === 'pass' &&
    r.faces === 1 && r.completeFace === true && digest(r.sourceSha256) && digest(r.normalizedSha256) &&
    Number.isSafeInteger(r.ageYears) && r.ageYears >= 1 && r.ageYears <= 17 &&
    [r.project,r.grantVersion].every(v=>typeof v==='string' && /^[a-z0-9_-]{1,80}$/i.test(v)) &&
    [r.x,r.y,r.w,r.h].every(Number.isFinite) && r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 &&
    r.x + r.w <= 1 && r.y + r.h <= 1 && (r.w < 1 || r.h < 1);
}
export type Image26Scope = Readonly<{
  selection?: Selection26;
  face?: FaceSelection;
  source: 'synthetic'; trial: 'authorized-copy'; worldId: string; epoch: number;
  world: 'journey' | 'kingdom' | 'time-travel'; version: number; kingdomRelease?: string; level: 'explorers' | 'detectives';
  verified: boolean; permitted: boolean; modelAvailable: boolean; artworkPin: string;
  identityPin: string; identityModel: string; atlas: string; catalog: string;
  prior: null | { approved: boolean; owner: string; fingerprint: string; originalModel: string; reachable: boolean };
}>;
/** sealDetectiveSourceFamily enrolls Kingdom Detectives only. Explorer
 * boards retain their own v12 family in both worlds, without a v8 seal. */
export function kingdomRelease26(world: Image26Scope['world'], level: Image26Scope['level']): string | undefined {
  return world === 'kingdom' && level === 'detectives' ? 'kingdom-generation/v8' : undefined;
}
/** A production family source (enrollment-authority.ts, `production`). The grant covers the face crop only:
 * never the full source photo (IDENTITY26) and never the CROP26 selection contract. */
export type Family26Scope = Readonly<Omit<Image26Scope, 'source' | 'trial'> & { source: 'family'; trial: 'production' }>;
const family26 = (s: Image26Scope | Family26Scope) => s.source === 'family' && s.trial === 'production' &&
  s.identityPin === FACE_IDENTITY26.version && s.selection === undefined;
const digest = (x: string) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
export function identity26Route(s: Image26Scope | Family26Scope): 'STOP' | 'REUSE' | 'CREATE' | 'FAULT' {
  if (!(s.source === 'synthetic' && s.trial === 'authorized-copy') && !family26(s)) return 'STOP';
  if (s.verified !== true || s.permitted !== true ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(s.worldId) || !Number.isSafeInteger(s.epoch) || s.epoch < 1 ||
      !['explorers', 'detectives'].includes(s.level) || (!['journey','kingdom'].includes(s.world) && !(timeWorld(s.world) && timeEntry(s.version)?.pin.sha256 === s.catalog)) ||
      s.version !== (s.level === 'explorers' ? INTEGRATED_COLLECTION_VERSION : DETECTIVES_SCENE_VERSION) ||
      s.kingdomRelease !== kingdomRelease26(s.world, s.level)) return 'STOP';
  if (s.prior !== null) {
    const p = s.prior;
    return p && p.approved === true && p.owner === s.worldId && p.reachable === true &&
      digest(p.fingerprint) && (p.originalModel === 'gpt-image-2' || p.originalModel === IMAGE26) ? 'REUSE' : 'FAULT';
  }
  const allowedInput = s.identityPin === FACE_IDENTITY26.version
    ? validFaceSelection(s.face) && s.selection === undefined
    : s.face === undefined && (s.identityPin === CROP26.version ? validSelection26(s)
      : s.identityPin === IDENTITY26.version && s.selection === undefined);
  if (s.modelAvailable !== true || s.identityModel !== IMAGE26 || !allowedInput ||
      s.artworkPin !== IMAGE26 || !digest(s.atlas) || !digest(s.catalog)) return 'STOP';
  return 'CREATE';
}

/** Standard list prices, microdollars per token. Cached input never receives
 * an assumed discount. This is an estimate from observed usage, not a maximum. */
export function usage26(v: unknown) {
  const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && Number(x) >= 0;
  if (!v || typeof v !== 'object') return null;
  const u = v as Record<string, unknown>;
  const d = u.input_tokens_details as Record<string, unknown> | undefined;
  const text = d?.text_tokens, image = d?.image_tokens, output = u.output_tokens;
  if (!isCount(text) || !isCount(image) || !isCount(output) || !text || !image || !output ||
      u.input_tokens !== text + image || (u.total_tokens !== undefined && u.total_tokens !== text + image + output)) return null;
  const amountMicroUsd = text * 5 + image * 8 + output * 30;
  return Number.isSafeInteger(amountMicroUsd) ? { amountMicroUsd,
    rawUsage: { textInputTokens: text, imageInputTokens: image, inputTokens: text + image,
      outputTokens: output, totalTokens: text + image + output } } : null;
}
