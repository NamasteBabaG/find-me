import type { Prisma } from "@prisma/client";
import { IDENTITY26 } from "../../domain/generation/planner/image26";
import { FACE_CROP, FACE_IDENTITY26 } from "../../domain/generation/child-image-policy";
import { env } from "../../lib/env";
import { engineEnvironment, newDraftAuthority } from "../../lib/engine-env";
import { PRODUCTION_IMAGE26, type EnrollmentAuthority } from "../../domain/generation/enrollment-authority";
import { PLAYER_ART_REVIEW } from "../../domain/generation/subject-policy";
import { isPlayerArtFinalChoice, playerArtContextSchema, PLAYER_ART_GAME_VIEW, type PlayerArtContext } from "../../domain/generation/player-art-faults";
import { SOFT_IDENTITY_CONTRACTS, SOFT_IDENTITY_MAX_REPAINTS, type SoftIdentityReview } from "../../domain/generation/identity-sheet-decision";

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
export const identityReviewPolicyReceipt = (gameId: string, review: SoftIdentityReview = "soft-v1") => ({ version: "identity-review-policy/v1", gameId,
  reviewVersion: SOFT_IDENTITY_CONTRACTS[review].gateVersion, policy: SOFT_IDENTITY_CONTRACTS[review].policy, maxRepaints: SOFT_IDENTITY_MAX_REPAINTS });

const PLAYER_ART_REVIEW_ACTION = "generation:player-art-review";
const playerArtReviewId = (gameId: string) => "aud_player_art_review_" + gameId;
const playerArtReviewReceipt = (gameId: string, context?: PlayerArtContext) =>
  JSON.stringify({ gameId, policy: PLAYER_ART_REVIEW, ...(context ? { context } : {}) });

/** Only a fresh face-crop draft under either enrollment authority can opt in. */
export async function readPlayerArtReviewPin(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  const row = await db.auditLog.findUnique({ where: { id: playerArtReviewId(gameId) } });
  if (!row) return undefined;
  const source = await readIdentitySourcePin(db, gameId);
  const context = playerArtContextSchema.options.find(value => row.metaJson === playerArtReviewReceipt(gameId, value));
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== PLAYER_ART_REVIEW_ACTION ||
      row.entityType !== "Game" || row.entityId !== gameId || row.metaJson !== playerArtReviewReceipt(gameId, context) ||
      !source?.authority || context !== undefined && !source.face ||
      context === PLAYER_ART_GAME_VIEW && source.authority.kind !== "qa-trial" ||
      await readIdentityReviewPolicy(db, gameId) !== "soft-v2")
    throw Error("Pinned player art review policy is invalid");
  return { policy: PLAYER_ART_REVIEW, context };
}

export async function playerArtReviewOf(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  return (await readPlayerArtReviewPin(db, gameId))?.policy;
}

const identitySource26Receipt = (gameId: string, trial: string) => ({ ...identitySourceReceipt(gameId), identityContract: IDENTITY26, trial });
const faceReceipt = (gameId: string, trial: string) => ({ ...identitySourceReceipt(gameId), source: FACE_CROP,
  promptVersion: FACE_IDENTITY26.prompt, identityContract: FACE_IDENTITY26, trial });
/** image26-production/v1: the face-crop receipt with no trial, under the child-provider grant it was enrolled with.
 * Always written with the soft-v2 review policy row (soft-v1 failed calibration on 2026-12-22: 12 of 28 wrong characters
 * approved). A game already pinned to soft-v1 stays readable; a pin without a soft row is refused on read. */
const productionFaceReceipt = (gameId: string, grant: string) => ({ ...identitySourceReceipt(gameId), source: FACE_CROP,
  promptVersion: FACE_IDENTITY26.prompt, identityContract: FACE_IDENTITY26, trial: null, authority: "production" as const,
  release: PRODUCTION_IMAGE26, grant });
/** The grant version's shape (child-provider-grant.ts). Whether it is still the active grant is authorityLive's question. */
const GRANT_VERSION = /^[a-z0-9][a-z0-9._/-]{2,79}$/;

/** Called inside fresh-draft creation, never by an identity retry or an operator release. */
export async function pinIdentitySourceRelease(tx: Prisma.TransactionClient, gameId: string) {
  const image26 = !!env().QA_IMAGE26_SYNTHETIC_SHA256;
  if (image26 !== !!env().QA_IMAGE26_TRIAL) throw Error("IMAGE26: incomplete QA trial settings");
  const face = env().LOCAL_PATCH_IDENTITY_SOURCE === FACE_CROP;
  const review = env().LOCAL_PATCH_IDENTITY_REVIEW;
  // Family data on the face-crop engine: only the production enrollment authority, decided here once (the QA trial
  // keeps its own settings below). Its requirements include the soft-v2 review, so its policy row is always written.
  const authority = face && !image26 ? newDraftAuthority() : null;
  const production = authority?.kind === "production" ? authority : null;
  if (face && !image26 && !production) throw Error("IMAGE26: no approved provider authority for family data");
  if (production && review !== "soft-v2") throw Error("IMAGE26: a production pin requires the soft-v2 review");
  if (review === "soft-v2" && !production && (!image26 || !face || env().APP_ENV !== "qa"))
    throw Error("Soft identity v2 requires a face-crop draft of the synthetic QA trial or the production authority");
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
    entityType: "Game", entityId: gameId, metaJson: JSON.stringify(production ? productionFaceReceipt(gameId, production.grant)
      : face ? faceReceipt(gameId, env().QA_IMAGE26_TRIAL!)
      : image26 ? identitySource26Receipt(gameId, env().QA_IMAGE26_TRIAL!) : identitySourceReceipt(gameId)) } });
  // The soft policy is selected per draft. A QA synthetic trial takes it too, so QA asks exactly the
  // question production will ask (it compares features only); a soft-pinned draft never reaches the
  // fictional-character questions. Drafts created without the flag keep their review unchanged.
  if (review === "soft-v1" || review === "soft-v2")
    await tx.auditLog.create({ data: { id: identityReviewPolicyAuditId(gameId), actorType: "SYSTEM", action: IDENTITY_REVIEW_POLICY_ACTION,
      entityType: "Game", entityId: gameId, metaJson: JSON.stringify(identityReviewPolicyReceipt(gameId, review)) } });
  if (review === "soft-v2") {
    const selection = env().LOCAL_PATCH_PLAYER_ART_VIEW;
    // The same pinned release runs in synthetic QA and under production enrollment.
    const context = isPlayerArtFinalChoice(selection) || selection === PLAYER_ART_GAME_VIEW && image26 ? selection : undefined;
    await tx.auditLog.create({ data: { id: playerArtReviewId(gameId), actorType: "SYSTEM", action: PLAYER_ART_REVIEW_ACTION,
      entityType: "Game", entityId: gameId, metaJson: playerArtReviewReceipt(gameId, context) } });
  }
}

/** Null keeps the strict v5 review. Anything other than the exact receipt refuses a fallback. */
export async function readIdentityReviewPolicy(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<SoftIdentityReview | null> {
  const row = await db.auditLog.findUnique({ where: { id: identityReviewPolicyAuditId(gameId) } });
  if (!row) return null;
  if (row.actorType === "SYSTEM" && row.actorId === null && row.action === IDENTITY_REVIEW_POLICY_ACTION && row.entityType === "Game" && row.entityId === gameId) {
    for (const review of ["soft-v1", "soft-v2"] as const)
      if (row.metaJson === JSON.stringify(identityReviewPolicyReceipt(gameId, review))) return review;
  }
  throw Error("Pinned identity review policy is invalid; refusing a fallback");
}

export async function readIdentitySourcePin(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<{
  source: typeof IDENTITY_SOURCE_RELEASE; trial: string | null; face: boolean; authority: EnrollmentAuthority | null } | null> {
  const row = await db.auditLog.findUnique({ where: { id: identitySourceAuditId(gameId) } });
  if (!row) return null;
  let trial: unknown, grant: unknown;
  try { ({ trial, grant } = JSON.parse(row.metaJson ?? "null") ?? {}); }
  catch { throw Error("Pinned identity source release is invalid; refusing a fallback"); }
  const production = trial === null && typeof grant === "string" && GRANT_VERSION.test(grant) &&
    row.metaJson === JSON.stringify(productionFaceReceipt(gameId, grant));
  const face = production || typeof trial === "string" && row.metaJson === JSON.stringify(faceReceipt(gameId, trial));
  const synthetic = typeof trial === "string" && /^[a-z0-9]{16,48}$/.test(trial) &&
    (face || row.metaJson === JSON.stringify(identitySource26Receipt(gameId, trial)));
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== IDENTITY_SOURCE_ACTION || row.entityType !== "Game"
    || row.entityId !== gameId || (!synthetic && !production && row.metaJson !== JSON.stringify(identitySourceReceipt(gameId))))
    throw Error("Pinned identity source release is invalid; refusing a fallback");
  if (production && !await readIdentityReviewPolicy(db, gameId))
    throw Error("A production identity pin requires its soft identity review policy; refusing a fallback");
  const authority: EnrollmentAuthority | null = production && typeof grant === "string"
    ? { kind: "production", release: PRODUCTION_IMAGE26, grant, payment: "payplus" }
    : synthetic && typeof trial === "string" ? { kind: "qa-trial", trial } : null;
  return { source: IDENTITY_SOURCE_RELEASE, trial: synthetic && typeof trial === "string" ? trial : null, face, authority };
}

export async function identitySourceReleaseOf(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<typeof IDENTITY_SOURCE_RELEASE | null> {
  return (await readIdentitySourcePin(db, gameId))?.source ?? null;
}
