import { propagateWriteConflict } from "../../infra/db/retry-write-conflict";
import { env } from "../../lib/env";
import type { Container } from "../container";
import { identityApprovedForDisplay, identityGateReceiptOf } from "./board-wizard-identity-gate";
import { verifyLocalPatchNoticeConfig } from "../local-patch-notifications";
import { subjectUpgradeOf } from "./subject-enrollment";

/** Only a committed privacy purge may stand in for the original on a notice retry.
 * This never authorizes generation or replacement of a source. The caller separately
 * verifies owner, payment, signed trial selection and all 27 published assets. */
export async function image26PurgedDelivery(c: Container, gameId: string, ownerId: string, profile: {
  identityAssetId: string | null; originalPhotoAssetId: string | null; ageYears: number | null;
  retainOriginalPhoto: boolean;
}, version: number, configJson: string, options: { production?: true } = {}): Promise<boolean> {
  const id = profile.identityAssetId;
  // image26-production/v1: a production world is delivered from a production deployment with no QA trial, and its
  // source was a real family photo, never one of the listed synthetic images. Everything else is the same proof.
  if (!id || profile.retainOriginalPhoto || profile.originalPhotoAssetId !== null || c.storage.id !== "db" ||
      (options.production ? env().APP_ENV !== "production" || !!env().QA_IMAGE26_TRIAL : env().APP_ENV !== "qa")) return false;
  const binding = await subjectUpgradeOf(c.db, gameId);
  const receipt = await identityGateReceiptOf(c.db, id);
  if (!binding || !receipt || binding.ownerId !== ownerId || binding.identityAssetId !== id ||
      binding.identitySha256 !== receipt.sheetSha256 || binding.photoAssetId !== receipt.provenance.photoAssetId ||
      binding.photoSha256 !== receipt.provenance.photoSha256 || binding.ageYears !== profile.ageYears ||
      !(options.production || env().QA_IMAGE26_SYNTHETIC_SHA256?.split(",").includes(binding.photoSha256)) ||
      !await identityApprovedForDisplay(c, profile, version)) return false;
  const photo = await c.db.asset.findFirst({ where: { id: binding.photoAssetId, ownerId, visibility: "PRIVATE",
    type: "ORIGINAL_PHOTO", status: "DELETED", deletedAt: { not: null } }, select: { storagePath: true } });
  if (!photo || await c.db.fileBlob.count({ where: { key: photo.storagePath } })) return false;
  const purge = await c.db.auditLog.findFirst({ where: { entityType: "Asset", entityId: id,
    action: "local-patch:photo-purged-after-approval" }, orderBy: { createdAt: "desc" } });
  if (purge?.actorType !== "SYSTEM" || purge.actorId !== null || purge.metaJson !== JSON.stringify({
    photoAssetId: binding.photoAssetId, ageYears: binding.ageYears, approvalFingerprint: receipt.fingerprint,
  })) return false;
  const ready = await c.db.auditLog.findFirst({ where: { entityType: "Game", entityId: gameId,
    action: "local-patch:ready" }, orderBy: { createdAt: "desc" } });
  if (ready?.actorType !== "SYSTEM" || ready.actorId !== null) return false;
  try {
    const proof = JSON.parse(ready.metaJson ?? "null");
    return proof?.boards === 9 && proof.targets === 27 && await verifyLocalPatchNoticeConfig(c.db, gameId, proof.configSha256, configJson);
  } catch (error) { propagateWriteConflict(error); return false; }
}
