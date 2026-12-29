import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import entries from "../../../../content/board-display-art.json";
import web from "../../../../content/board-web-art.json";
import journey from "../../../../content/adventures/wizard-refresh-art.json";
import kingdom from "../../../../content/adventures/wizard-kingdom-art.json";
import type { SceneConfig } from "@/domain/game/config";
import { resolveDemoDisplay, resolveDisplayBoardUrl } from "../board-display";
import { targetGeometry } from "../target-geometry";
import { publicBalloonDemo } from "../../../../content/demo/balloons-v1";

const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const sceneFor = (e: typeof entries[number]) => ({ art: { base: e.source, width: e.width, height: e.height } }) as SceneConfig;

describe("immutable source-bound player transport", () => {
  it.each(["he", "en"] as const)("keeps the home demo below 1.5 MB including all hide patches without cropping or changing the master (%s)", async locale => {
    const config = publicBalloonDemo(locale);
    const scene = config.scenes[0]!, board = config.adventure!.boards[0]!;
    const original = JSON.stringify(config);
    const shown = resolveDemoDisplay(scene, board, config.child.avatarUrl)!.scene;
    const url = shown.art.base;
    const display = readFileSync(`public${url}`);
    let totalBytes = display.length;
    expect(url).toContain(digest(display).slice(0, 16));
    const { width, height, format } = await sharp(display).metadata();
    expect([width, height, format]).toEqual([scene.art.width * 3 / 4, scene.art.height * 3 / 4, "webp"]);
    expect([shown.art.width, shown.art.height]).toEqual([scene.art.width, scene.art.height]);
    for (const [i, target] of scene.targets.entries()) {
      const before = targetGeometry(scene, target, "A"), after = targetGeometry(shown, shown.targets[i]!, "A");
      if (before.sprite.kind !== "image" || after.sprite.kind !== "image") throw Error("Missing demo patch");
      expect(after).toEqual({ ...before, sprite: { ...before.sprite, url: after.sprite.url } });
      const patch = readFileSync(`public${after.sprite.url}`);
      totalBytes += patch.length;
      expect(after.sprite.url).toContain(digest(patch).slice(0, 16));
      const expected = await sharp(`public${before.sprite.url}`).resize(before.sprite.width * 3 / 4).webp({ quality: 58, effort: 6 }).toBuffer();
      expect(patch.equals(expected)).toBe(true);
    }
    expect(totalBytes).toBeLessThan(1_500_000);
    expect(JSON.stringify(config)).toBe(original);
    expect(resolveDisplayBoardUrl(scene, board)).toBe(scene.art.base);
    expect(resolveDemoDisplay(scene, null, config.child.avatarUrl)).toBeNull();
    expect(resolveDemoDisplay(scene, { ...board, artSha256: "0".repeat(64) }, config.child.avatarUrl)).toBeNull();
    expect(resolveDemoDisplay({ ...scene, art: { ...scene.art, width: 1920 } }, board, config.child.avatarUrl)).toBeNull();
  });

  it("ships the complete public painting scaled uniformly, without a crop", async () => {
    const config = publicBalloonDemo("en"), scene = config.scenes[0]!;
    const shown = resolveDemoDisplay(scene, config.adventure!.boards[0]!, config.child.avatarUrl)!;
    const expected = await sharp(`public${scene.art.base}`).resize(scene.art.width * 3 / 4).webp({ quality: 58, effort: 6 }).toBuffer();
    expect(readFileSync(`public${shown.scene.art.base}`).equals(expected)).toBe(true);
  });

  it("only uses the derivative for the exact saved master, dimensions and path", () => {
    expect(entries).toHaveLength(18);
    for (const e of entries) {
      const scene = sceneFor(e), board = { artSha256: e.sourceSha256, art: { base: e.source } };
      const saved = JSON.stringify([scene, board]);
      expect(resolveDisplayBoardUrl(scene, board)).toBe(web.find(w => w.source === e.source)?.web ?? e.display);
      expect(resolveDisplayBoardUrl(scene)).toBe(e.source);
      expect(resolveDisplayBoardUrl(scene, { ...board, artSha256: "f".repeat(64) })).toBe(e.source);
      expect(resolveDisplayBoardUrl(scene, { ...board, art: { base: "/other.webp" } })).toBe(e.source);
      expect(resolveDisplayBoardUrl({ ...scene, art: { ...scene.art, width: 1920 } }, board)).toBe(e.source);
      expect(JSON.stringify([scene, board])).toBe(saved);
    }
    const legacy = { art: { base: "/scenes/legacy/base.webp", width: 3840, height: 2160 } } as SceneConfig;
    expect(resolveDisplayBoardUrl(legacy, { artSha256: entries[0]!.sourceSha256 })).toBe(legacy.art.base);
  });
  it("ships smaller WebP files with unchanged dimensions and byte-bound provenance for every canonical board", async () => {
    const masters = [...journey, ...kingdom];
    expect(new Set(entries.map(e => e.source)).size).toBe(masters.length);
    for (const e of entries) {
      expect(masters).toContainEqual({ path: `public${e.source}`, sha256: e.sourceSha256 });
      const original = readFileSync(`public${e.source}`), display = readFileSync(`public${e.display}`);
      expect(digest(original)).toBe(e.sourceSha256);
      expect(digest(display)).toBe(e.displaySha256);
      expect(e.display).toContain(e.displaySha256.slice(0, 16));
      expect(display.length).toBe(e.displayBytes);
      expect(original.length).toBe(e.sourceBytes);
      expect(display.length).toBeLessThan(original.length);
      expect(e.maxChannelError).toBeLessThanOrEqual(2);
      expect(e.recipe).toBe("webp-near60/v1");
      const metadata = await sharp(display).metadata();
      expect([metadata.width, metadata.height, metadata.format, metadata.hasAlpha]).toEqual([e.width, e.height, "webp", false]);
    }
  });
});
