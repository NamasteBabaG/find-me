import { timeSet } from "../../content/time-travel/registry";
import { activeWorlds, allWorlds, findWorld, worldOfBoard } from "../../content/worlds";
import { findScene } from "../../content/scenes";
import { boardSlugs, type WorldDefinition } from "@/domain/world";
import { isOfferedWorld } from "@/domain/offering";
import type { Container } from "./container";
import { activeSceneSlugs } from "./scene-catalog.service";

/**
 * Worlds, filtered by what is actually playable and approved for sale.
 *
 * A world is only offered when it is in the approved offering (domain/offering) and every one of its nine boards is
 * active: half a journey is not a journey, and a parent must never buy a map with a hole in it.
 */
export async function purchasableWorlds(c: Container, sceneVersion?: number): Promise<WorldDefinition[]> {
  const active = new Set(await activeSceneSlugs(c));
  return activeWorlds().filter((w) => w.purchasable && isOfferedWorld(w.slug) &&
    (w.slug !== "time-travel" || c.storage.id === "db" && !!c.worldCostRule && !!c.explorersOperationalRelease && !!c.detectivesOperationalRelease &&
      !!c.leanRelease && !!c.visualReview && !!c.pinDualVisualReview && (sceneVersion === undefined || sceneVersion === 12 || sceneVersion === 13)) &&
    boardSlugs(w).every((slug) =>
    active.has(slug) && (sceneVersion === undefined || findScene(slug, sceneVersion)?.active === true)));
}

export async function purchasableWorldSlugs(c: Container): Promise<string[]> {
  return (await purchasableWorlds(c)).map((w) => w.slug);
}

export function worldBySlug(slug: string): WorldDefinition {
  const world = findWorld(slug);
  if (!world) throw new Error(`Unknown world "${slug}"`);
  return world;
}

/** Every board of these worlds, in journey order, worlds in their own order. */
export function boardsOfWorlds(worldSlugs: readonly string[]): string[] {
  return worldSlugs.flatMap((slug) => boardSlugs(worldBySlug(slug)));
}

/**
 * Which worlds a game owns.
 *
 * Derived from the boards the game actually has, so it stays true without a
 * migration: a game owns a world when it holds all nine of its boards. Upgrades
 * add boards, which is what grants the world.
 */
export function worldsOwned(boardSlugsInGame: readonly string[]): WorldDefinition[] {
  const local = timeSet(boardSlugsInGame);
  if (local) return [local];
  const held = new Set(boardSlugsInGame);
  return activeWorlds().filter((w) => boardSlugs(w).every((slug) => held.has(slug)));
}

/**
 * What a game holds, in the words the product uses.
 *
 * The library, the manage page, the admin and the mails all passed
 * `scenes.length` into a sentence that said "worlds", so a one-world game read
 * as "9 worlds" the moment the parent had paid for it. A game holds worlds,
 * places and hiding spots; this is the one place that counts them.
 */
export interface GameShape {
  worlds: number;
  places: number;
  spots: number;
}

export function gameShape(boards: readonly (string | { sceneSlug: string; sceneVersion: number })[]): GameShape {
  const slugs = boards.map(board => typeof board === "string" ? board : board.sceneSlug);
  const spots = boards.reduce((n, board) => n + (typeof board === "string"
    ? findScene(board)?.targets.length ?? 3
    : findScene(board.sceneSlug, board.sceneVersion)?.targets.length ?? 3), 0);
  return { worlds: worldsOwned(slugs).length, places: boards.length, spots };
}

/** The world a board belongs to, for progress and the map. */
export function worldForBoard(boardSlug: string): WorldDefinition | undefined {
  return worldOfBoard(boardSlug);
}

/**
 * Worlds this person has already paid for.
 *
 * A parent who bought the second world should never be shown it behind a lock,
 * and that has to survive closing the tab: ownership is a fact in the database —
 * a game they own whose boards belong to that world, with a paid order against
 * it — not something remembered in the browser.
 *
 * Only PAID counts. A refunded game is not an owned world.
 */
export async function ownedWorldSlugs(c: Container, userId: string | null | undefined): Promise<string[]> {
  if (!userId) return [];
  const games = await c.db.game.findMany({
    where: { ownerId: userId, deletedAt: null, orders: { some: { paymentStatus: "PAID" } } },
    select: { scenes: { select: { sceneSlug: true } } },
  });
  const played = new Set(games.flatMap((g) => g.scenes.map((s) => s.sceneSlug)));
  return allWorlds()
    .filter((w) => boardSlugs(w).some((slug) => played.has(slug)))
    .map((w) => w.slug);
}
