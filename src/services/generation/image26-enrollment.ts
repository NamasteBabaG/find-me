import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { IMAGE26, IDENTITY26, kingdomRelease26 } from "../../domain/generation/planner/image26";
import { boardSlugs } from "../../domain/world";
import { worldOfBoard } from "../../../content/worlds";
import { env } from "../../lib/env";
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

export async function wizardSourceAllowed(db: Reader, gameId: string, bytes: Uint8Array) {
  if (env().QA_IMAGE26_SYNTHETIC_SHA256) return permittedSyntheticSource(bytes) && await pinned(db, gameId) === activeTrial();
  return !await pinned(db, gameId);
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

function receipt(gameId: string, trial: string, world: "journey" | "kingdom", level: "explorers" | "detectives") {
  return { release: action, gameId, trial, world, level, version: level === "detectives" ? 13 as const : 12 as const,
    model: IMAGE26, contract: IDENTITY26.version, source: "full-source-v1", structuredReview: true, samePixelReview: "one-unreadable/v1",
    painter: LOCAL_PATCH_SUNBURST_PAINTER, kingdomRelease: kingdomRelease26(world, level) ?? null } as const;
}
export type Image26Enrollment = ReturnType<typeof receipt>;

/** Both the initial source contract and the checkout seal are required after payment.
 * A flag change can suspend a dispatch but cannot upgrade or downgrade a paid job. */
export async function image26EnrollmentOf(db: Reader, gameId: string): Promise<Image26Enrollment | null> {
  const seal = await db.auditLog.findUnique({ where: { id: id(gameId) } });
  const selected = await pinned(db, gameId);
  if (!selected && !seal) return null;
  require26(selected && seal && seal.entityId === gameId && seal.entityType === "Game" && seal.actorType === "SYSTEM"
    && seal.actorId === null && seal.action === action && seal.metaJson);
  let body: unknown;
  try { body = JSON.parse(seal.metaJson); }
  catch { throw Error("IMAGE26: invalid checkout seal"); }
  require26(body && typeof body === "object" && "world" in body && "level" in body && "trial" in body);
  const { world, level, trial } = body;
  require26(selected === trial && (await seats(db, selected)).games.has(gameId));
  require26((world === "kingdom" || world === "journey") && (level === "detectives" || level === "explorers"));
  const expected = receipt(gameId, selected, world, level);
  require26(seal.metaJson === JSON.stringify(expected) && await localPatchPainterRelease(db, gameId) === expected.painter);
  return expected;
}

export function image26Selection(scenes: readonly { sceneSlug: string; sceneVersion: number }[], searchLevel: string | null) {
  const world = scenes[0] && worldOfBoard(scenes[0].sceneSlug);
  require26(world && (world.slug === "journey" || world.slug === "kingdom") &&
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
  if (!env().QA_IMAGE26_TRIAL) return work();
  for (let attempt = 0; ; attempt++) {
    try { return await work(); }
    catch (error) {
      if (attempt >= 3 || (!(error instanceof SeatConflict) &&
        !(error instanceof Error && "code" in error && error.code === "P2034"))) throw error;
      await new Promise(resolve => setTimeout(resolve, (25 + Math.floor(Math.random() * 55)) * (attempt + 1)));
    }
  }
}

export async function sealImage26(tx: Prisma.TransactionClient, gameId: string, payment: string) {
  const draftTrial = await pinned(tx, gameId);
  if (!draftTrial) {
    require26(!env().QA_IMAGE26_SYNTHETIC_SHA256 && !await tx.auditLog.findUnique({ where: { id: id(gameId) } }));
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
  require26(trial === draftTrial);
  const expected = receipt(gameId, trial, world, level);
  const { worldCeilingMicroUsdOf } = await import("./world-cost-rule");
  require26(await worldCeilingMicroUsdOf(tx, gameId) === 6_000_000);
  const { kingdomGenerationReleaseOf } = await import("./kingdom-generation-release");
  const { sourcePlacementReleaseOf } = await import("./source-placement-release");
  require26((await sourcePlacementReleaseOf(tx, gameId))?.baseSceneVersion === expected.version &&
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
