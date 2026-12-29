import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import raw from "../../../content/demo/balloons-v1-plan.json";
import { ReadyAdventureBoardSchema, contains, overlaps } from "../../domain/adventure/content";
import { gameAssetId } from "../../domain/adventure/image-binding";
import { usableVariants } from "../../domain/game/replay";
import { targetGeometry } from "../../game/engine/target-geometry";
import { buildDemoConfig } from "../demo";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const plan = ReadyAdventureBoardSchema.parse(raw);

describe("the home page's balloon-fair demo", () => {
  it.each(["he", "en"] as const)("is the default: one 4K painting, three hides and six finds (%s)", async locale => {
    const config = buildDemoConfig(locale), scene = config.scenes[0]!, book = config.adventure!.boards[0]!;
    expect(config.scenes.map(s => s.slug)).toEqual(["balloon-fair"]);
    expect(scene.name).toBe(plan.name[locale]);
    expect([config.gameId, scene.playMode, scene.findsRequiredToAdvance, book.collectionUi]).toEqual(["demo", "find-any", 3, "guided-v1"]);
    expect(book.discoveries.map(d => d.rarity)).toEqual(["common", "common", "common", "rare", "rare", "epic"]);
    const bytes = readFileSync(`public${scene.art.base}`), meta = await sharp(bytes).metadata();
    expect([meta.width, meta.height, sha(bytes)]).toEqual([3840, 2160, plan.art.sha256]);
    expect(scene.targets).toHaveLength(3);
    for (const target of scene.targets) {
      const { sprite, hitRect, head } = targetGeometry(scene, target, "A");
      if (sprite.kind !== "image" || !sprite.rect) throw new Error("A real patch is required");
      expect(sprite.url).toBe(`/demo/balloons-v1/${sha(readFileSync(`public${sprite.url}`))}.webp`);
      expect(gameAssetId(sprite.url)).toMatch(/^demo-balloons-v1-/);
      expect(usableVariants(target)).toEqual(["A"]);
      expect(plan.personalZones.some(zone => contains(zone, sprite.rect!))).toBe(true);
      for (const find of plan.discoveries) expect(overlaps(find.cardCrop, sprite.rect)).toBe(false);
      expect(head.x).toBeGreaterThan(hitRect.x0); expect(head.x).toBeLessThan(hitRect.x1);
    }
  });

  it("draws each hide over the same board: outside the child, the patch is the painting", async () => {
    const scene = buildDemoConfig("en").scenes[0]!;
    const base = sharp(`public${scene.art.base}`);
    for (const target of scene.targets) {
      if (target.sprite.kind !== "image" || !target.sprite.rect) throw new Error("A real patch is required");
      const { rect, url } = target.sprite;
      const crop = { left: Math.round(rect.x * 3840), top: Math.round(rect.y * 2160), width: 512, height: 768 };
      const [board, patch] = await Promise.all([base.clone().extract(crop).raw().toBuffer(), sharp(`public${url}`).raw().toBuffer()]);
      expect(patch.length).toBe(board.length);
      // No visible edge where the patch meets the painting.
      for (let y = 0; y < 768; y++) for (const x of y === 0 || y === 767 ? Array.from({ length: 512 }, (_, i) => i) : [0, 511]) {
        const i = (y * 512 + x) * 3;
        if (board[i] !== patch[i] || board[i + 1] !== patch[i + 1] || board[i + 2] !== patch[i + 2]) throw new Error(`Seam at ${target.id}: ${x},${y}`);
      }
    }
  });

  it("names a child for one request only", () => {
    const named = buildDemoConfig("en", "balloon-fair", "Example");
    expect(named.scenes[0]!.targets.every(t => t.mission === "Find Example")).toBe(true);
    expect(buildDemoConfig("en").child.name).toBe("Anna");
  });
});
