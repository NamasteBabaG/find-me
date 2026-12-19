import { createHash } from 'node:crypto';
import { CROP26, IMAGE26, identity26Route, type Image26Scope } from '@/domain/generation/planner/image26';
import { selectedInput26 } from '@/infra/generation/decision-replay/selection26';
import { LOCAL_PATCH_PHOTO_REFERENCE_MODE } from '@/infra/generation/openai-local-patch';
import type { CharacterInput } from '@/infra/generation/types';
import { normalizeBoardWizardIdentity } from '../board-wizard-identity';

/** Prepared references only. Approval is read independently, never inferred
 * from the mere presence of a generated candidate. This is not a purchase. */
export type SelectionApproval = Readonly<{
  worldId: string; epoch: number; identityVersion: string; operation: string; model: string;
  sheetSha256: string; selectionSha256: string; sourceSha256: string;
  catalog: string; atlas: string; ageYears: number; policy: string; project: string;
  world: string; version: number; level: string; release: string | null;
}>;
export async function placementReferences26(snapshot: Image26Scope, input: CharacterInput,
    sheet: Buffer, operation: string, current: (evidence: SelectionApproval) => Promise<boolean>) {
  const scope = structuredClone(snapshot);
  const r = scope.selection;
  if (!r || identity26Route(scope) !== 'CREATE' || scope.identityPin !== CROP26.version ||
      !/^[a-f0-9]{64}$/.test(operation)) return { kind: 'STOP' } as const;
  const bytes = Buffer.from(sheet);
  const authority = Object.freeze({ worldId:scope.worldId, epoch:scope.epoch,
    identityVersion:CROP26.version, operation, model:IMAGE26, sheetSha256:createHash('sha256').update(bytes).digest('hex'),
    selectionSha256:r.normalizedSha256, sourceSha256:r.sourceSha256, catalog:scope.catalog,
    atlas:scope.atlas, ageYears:r.ageYears, policy:r.grantVersion, project:r.project, world:scope.world,
    version:scope.version, level:scope.level, release:scope.kingdomRelease ?? null });
  const fields = { ...input, originalPhoto:Buffer.from(input.originalPhoto), crop:input.crop && {...input.crop} };
  try {
    if (await current(authority) !== true) return { kind: 'STOP' } as const;
    const subjectPhotoPng = await selectedInput26(scope, fields);
    const portrait = await normalizeBoardWizardIdentity(bytes);
    if (portrait.sourceSha256 !== authority.sheetSha256 || await current(authority) !== true)
      return {kind:'STOP'} as const;
    // A whitelist matters here: never spread the original photo, name, third
    // reference or optional caller-supplied guide into the painter's request.
    return { kind: 'READY', authority, references: { subjectPhotoPng, identityPng:portrait.png,
      referenceMode:LOCAL_PATCH_PHOTO_REFERENCE_MODE, subjectQuality:'high' } } as const;
  } catch { return {kind:'FAULT'} as const; }
}
