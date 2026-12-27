import lightArt from "../../../content/board-games-art.json";
import { gameAssetId } from "../adventure/image-binding";
import { BOARDS_PER_WORLD, MISSIONS_PER_BOARD } from "../package";
import { gameWorlds, type ArtRect, type GameConfig, type PlayWorld, type SceneConfig } from "./config";
import { sceneIsComplete, sceneProgress, type GameProgress } from "./progress";
import { isCollectionVersion } from "../scene/local-patch-versions";

export type Activity = "quiz" | "pair" | "boards" | "hunt" | "memory";

export interface PictureSpot {
  id: string;
  area: ArtRect;
  clue: string;
  // Precomposed, public examples can omit the layer. Game boards must always supply it.
  layer?: { url: string; rect: ArtRect; behind: boolean; z: number; clip?: ArtRect };
}
export interface Picture {
  id: string;
  title: string;
  base: string;
  // The full-size painting, for paper only. Set when the games use a lighter copy.
  print?: string;
  front?: string;
  thumb: string;
  width: number;
  height: number;
  spots: PictureSpot[];
}
export interface Shelf {
  id: string;
  title: string;
  boards: Picture[];
}

function valid(r: ArtRect) {
  return (
    [r.x, r.y, r.w, r.h].every(Number.isFinite) &&
    r.x >= 0 &&
    r.y >= 0 &&
    r.w > 0 &&
    r.h > 0 &&
    r.x + r.w <= 1.00001 &&
    r.y + r.h <= 1.00001
  );
}
const crosses = (a: ArtRect, b: ArtRect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A test crop of the background is not a character, even when it has a hit box. */
export function hasOriginalHides(board: Picture): boolean {
  const ids = board.spots.map((s) => s.layer && gameAssetId(s.layer.url));
  return ids.length === MISSIONS_PER_BOARD && ids.every(Boolean) && new Set(ids).size === ids.length;
}

const xEnd = (r: ArtRect) => r.x + r.w;
const yEnd = (r: ArtRect) => r.y + r.h;

// Trim scenery that would cover another hide, preserving the saved scale
// and position. The cut runs through the gap between two separate hit boxes.
function protectHides(spots: PictureSpot[]) {
  for (const spot of spots) {
    const { layer, area } = spot;
    if (!layer) return false;
    const r = layer.rect;
    let x = r.x, y = r.y, right = xEnd(r), bottom = yEnd(r);
    for (const other of spots) {
      const b = other.area;
      if (spot === other || !crosses(r, b)) continue;
      if (crosses(area, b)) return false;
      const dx = Math.max(b.x - xEnd(area), area.x - xEnd(b));
      const dy = Math.max(b.y - yEnd(area), area.y - yEnd(b));
      if (dx >= dy) {
        if (area.x < b.x) right = Math.min(right, xEnd(area) + dx / 2);
        else x = Math.max(x, area.x - dx / 2);
      } else {
        if (area.y < b.y) bottom = Math.min(bottom, yEnd(area) + dy / 2);
        else y = Math.max(y, area.y - dy / 2);
      }
    }
    if (right <= x || bottom <= y) return false;
    if (x !== r.x || y !== r.y || right !== xEnd(r) || bottom !== yEnd(r))
      layer.clip = { x, y, w: right - x, h: bottom - y };
  }
  return true;
}

export function layerInset({ rect: r, clip: c }: NonNullable<PictureSpot["layer"]>) {
  if (!c) return undefined;
  return `inset(${100 * (c.y - r.y) / r.h}% ${100 * (xEnd(r) - xEnd(c)) / r.w}% ${100 * (yEnd(r) - yEnd(c)) / r.h}% ${100 * (c.x - r.x) / r.w}%)`;
}

/** Both renderers must use the same draw order and the saved patch coordinates. */
export function pictureLayers(board: Picture, behind: boolean) {
  return board.spots
    .flatMap((s) => (s.layer && s.layer.behind === behind ? [s.layer] : []))
    .sort((a, b) => a.z - b.z);
}

/** Nine full-size paintings weigh about 100 MB, too much for a phone. The copy is
 * bound to its source by hash; positions are fractions, so they stay the same. */
function gamesBase({ base, width, height }: SceneConfig["art"]): string {
  return lightArt.find((r) => r.source === base && r.sourceWidth === width && r.sourceHeight === height)?.games ?? base;
}

export function picture(scene: SceneConfig, progress: GameProgress): Picture | null {
  const spots: PictureSpot[] = [];
  const saved = sceneProgress(progress, scene.slug);
  for (const t of scene.targets) {
    const variant = saved.lastVariants[t.id] ?? "A";
    const sprite = t.spriteByVariant?.[variant] ?? t.sprite;
    const slot = t.slots[variant === "A" ? 0 : 1];
    if (sprite.kind !== "image" || !sprite.url || !sprite.rect || !valid(sprite.rect)) return null;
    const area = sprite.hitRect ?? sprite.rect;
    if (!valid(area) || !crosses(area, sprite.rect)) return null;
    if (spots.some((s) => crosses(s.area, area))) return null;
    spots.push({
      id: t.id,
      area,
      clue: slot.hintText,
      layer: {
        url: sprite.url,
        rect: sprite.rect,
        behind: slot.layer === "behindForeground",
        z: slot.zIndex,
      },
    });
  }
  if (!protectHides(spots)) return null;
  const base = gamesBase(scene.art);
  return {
    id: scene.slug,
    title: scene.name,
    base,
    ...(base === scene.art.base ? {} : { print: scene.art.base }),
    front: scene.art.foreground,
    width: scene.art.width,
    height: scene.art.height,
    thumb: scene.art.thumbnail === scene.art.base ? gamesBase(scene.art) : scene.art.thumbnail,
    spots,
  };
}

export type Access = { completed: number; shelf: Shelf | null };
/** Use permanent finds, never a replay round or the optional discoveries. Entirely scoped to one world. */
export function afterplay(config: GameConfig, world: PlayWorld, progress: GameProgress): Access | null {
  if (config.gameId !== progress.gameId || !gameWorlds(config).some((w) => w.slug === world.slug)) return null;
  const route = [...world.nodes].sort((a, b) => a.routeIndex - b.routeIndex);
  if (route.length !== BOARDS_PER_WORLD || new Set(route.map((n) => n.boardSlug)).size !== BOARDS_PER_WORLD)
    return null;
  const scenes: SceneConfig[] = [];
  for (const n of route) {
    const scene = config.scenes.find((s) => s.slug === n.boardSlug && s.worldSlug === world.slug);
    if (
      !scene ||
      scene.playMode !== "find-any" ||
      scene.artStatus !== "final" ||
      !isCollectionVersion(scene.version) ||
      scene.targets.length !== MISSIONS_PER_BOARD ||
      new Set(scene.targets.map((t) => t.id)).size !== MISSIONS_PER_BOARD
    )
      return null;
    scenes.push(scene);
  }
  const completed = scenes.filter((scene) => sceneIsComplete(progress, scene)).length;
  const locked = { completed, shelf: null };
  if (completed !== BOARDS_PER_WORLD) return locked;
  const boards: Picture[] = [];
  for (const scene of scenes) {
    const board = picture(scene, progress);
    if (!board) return locked;
    boards.push(board);
  }
  return { completed, shelf: { id: world.slug, title: world.name, boards } };
}
