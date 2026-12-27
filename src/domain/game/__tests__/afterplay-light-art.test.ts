import timeE from "../../../../content/time-travel/v1/explorers.json";
import timeD from "../../../../content/time-travel/v1/detectives.json";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import explorers from "../../../../content/board-display-art.json";
import journey from "../../../../content/detectives/source-v1.json";
import kingdom from "../../../../content/detectives/kingdom/source-v1.json";
import light from "../../../../content/board-games-art.json";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { afterplay } from "../afterplay";
import { afterplayFixture } from "./afterplay-fixture";

const sha = (url: string) => createHash("sha256").update(readFileSync("public" + url)).digest("hex");
const sold = [
  ...explorers.map((e) => ({ url: e.source, sha256: e.sourceSha256 })),
  ...[...journey.boards, ...kingdom.boards, ...[...timeE.boards, ...timeD.boards].map(b=>b.source)].map((b) => ({ url: b.path.replace(/^public/, ""), sha256: b.sha256 })),
];

describe("light pictures for the games after the journey", () => {
  it("has one bound copy for each sold board, small enough for a phone", () => {
    expect(sold).toHaveLength(54);
    for (const board of sold) {
      const row = light.find((r) => r.source === board.url);
      expect(row, board.url).toBeDefined();
      expect(row!.sourceSha256).toBe(board.sha256);
      expect(sha(row!.games)).toBe(row!.gamesSha256);
      expect(row!.games).toContain(row!.gamesSha256.slice(0, 16));
      expect(row!.height).toBe(Math.round((row!.width * row!.sourceHeight) / row!.sourceWidth));
      expect(row!.gamesBytes).toBeLessThan(2_500_000);
    }
    for (let i = 0; i < sold.length; i += 9) {
      const world = sold.slice(i, i + 9).map((b) => light.find((r) => r.source === b.url)!.gamesBytes);
      expect(world.reduce((a, b) => a + b, 0)).toBeLessThan(20_000_000);
    }
  });

  it("uses the light copy in the games and keeps the saved size and positions", () => {
    const { config, world, progress } = afterplayFixture();
    const row = light[0]!;
    const art = { ...config.scenes[0]!.art, base: row.source, width: row.sourceWidth, height: row.sourceHeight };
    config.scenes[0] = { ...config.scenes[0]!, art };
    const boards = afterplay(config, world, progress)!.shelf!.boards;
    expect(boards[0]).toMatchObject({ base: row.games, print: row.source, width: row.sourceWidth, height: row.sourceHeight });
    // Detectives boards have no small picture of their own: the full painting is their thumbnail.
    config.scenes[0] = { ...config.scenes[0]!, art: { ...art, thumbnail: row.source } };
    expect(afterplay(config, world, progress)!.shelf!.boards[0]!.thumb).toBe(row.games);
    // A board without a copy, or one with another logical size, keeps its own picture.
    expect(boards[1]!.base).toBe(config.scenes[1]!.art.base);
    expect(boards[1]!.print).toBeUndefined();
    config.scenes[0] = { ...config.scenes[0]!, art: { ...art, width: 1920, height: 1080 } };
    expect(afterplay(config, world, progress)!.shelf!.boards[0]!.base).toBe(row.source);
  });

  it("speaks about pictures, not boards, and announces a winner without a gender", () => {
    expect(JSON.stringify(afterCopy.he)).not.toContain("לוח");
    expect(Object.values(afterCopy.en).flat().join(" ")).not.toMatch(/\bboards?\b/i);
    expect(afterCopy.he.wins).toEqual(["ניצחון לקבוצה 1!", "ניצחון לקבוצה 2!"]);
  });
});
