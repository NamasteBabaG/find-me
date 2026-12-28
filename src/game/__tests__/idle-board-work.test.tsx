// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { MissionCopy } from "@/domain/game/mission";
import { HINT_PULSE_AFTER_MS } from "@/domain/game/hints";
import { ScenePlayer } from "../components/ScenePlayer";
import { GameI18nProvider } from "../i18n";
import { createPlayStore } from "../store/play-store";
import { publicBeachDemo } from "../../../content/demo/beach-v1";

/**
 * Work a board does while nobody touches it. On a slow tablet every render of the board is time taken from the
 * next drag frame (measured 2026-10-06), so an idle board renders only when something on it changes.
 */
const work = vi.hoisted(() => ({ missionCard: 0 }));
vi.mock("../components/MissionCard", async () => {
  const actual = await vi.importActual<typeof import("../components/MissionCard")>("../components/MissionCard");
  return { MissionCard(props: React.ComponentProps<typeof actual.MissionCard>) { work.missionCard += 1; return <actual.MissionCard {...props} />; } };
});
const rig = vi.hoisted(() => ({ viewport: { transform: { tx: 0, ty: 0, scale: 0.2 }, live() { return this.transform; }, viewport: { width: 1024, height: 768 }, fit: 0.2, isDragging: false, bind: {}, reset: () => {}, focusOn: () => {}, zoomBy: () => {} } }));
vi.mock("../engine/useViewport", () => ({ useViewport: () => rig.viewport }));
vi.mock("next/image", () => ({ default: ({ unoptimized: _u, fill: _f, ...props }: React.ImgHTMLAttributes<HTMLImageElement> & { unoptimized?: boolean; fill?: boolean }) => <img {...props} alt="" /> }));
const copy: MissionCopy = { successByTarget: {}, itemByTarget: {}, wrongTarget: "Other", wrongTargetNoItem: "Other", bonus: "Bonus", fallbackSuccess: "Found" };

class LoadedImage {
  static instances: LoadedImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = "";
  decode() { return Promise.resolve(); }
  removeAttribute() {}
  constructor() { LoadedImage.instances.push(this); }
}

beforeEach(() => {
  work.missionCard = 0; LoadedImage.instances = [];
  vi.stubGlobal("React", React); vi.stubGlobal("Image", LoadedImage);
  vi.useFakeTimers();
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});
afterEach(() => { cleanup(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("an idle board", () => {
  it("does not re-render every second, and still lights the hint once the search has gone on long enough", async () => {
    const config = publicBeachDemo("en"), scene = config.scenes[0]!;
    const store = createPlayStore(config, { copy, readOnlyPreview: true, skipGift: true });
    store.getState().openScene(scene.slug);
    store.getState().dispatch({ type: "START", now: Date.now() });
    function Player() { const state = useStore(store); return <GameI18nProvider locale="en"><ScenePlayer scene={scene} mission={state.mission!} store={state} onBack={state.goToMap} onSceneComplete={state.completeScene} /></GameI18nProvider>; }
    const view = render(<Player />);
    await act(async () => { for (const image of LoadedImage.instances) image.onload?.(); });
    // Past the curtain, the HUD's quiet fold and every other opening timer.
    act(() => vi.advanceTimersByTime(8000));
    const settled = work.missionCard;
    const hint = view.container.querySelector(".mission__hintbtn")!;
    expect(hint.classList.contains("mission__hintbtn--pulse")).toBe(false);
    // One second at a time, as a clock would tick (a single act would batch eleven ticks into one render).
    for (let second = 8; second < 19; second += 1) act(() => vi.advanceTimersByTime(1000));
    act(() => vi.advanceTimersByTime(HINT_PULSE_AFTER_MS - 19_000 - 50));
    expect(work.missionCard).toBe(settled); // eleven quiet seconds, no renders
    expect(hint.classList.contains("mission__hintbtn--pulse")).toBe(false);
    act(() => vi.advanceTimersByTime(100));
    expect(view.container.querySelector(".mission__hintbtn")!.classList.contains("mission__hintbtn--pulse")).toBe(true);
    store.getState().stopAlbumSync?.();
  });
});
