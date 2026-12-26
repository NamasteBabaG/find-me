import timeE from "../../../../content/time-travel/v1/explorers.json";
import timeD from "../../../../content/time-travel/v1/detectives.json";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import near from "../../../../content/board-display-art.json";
import web from "../../../../content/board-web-art.json";
import journey from "../../../../content/detectives/source-v1.json";
import kingdom from "../../../../content/detectives/kingdom/source-v1.json";
import type { SceneConfig } from "@/domain/game/config";
import { resolveDisplayBoardUrl } from "../board-display";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const masters = [
  ...near.map(e => ({ path: `public${e.source}`, sha256: e.sourceSha256 })),
  ...journey.boards.map(b => ({ path: b.path, sha256: b.sha256 })),
  ...[...timeE.boards, ...timeD.boards].map(({source: {path,sha256}}) => ({path,sha256})),
  ...kingdom.boards.map(b => ({ path: b.path, sha256: b.sha256 })),
];

describe("the painting a family downloads while playing", () => {
  it("binds each copy to its exact master, with the same size and far fewer bytes", async () => {
    expect(new Set(web.map(e => e.source)).size).toBe(web.length);
    for (const e of web) {
      expect(masters).toContainEqual({ path: `public${e.source}`, sha256: e.sourceSha256 });
      const master = await sharp(`public${e.source}`).metadata(), copy = readFileSync(`public${e.web}`), made = await sharp(copy).metadata();
      expect([sha(copy), copy.length]).toEqual([e.webSha256, e.webBytes]);
      expect(e.web).toContain(e.webSha256.slice(0, 16));
      expect([made.width, made.height, made.format, made.hasAlpha]).toEqual([master.width, master.height, "webp", false]);
      expect(e.psnr).toBeGreaterThanOrEqual(36);
    }
  });

  it("sends every sold board as a picture of at most 4.5 MB", () => {
    for (const m of masters) {
      const source = m.path.replace(/^public/, ""), entry = web.find(e => e.source === source);
      const scene = { art: { base: source, width: entry?.width ?? 3840, height: entry?.height ?? 2160 } } as SceneConfig;
      const url = resolveDisplayBoardUrl(scene, { artSha256: m.sha256, art: { base: source } });
      expect(readFileSync(`public${url}`).length, source).toBeLessThan(4_500_000);
    }
  });

  it("falls back to the saved picture for anything it is not bound to", () => {
    const e = web[0]!, scene = { art: { base: e.source, width: e.width, height: e.height } } as SceneConfig;
    const board = { artSha256: e.sourceSha256, art: { base: e.source } };
    expect(resolveDisplayBoardUrl(scene, board)).toBe(e.web);
    expect(resolveDisplayBoardUrl(scene)).toBe(e.source);
    expect(resolveDisplayBoardUrl(scene, { ...board, artSha256: "f".repeat(64) })).toBe(e.source);
    expect(resolveDisplayBoardUrl(scene, { ...board, art: { base: "/other.webp" } })).toBe(e.source);
    expect(resolveDisplayBoardUrl({ ...scene, art: { ...scene.art, width: 1920 } }, board)).toBe(e.source);
  });
});
