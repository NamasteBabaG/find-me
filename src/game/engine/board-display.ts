import displayArt from "../../../content/board-display-art.json";
import webArt from "../../../content/board-web-art.json";
import demoBoard from "../../../content/home/demo-board.json";
import hero from "../../../content/home/hero-found.json";
import type { SceneConfig, SpriteRef } from "@/domain/game/config";

/** Only the public example. Give the viewport and its sticker crops the same
 * full-frame, pixels at 75% scale. The source config, logical stage size,
 * sprite geometry and album bindings stay untouched. */
export function resolveDemoDisplay(scene: SceneConfig, board: { artSha256: string; art: { base: string } } | null, avatarUrl: string) {
  if (board?.artSha256 !== demoBoard.sourceSha256 || board.art.base !== demoBoard.source
    || scene.art.base !== demoBoard.source || scene.art.width !== demoBoard.width || scene.art.height !== demoBoard.height) return null;
  const patch = (sprite: SpriteRef) => {
    if (sprite.kind !== "image") return sprite;
    const match = demoBoard.patches.find(p => p.source === sprite.url);
    return match ? { ...sprite, url: match.display } : sprite;
  };
  const targets = scene.targets.map(t => ({
    ...t, sprite: patch(t.sprite),
    spriteByVariant: t.spriteByVariant && {
      A: t.spriteByVariant.A && patch(t.spriteByVariant.A),
      B: t.spriteByVariant.B && patch(t.spriteByVariant.B),
    },
  }));
  return {
    scene: { ...scene, art: { ...scene.art, base: demoBoard.display }, targets },
    avatarUrl: avatarUrl === hero.face ? hero.faceThumb.src : avatarUrl,
  };
}

/** Delivery only. Immutable canonical art/configs still govern painting and review.
 * A new filename binds both source and display bytes; old/unbound boards retain
 * their original URL. Preload and the mounted image must use this same resolver.
 */
export function resolveDisplayBoardUrl(scene: SceneConfig, board?: { artSha256: string; art?: { base: string } }): string {
  if (!board || (board.art && board.art.base !== scene.art.base)) return scene.art.base;
  const bound = (entry: { source: string; sourceSha256: string; width: number; height: number }) =>
    entry.source === scene.art.base && entry.sourceSha256 === board.artSha256
    && entry.width === scene.art.width && entry.height === scene.art.height;
  // The lightest faithful copy first, then the near-lossless one, then the master.
  return webArt.find(entry => bound(entry) && entry.recipe === "webp-web-q90/v1")?.web
    ?? displayArt.find(entry => bound(entry) && entry.recipe === "webp-near60/v1")?.display
    ?? scene.art.base;
}

/** The same picture for every crop of the board (stickers, postcard, passport):
 * cutting them from the master downloaded the heavy file a second time. */
export function playArt(scene: SceneConfig, board?: { artSha256: string; art?: { base: string } }): SceneConfig["art"] {
  const base = resolveDisplayBoardUrl(scene, board);
  return base === scene.art.base ? scene.art : { ...scene.art, base };
}
