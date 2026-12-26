// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import web from "../../../../content/board-web-art.json";
import { guidedFixture } from "../../../domain/adventure/__tests__/guided-fixture";
import { playArt, resolveDisplayBoardUrl } from "../../engine/board-display";
import { GameI18nProvider } from "../../i18n";
import { Collection } from "../Collection";

beforeEach(() => {
  vi.stubGlobal("React", React);
  window.matchMedia = ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** A sold board, exactly as a saved game pins it. */
function sold() {
  const { config } = guidedFixture(), entry = web[0]!;
  const art = { ...config.scenes[0]!.art, base: entry.source, thumbnail: entry.source, width: entry.width, height: entry.height };
  const scene = { ...config.scenes[0]!, art };
  const board = { ...config.adventure!.boards[0]!, artSha256: entry.sourceSha256, art: { base: entry.source, width: entry.width, height: entry.height } };
  return { scene, board, entry };
}

it("the discovery stickers reuse the painting already downloaded instead of fetching the heavy master", () => {
  const { scene, board, entry } = sold();
  const view = render(<GameI18nProvider locale="en"><Collection board={board} scene={scene} collectedIds={[]} selectedId={null} hintLevel={0} disabled={false} muted={false} onSelect={vi.fn()} onHint={vi.fn()} /></GameI18nProvider>);
  fireEvent.click(view.container.querySelector(".collect__fab")!);
  const crops = [...view.container.querySelectorAll<HTMLElement>(".album__crop")];
  expect(crops.length).toBeGreaterThanOrEqual(6);
  expect(resolveDisplayBoardUrl(scene, board)).toBe(entry.web);
  for (const crop of crops) expect(crop.style.backgroundImage).toBe(`url("${entry.web}")`);
});

it("an unbound or changed board keeps its own saved picture", () => {
  const { scene, board, entry } = sold();
  expect(playArt(scene, board)).toEqual({ ...scene.art, base: entry.web });
  expect(playArt(scene, { ...board, artSha256: "f".repeat(64) })).toBe(scene.art);
  expect(playArt(scene, undefined)).toBe(scene.art);
});
