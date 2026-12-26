import { timeWorld } from "../../../content/time-travel/registry";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { IMAGE26, IDENTITY26, kingdomRelease26 } from "../../domain/generation/planner/image26";
import { qaTrialOperatorsConfigured } from "../../domain/generation/qa-generation-watch";
import { FACE_CROP, FACE_IDENTITY26, validFaceSelection } from "../../domain/generation/child-image-policy";
import { boardSlugs } from "../../domain/world";
import { worldOfBoard } from "../../../content/worlds";
import { flowError } from "../../i18n/errors";
import { env } from "../../lib/env";
import { enrolledAuthorityLive } from "../../lib/engine-env";
import type { EnrollmentAuthority } from "../../domain/generation/enrollment-authority";
import { retryDatabaseWrite } from "../../infra/db/retry-write-conflict";
import { readIdentitySourcePin } from "./identity-source-release";
import { LOCAL_PATCH_SUNBURST_PAINTER, localPatchPainterRelease } from "./painter-release";

type Reader = Pick<Prisma.TransactionClient, "auditLog">;
const id = (gameId: string) => "aud_image26_" + gameId;
const action = "generation:synthetic-image26/v1";
function require26(value: unknown): asserts value {
  if (!value) throw Error("IMAGE26: missing or inconsistent synthetic QA authority");
}

/** Verify the exact bytes before moderation, including paid photo replacements.
 * The wizard stores those same uploaded bytes privately. No hashes of customer photos are logged. */
export function permittedSyntheticSource(bytes: Uint8Array): boolean {
  const inputs = env().QA_IMAGE26_SYNTHETIC_SHA256;
  return !!inputs && env().APP_ENV === "qa" && inputs.split(",").includes(createHash("sha256").update(bytes).digest("hex"));
}

async function pinned(db: Reader, gameId: string) {
  return (await readIdentitySourcePin(db, gameId))?.trial ?? null;
}

/** image26-production/v1: a production-pinned draft takes a family photo only while its enrolled authority still
 * holds here (never the release switch: an enrolled draft is not stranded by it; the grant closes it). */
const productionPin = (pin: Awaited<ReturnType<typeof readIdentitySourcePin>>) =>
  pin?.authority?.kind === "production" ? pin.authority : null;

/** Old drafts cannot enter production checkout under the face-crop contract. */
export async function wizardDraftNeedsRestart(db: Reader, draft: { id: string; styleVersion: string | null }) {
  if (draft.styleVersion !== "local-patch-world-v1") return false;
  const settings = env();
  return settings.APP_ENV === "production" && settings.LOCAL_PATCH_IDENTITY_SOURCE === FACE_CROP
    && !productionPin(await readIdentitySourcePin(db, draft.id));
}

export const outdatedDraftError = () => flowError("DRAFT_OUTDATED", "הטיוטה נפתחה לפני העדכון. רעננו את המסך כדי להמשיך עם הפרטים שכבר מילאתם.");

/** UI hint only. The browser never receives a trial identifier, list of
 * approved hashes or an authorization. attachPhoto checks the entire grant. */
export async function wizardRequiresFaceCrop(db: Reader, game: { id: string; styleVersion: string | null }) {
  if (game.styleVersion !== "local-patch-world-v1") return false;
  const production = productionPin(await readIdentitySourcePin(db, game.id));
  if (production) return enrolledAuthorityLive(production);
  const settings = env();
  if (settings.APP_ENV !== "qa" || settings.LOCAL_PATCH_IDENTITY_SOURCE !== FACE_CROP ||
      !settings.QA_IMAGE26_TRIAL || !settings.QA_IMAGE26_SYNTHETIC_SHA256) return false;
  const pin = await readIdentitySourcePin(db, game.id);
  return !!pin?.face && pin.trial === settings.QA_IMAGE26_TRIAL;
}

export async function wizardSourceAllowed(db: Reader, gameId: string, bytes: Uint8Array, crop?: unknown) {
  // A real family photo, only with a valid face selection. Photo safety is a separate gate in attachPhoto.
  const production = productionPin(await readIdentitySourcePin(db, gameId));
  if (production) return enrolledAuthorityLive(production) && validFaceSelection(crop);
  if (env().QA_IMAGE26_SYNTHETIC_SHA256) {
    const pin = await readIdentitySourcePin(db, gameId);
    return permittedSyntheticSource(bytes) && pin?.trial === activeTrial() &&
      pin.face === (env().LOCAL_PATCH_IDENTITY_SOURCE === FACE_CROP) && (!pin.face || validFaceSelection(crop));
  }
  return env().LOCAL_PATCH_IDENTITY_SOURCE !== FACE_CROP && !await pinned(db, gameId);
}

function activeTrial() {
  const trial = env().QA_IMAGE26_TRIAL;
  require26(env().APP_ENV === "qa" && trial && /^[a-z0-9]{16,48}$/.test(trial) && env().QA_IMAGE26_SYNTHETIC_SHA256);
  return trial;
}

const seatIds = (trial: string) => [1, 2, 3].map(n => "aud_trial26_" + trial + "_" + n);
const seatAction = "generation:trial26-seat/v1";
/** A seat survives a refund or a game deletion. A fourth purchase never inherits its budget. */
async function seats(db: Reader, trial: string) {
  const ids = seatIds(trial);
  const rows = await db.auditLog.findMany({ where: { id: { in: ids } } });
  const games = new Set<string>();
  for (const row of rows) {
    require26(row.actorType === "SYSTEM" && row.actorId === null && row.entityType === "SyntheticTrial" &&
      row.entityId === trial && row.action === seatAction && row.metaJson && ids.includes(row.id));
    let gameId: unknown;
    try { gameId = JSON.parse(row.metaJson)?.gameId; }
    catch { throw Error("IMAGE26: invalid trial seat"); }
    require26(typeof gameId === "string" && gameId.length > 0 && row.metaJson === JSON.stringify({ gameId }) && !games.has(gameId));
    games.add(gameId);
  }
  return { games, free: ids.find(key => !rows.some(row => row.id === key)) };
}

export async function image26TrialGameIds(db: Reader): Promise<string[]> {
  return [...(await seats(db, activeTrial())).games].sort();
}

/** A surviving seat must not turn into a legacy order if both pins are lost. */
export async function image26SeatRetained(db: Reader, gameId: string): Promise<boolean> {
  return !!await db.auditLog.findFirst({ where: { action: seatAction, metaJson: JSON.stringify({ gameId }) }, select: { id: true } });
}

function receipt(gameId: string, trial: string, world: "journey" | "kingdom" | "time-travel", level: "explorers" | "detectives", face: boolean) {
  return { release: action, gameId, trial, world, level, version: level === "detectives" ? 13 as const : 12 as const,
    model: IMAGE26, contract: face ? FACE_IDENTITY26.version : IDENTITY26.version, source: face ? FACE_CROP : "full-source-v1",
    structuredReview: true, samePixelReview: "one-unreadable/v1",
    painter: LOCAL_PATCH_SUNBURST_PAINTER, kingdomRelease: kingdomRelease26(world, level) ?? null } as const;
}
/** image26-production/v1: the same seal id (the primary key makes a QA and a production seal mutually exclusive),
 * its own action, no trial, no seat and no hash of the photo. */
const productionAction = "generation:production-image26/v1" as const;
function productionReceipt(gameId: string, world: "journey" | "kingdom" | "time-travel", level: "explorers" | "detectives", grant: string) {
  return { ...receipt(gameId, "", world, level, true), release: productionAction, trial: null,
    authority: "production" as const, grant, payment: "payplus" as const };
}
/** Either seal, read back. `authority` is the enrolled authority. On a QA enrollment it is not enumerable, so the
 * enrollment's JSON and every fingerprint made from it stay byte-identical to the QA seal. */
export type Image26Enrollment = Omit<ReturnType<typeof receipt>, "release" | "trial"> & {
  readonly release: typeof action | typeof productionAction; readonly trial: string | null; readonly authority: EnrollmentAuthority };
const qaEnrollment = (expected: ReturnType<typeof receipt>): Image26Enrollment =>
  Object.defineProperty({ ...expected }, "authority", { value: { kind: "qa-trial", trial: expected.trial }, enumerable: false }) as Image26Enrollment;

/** Both the initial source contract and the checkout seal are required after payment.
 * A flag change can suspend a dispatch but cannot upgrade or downgrade a paid job. */
export async function image26EnrollmentOf(db: Reader, gameId: string): Promise<Image26Enrollment | null> {
  const seal = await db.auditLog.findUnique({ where: { id: id(gameId) } });
  const source = await readIdentitySourcePin(db, gameId);
  const production = source?.authority?.kind === "production" ? source.authority : null;
  if (production) {
    // Never the QA seal, and never a trial: the production pin admits only the production seal.
    require26(seal && seal.entityId === gameId && seal.entityType === "Game" && seal.actorType === "SYSTEM"
      && seal.actorId === null && seal.action === productionAction && seal.metaJson && !source!.trial);
    let body: unknown;
    try { body = JSON.parse(seal.metaJson); }
    catch { throw Error("IMAGE26: invalid checkout seal"); }
    require26(body && typeof body === "object" && "world" in body && "level" in body);
    const { world, level } = body;
    require26((world === "kingdom" || world === "journey" || timeWorld(world)) && (level === "detectives" || level === "explorers"));
    const expected = productionReceipt(gameId, world, level, production.grant);
    require26(seal.metaJson === JSON.stringify(expected) && await localPatchPainterRelease(db, gameId) === expected.painter);
    return { ...expected, authority: production };
  }
  const selected = source?.trial;
  if (!selected && !seal) return null;
  require26(selected && seal && seal.entityId === gameId && seal.entityType === "Game" && seal.actorType === "SYSTEM"
    && seal.actorId === null && seal.action === action && seal.metaJson);
  let body: unknown;
  try { body = JSON.parse(seal.metaJson); }
  catch { throw Error("IMAGE26: invalid checkout seal"); }
  require26(body && typeof body === "object" && "world" in body && "level" in body && "trial" in body);
  const { world, level, trial } = body;
  require26(selected === trial && (await seats(db, selected)).games.has(gameId));
  require26((world === "kingdom" || world === "journey" || timeWorld(world)) && (level === "detectives" || level === "explorers"));
  const expected = receipt(gameId, selected, world, level, source.face);
  require26(seal.metaJson === JSON.stringify(expected) && await localPatchPainterRelease(db, gameId) === expected.painter);
  return qaEnrollment(expected);
}

/**
 * image26-production/v1: whether an enrollment is the one this deployment runs. A QA trial enrollment: exactly the old
 * `pin.trial === QA_IMAGE26_TRIAL`. A production enrollment: a production deployment with no QA trial. Not an
 * authority check; every send still asks the enrolled authority.
 */
export const image26PinCurrent = (pin: Image26Enrollment) => pin.authority.kind === "production"
  ? env().APP_ENV === "production" && !env().QA_IMAGE26_TRIAL : pin.trial === env().QA_IMAGE26_TRIAL;

export function image26Selection(scenes: readonly { sceneSlug: string; sceneVersion: number }[], searchLevel: string | null) {
  const world = scenes[0] && worldOfBoard(scenes[0].sceneSlug);
  require26(world && (world.slug === "journey" || world.slug === "kingdom" || timeWorld(world.slug)) &&
    (searchLevel === "detectives" || searchLevel === "explorers"));
  const boards = new Set(boardSlugs(world));
  require26(boards.size === 9 && scenes.length === 9 && scenes.every(s =>
    s.sceneVersion === (searchLevel === "detectives" ? 13 : 12) && boards.delete(s.sceneSlug)));
  return { world: world.slug, level: searchLevel } as const;
}

export class Image26TrialFull extends Error {
  constructor() { super("IMAGE26: all three checkout seats have already been allocated"); }
}
class SeatConflict extends Error {}

/** Only the database portion of checkout can be retried. A unique seat conflict or
 * a serialization abort means this transaction did not commit. Nothing here
 * retries an unknown connection failure, webhook or call to a payment provider. */
export async function retryImage26Checkout<T>(work: () => Promise<T>): Promise<T> {
  // Ordinary orders need the same protection against a confirmed DB abort,
  // but must never retry a trial-specific seat allocation or a PSP request.
  const trial = env().QA_IMAGE26_TRIAL;
  return retryDatabaseWrite(work, {
    attempts: 5,
    retryAdditional: error => !!trial && error instanceof SeatConflict,
  });
}

export async function sealImage26(tx: Prisma.TransactionClient, gameId: string, payment: string) {
  const source = await readIdentitySourcePin(tx, gameId);
  if (source?.authority?.kind === "production") return sealProductionImage26(tx, gameId, payment, source.authority);
  const draftTrial = source?.trial;
  if (!draftTrial) {
    require26(env().LOCAL_PATCH_IDENTITY_SOURCE !== FACE_CROP && !env().QA_IMAGE26_SYNTHETIC_SHA256 &&
      !await tx.auditLog.findUnique({ where: { id: id(gameId) } }));
    return;
  }
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true, scenes: true } });
  const child = game.childProfile;
  require26(env().APP_ENV === "qa" && payment === "mock" && env().PAYMENT_PROVIDER === "mock" &&
    game.styleVersion === "local-patch-world-v1" && !game.deletedAt && !game.paidAt && !game.readyAt && !game.configJson &&
    game.ownerId && child && child.ownerId === game.ownerId && !child.deletedAt && child.originalPhotoAssetId &&
    !child.identityAssetId && !child.avatarAssetId && !await tx.generationJob.findFirst({ where: { gameId } }));
  const { world, level } = image26Selection(game.scenes, game.searchLevel);
  const trial = activeTrial();
  require26(trial === draftTrial && qaTrialOperatorsConfigured(env().ALERT_EMAILS));
  require26(source.face === (env().LOCAL_PATCH_IDENTITY_SOURCE === FACE_CROP) &&
    (!source.face || validFaceSelection(JSON.parse(child.photoCropJson ?? "null"))));
  const expected = receipt(gameId, trial, world, level, source.face);
  const { worldCeilingMicroUsdOf } = await import("./world-cost-rule");
  require26(await worldCeilingMicroUsdOf(tx, gameId) === 6_000_000);
  const { kingdomGenerationReleaseOf } = await import("./kingdom-generation-release");
  const { sourcePlacementReleaseOf } = await import("./source-placement-release");
  const placement = await sourcePlacementReleaseOf(tx, gameId);
  require26(placement?.baseSceneVersion === expected.version &&
    (placement.version === "time-travel-placement/v1") === (world === "time-travel") &&
    ((await kingdomGenerationReleaseOf(tx, gameId))?.version ?? null) === expected.kingdomRelease);
  const photo = await tx.asset.findUniqueOrThrow({ where: { id: child.originalPhotoAssetId } });
  require26(photo.type === "ORIGINAL_PHOTO" && photo.visibility === "PRIVATE" && photo.status === "READY" &&
    photo.ownerId === game.ownerId && permittedSyntheticSource((await tx.fileBlob.findUniqueOrThrow({ where: { key: photo.storagePath } })).data));
  if (await tx.order.findFirst({ where: { gameId } })) {
    require26(JSON.stringify(await image26EnrollmentOf(tx, gameId)) === JSON.stringify(expected));
    return;
  }
  require26(await localPatchPainterRelease(tx, gameId) === expected.painter);
  // The unique seat primary key arbitrates concurrent checkout transactions.
  const { games, free } = await seats(tx, trial);
  require26(!games.has(gameId));
  if (!free) throw new Image26TrialFull();
  try {
    await tx.auditLog.create({ data: { id: free, actorType: "SYSTEM", action: seatAction, entityType: "SyntheticTrial",
      entityId: trial, metaJson: JSON.stringify({ gameId }) } });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "P2002") throw new SeatConflict();
    throw error;
  }
  await tx.auditLog.create({ data: { id: id(gameId), actorType: "SYSTEM", action, entityType: "Game",
    entityId: gameId, metaJson: JSON.stringify(expected) } });
}

/**
 * image26-production/v1: the production checkout seal, written inside the checkout claim transaction. It needs the
 * enrolled authority to hold on this deployment (the provider and storage the claim runs on, the live grant), the
 * whole unstarted draft with its private photo and a valid face selection, and every pin it was born with. No seat
 * (production is not a three-seat trial) and no hash of the photo. The primary key of the seal arbitrates
 * concurrent claims; an existing order reseals only to the same bytes.
 */
async function sealProductionImage26(tx: Prisma.TransactionClient, gameId: string, payment: string,
  authority: Extract<EnrollmentAuthority, { kind: "production" }>) {
  require26(payment === "payplus" && enrolledAuthorityLive(authority, { paymentId: payment, storageId: env().STORAGE_PROVIDER }));
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true, scenes: true } });
  const child = game.childProfile;
  require26(game.styleVersion === "local-patch-world-v1" && !game.deletedAt && !game.paidAt && !game.readyAt && !game.configJson &&
    game.ownerId && child && child.ownerId === game.ownerId && !child.deletedAt && child.originalPhotoAssetId &&
    !child.identityAssetId && !child.avatarAssetId && !await tx.generationJob.findFirst({ where: { gameId } }));
  let crop: unknown;
  try { crop = JSON.parse(child.photoCropJson ?? "null"); }
  catch { crop = null; }
  require26(validFaceSelection(crop));
  const { world, level } = image26Selection(game.scenes, game.searchLevel);
  const expected = productionReceipt(gameId, world, level, authority.grant);
  const { worldCeilingMicroUsdOf } = await import("./world-cost-rule");
  require26(await worldCeilingMicroUsdOf(tx, gameId) === 6_000_000);
  const { kingdomGenerationReleaseOf } = await import("./kingdom-generation-release");
  const { sourcePlacementReleaseOf } = await import("./source-placement-release");
  const placement = await sourcePlacementReleaseOf(tx, gameId);
  require26(placement?.baseSceneVersion === expected.version &&
    (placement.version === "time-travel-placement/v1") === (world === "time-travel") &&
    ((await kingdomGenerationReleaseOf(tx, gameId))?.version ?? null) === expected.kingdomRelease);
  const photo = await tx.asset.findUniqueOrThrow({ where: { id: child.originalPhotoAssetId } });
  require26(photo.type === "ORIGINAL_PHOTO" && photo.visibility === "PRIVATE" && photo.status === "READY" && photo.ownerId === game.ownerId);
  if (await tx.order.findFirst({ where: { gameId } })) {
    require26(isDeepStrictEqual(await image26EnrollmentOf(tx, gameId), { ...expected, authority }));
    return;
  }
  require26(await localPatchPainterRelease(tx, gameId) === expected.painter && !await tx.auditLog.findUnique({ where: { id: id(gameId) } }));
  await tx.auditLog.create({ data: { id: id(gameId), actorType: "SYSTEM", action: productionAction, entityType: "Game",
    entityId: gameId, metaJson: JSON.stringify(expected) } });
}
