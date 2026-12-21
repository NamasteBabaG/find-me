import type { Prisma } from "@prisma/client";
import { IDENTITY26 } from "../../domain/generation/planner/image26";
import { FACE_CROP, FACE_IDENTITY26 } from "../../domain/generation/child-image-policy";
import { env } from "../../lib/env";
import { engineEnvironment } from "../../lib/engine-env";
import { SOFT_IDENTITY_GATE_VERSION, SOFT_IDENTITY_MAX_REPAINTS, SOFT_IDENTITY_POLICY } from "../../domain/generation/identity-sheet-decision";

/** Prospective source contract. Never inferred from a flag for an existing paid identity. */
export const IDENTITY_SOURCE_RELEASE = "full-source-identity/v1" as const;
export const IDENTITY_SOURCE_ACTION = "generation:identity-source-release";
export const identitySourceAuditId = (gameId: string) => `aud_identity_source_${gameId}`;
export const identitySourceReceipt = (gameId: string) => ({ version: IDENTITY_SOURCE_RELEASE, gameId,
  styleVersion: "board-matched-identity/v6", promptVersion: "character-v8-full-source-volume-identity",
  reviewVersion: "board-wizard-identity-source-sol-high/v5", source: "selection-and-full-photo",
  mandatoryChecks: ["identity", "age", "paintedStyle", "sheetLayout", "sourceFaceVisible", "facialVolume", "viewConsistency"] });

/** identity-sheet-soft/v1: a separate immutable row, written beside the source pin at draft
 * creation only. A game without it keeps the review it always had (strict v5, or a trial's own). */
export const IDENTITY_REVIEW_POLICY_ACTION = "generation:identity-review-policy";
export const identityReviewPolicyAuditId = (gameId: string) => `aud_identity_review_policy_${gameId}`;
export const identityReviewPolicyReceipt = (gameId: string) => ({ version: "identity-review-policy/v1", gameId,
  reviewVersion: SOFT_IDENTITY_GATE_VERSION, policy: SOFT_IDENTITY_POLICY, maxRepaints: SOFT_IDENTITY_MAX_REPAINTS });

const identitySource26Receipt = (gameId: string, trial: string) => ({ ...identitySourceReceipt(gameId), identityContract: IDENTITY26, trial });
const faceReceipt = (gameId: string, trial: string) => ({ ...identitySourceReceipt(gameId), source: FACE_CROP,
  promptVersion: FACE_IDENTITY26.prompt, identityContract: FACE_IDENTITY26, trial });

/** Called inside fresh-draft creation, never by an identity retry or an operator release. */
export async function pinIdentitySourceRelease(tx: Prisma.TransactionClient, gameId: string) {
  const image26 = !!env().QA_IMAGE26_SYNTHETIC_SHA256;
  if (image26 !== !!env().QA_IMAGE26_TRIAL) throw Error("IMAGE26: incomplete QA trial settings");
  const face = env().LOCAL_PATCH_IDENTITY_SOURCE === FACE_CROP;
  if (face && !image26) throw Error("IMAGE26: no approved provider authority for family data");
  if (image26 && (env().APP_ENV !== "qa" || (!face && env().LOCAL_PATCH_IDENTITY_SOURCE !== "full-source-v1") ||
    env().GENERATION_MODEL !== IDENTITY26.model || env().LOCAL_PATCH_PAINTER !== "sunburst-v1" || env().PAYMENT_PROVIDER !== "mock" ||
    env().GENERATION_PROVIDER !== "openai" || env().GENERATION_QUALITY !== "medium" ||
    env().QA_AUTO_APPROVE !== "false" || env().QA_DELIVER_WITH_PROBLEMS !== "false" || env().QA_WIZARD_MOCK !== "off"))
    throw Error("IMAGE26: invalid QA release settings");
  if (!face && env().LOCAL_PATCH_IDENTITY_SOURCE !== "full-source-v1") return;
  if (!engineEnvironment()) throw Error("Full-source identity enrollment is QA only (or the launched engine)");
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId } });
  if (game.status !== "DRAFT" || game.styleVersion !== "local-patch-world-v1" || game.deletedAt || game.readyAt || game.configJson || game.paidAt
    || await tx.order.findFirst({ where: { gameId } }) || await tx.generationJob.findFirst({ where: { gameId } }))
    throw Error("Only an unstarted local-patch draft may receive the full-source identity contract");
  await tx.auditLog.create({ data: { id: identitySourceAuditId(gameId), actorType: "SYSTEM", action: IDENTITY_SOURCE_ACTION,
    entityType: "Game", entityId: gameId, metaJson: JSON.stringify(face ? faceReceipt(gameId, env().QA_IMAGE26_TRIAL!)
      : image26 ? identitySource26Receipt(gameId, env().QA_IMAGE26_TRIAL!) : identitySourceReceipt(gameId)) } });
  // The soft policy is selected per draft. A QA synthetic trial takes it too, so QA asks exactly the
  // question production will ask (it compares features only); a soft-pinned draft never reaches the
  // fictional-character questions. Drafts created without the flag keep their review unchanged.
  if (env().LOCAL_PATCH_IDENTITY_REVIEW === "soft-v1")
    await tx.auditLog.create({ data: { id: identityReviewPolicyAuditId(gameId), actorType: "SYSTEM", action: IDENTITY_REVIEW_POLICY_ACTION,
      entityType: "Game", entityId: gameId, metaJson: JSON.stringify(identityReviewPolicyReceipt(gameId)) } });
}

/** Null keeps the strict v5 review. Anything other than the exact receipt refuses a fallback. */
export async function readIdentityReviewPolicy(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<"soft-v1" | null> {
  const row = await db.auditLog.findUnique({ where: { id: identityReviewPolicyAuditId(gameId) } });
  if (!row) return null;
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== IDENTITY_REVIEW_POLICY_ACTION || row.entityType !== "Game"
    || row.entityId !== gameId || row.metaJson !== JSON.stringify(identityReviewPolicyReceipt(gameId)))
    throw Error("Pinned identity review policy is invalid; refusing a fallback");
  return "soft-v1";
}

export async function readIdentitySourcePin(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  const row = await db.auditLog.findUnique({ where: { id: identitySourceAuditId(gameId) } });
  if (!row) return null;
  let trial: unknown;
  try { trial = JSON.parse(row.metaJson ?? "null")?.trial; }
  catch { throw Error("Pinned identity source release is invalid; refusing a fallback"); }
  const face = typeof trial === "string" && row.metaJson === JSON.stringify(faceReceipt(gameId, trial));
  const synthetic = typeof trial === "string" && /^[a-z0-9]{16,48}$/.test(trial) &&
    (face || row.metaJson === JSON.stringify(identitySource26Receipt(gameId, trial)));
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== IDENTITY_SOURCE_ACTION || row.entityType !== "Game"
    || row.entityId !== gameId || (!synthetic && row.metaJson !== JSON.stringify(identitySourceReceipt(gameId))))
    throw Error("Pinned identity source release is invalid; refusing a fallback");
  return { source: IDENTITY_SOURCE_RELEASE, trial: synthetic && typeof trial === "string" ? trial : null, face };
}

export async function identitySourceReleaseOf(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<typeof IDENTITY_SOURCE_RELEASE | null> {
  return (await readIdentitySourcePin(db, gameId))?.source ?? null;
}
