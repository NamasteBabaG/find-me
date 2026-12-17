// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { buildDemoConfig } from "@/services/demo";
import type { GameConfig, SceneConfig } from "@/domain/game/config";
import { guidedFixture } from "@/domain/adventure/__tests__/guided-fixture";
import { adventureAlbum } from "@/domain/adventure/progress";
import { parseProgress } from "@/domain/game/progress";
import { GameI18nProvider } from "../i18n";
import { ScenePlayer } from "../components/ScenePlayer";
import { createPlayStore } from "../store/play-store";
import { targetGeometry } from "../engine/target-geometry";
import { stageToScreen } from "../engine/viewport-math";
import { sounds } from "../audio/sounds";
import { getDict } from "@/i18n";
import { MISSION_HINT_READ_MS, MISSION_PEEK_MS, MISSION_REOPEN_MS, TRAY_FIND_PEEK_MS, TRAY_OPEN_MS } from "../hud-timing";
import { HINT_PULSE_AFTER_MS } from "@/domain/game/hints";
import { STICKER_FLIGHT_MS } from "../components/Collection";
import hero from "../../../content/home/hero-found.json";
import demoBoard from "../../../content/home/demo-board.json";

const originalDecode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode");
function mountedDecode(decode: (image: HTMLImageElement) => Promise<void>) {
  Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: function(this: HTMLImageElement) { return decode(this); } });
}

// Actual viewport hook, pointer handlers, RAF, bubble, particles and store.
// Only browser layout/image loading are supplied; no network or persistence.
class LayoutObserver {
  static latest: LayoutObserver;
  constructor(private readonly callback: (entries: Array<{ contentRect: { width: number; height: number } }>) => void) {}
  observe(target: Element) { if (target.classList.contains("viewport")) LayoutObserver.latest = this; }
  disconnect() {}
  resize(width: number, height: number) { this.callback([{ contentRect: { width, height } }]); }
}
class LoadedImage {
  static stalled = new Set<string>();
  static instances: LoadedImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  src = "";
  fetchPriority = "";
  decode() { return Promise.resolve(); }
  removeAttribute(name: string) { if (name === "src") this.src = ""; }
  constructor() { LoadedImage.instances.push(this); }
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("ResizeObserver", LayoutObserver);
  vi.stubGlobal("Image", LoadedImage);
  LoadedImage.instances = [];
  LoadedImage.stalled.clear();
  mountedDecode(() => Promise.resolve());
  vi.useFakeTimers();
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
});
afterEach(() => {
  cleanup(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  if (originalDecode) Object.defineProperty(HTMLImageElement.prototype, "decode", originalDecode);
  else Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
});

function sceneFixture(): SceneConfig {
  const scene = structuredClone(buildDemoConfig("en").scenes[0]!);
  const source = scene.targets[0]!;
  return { ...scene, version: 7, playMode: "find-any", appearancesPerBoard: 5, findsRequiredToAdvance: 3, intro: undefined, ambient: [], bonus: undefined,
    // All five distinct hit footprints are in the initial portrait viewport.
    targets: Array.from({ length: 5 }, (_, index) => ({ ...source, id: `hide-${index}`, success: [`Found ${index}!`], spriteByVariant: undefined,
      sprite: { kind: "image", url: `/synthetic-${index}.png`, width: 512, height: 768,
        rect: { x: 0.33 + index * 0.055, y: 0.3, w: 0.08, h: 0.35 },
        hitRect: { x: 0.3525 + index * 0.055, y: 0.4, w: 0.035, h: 0.15 } } })),
  };
}

function mixedLegacyScene(): SceneConfig {
  const original = sceneFixture();
  const scene: SceneConfig = { ...original, version: 6, playMode: undefined, appearancesPerBoard: undefined, findsRequiredToAdvance: undefined,
    targets: original.targets.slice(0, 2) };
  scene.targets[1]!.sprite = { kind: "composed", faceUrl: "/synthetic-legacy-face.png", bodyTemplate: "beach_float" };
  return scene;
}

async function mountPlayer(size: { width: number; height: number }, scene = sceneFixture(), saved: string[] = [], expectStarted = true, suppliedConfig?: GameConfig, demo = false) {
  const config = suppliedConfig ?? { ...buildDemoConfig("en"), scenes: [scene], worlds: undefined, world: undefined };
  if (!suppliedConfig) config.child.avatarUrl = "";
  const store = createPlayStore(config, { demo, readOnlyPreview: !suppliedConfig, skipGift: true,
    copy: { wrongTarget: "Other", wrongTargetNoItem: "Other", bonus: "Bonus", fallbackSuccess: "Found" } });
  if (suppliedConfig) store.getState().hydrate();
  if (saved.length) store.setState({ progress: parseProgress(JSON.stringify({
    v: 1, gameId: config.gameId, revealed: true,
    scenes: { [scene.slug]: { sceneVersion: scene.version, foundTargetIds: saved } },
  }), config.gameId) });
  store.getState().openScene(scene.slug);
  function Player() { const state = useStore(store); return <GameI18nProvider locale="en">{state.mission ? <ScenePlayer scene={scene} mission={state.mission} store={state} onBack={state.goToMap} onSceneComplete={state.completeScene} /> : null}</GameI18nProvider>; }
  const view = render(<Player />);
  act(() => LayoutObserver.latest.resize(size.width, size.height));
  await act(async () => { for (const image of LoadedImage.instances) if (!LoadedImage.stalled.has(image.src)) image.onload?.(); });
  act(() => vi.advanceTimersByTime(1000));
  if (expectStarted) expect(store.getState().mission!.phase).toBe("searching");
  const stage = view.container.querySelector<HTMLElement>(".stage")!;
  const viewport = view.container.querySelector<HTMLElement>(".viewport")!;
  let pointerId = 0;
  const tap = (center: {x:number;y:number}) => {
    const [, tx, ty, scale] = stage.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/)!;
    const point = stageToScreen({ tx: Number(tx), ty: Number(ty), scale: Number(scale) }, center.x * scene.art.width, center.y * scene.art.height);
    expect(point.x).toBeGreaterThan(0); expect(point.x).toBeLessThan(size.width);
    expect(point.y).toBeGreaterThan(0); expect(point.y).toBeLessThan(size.height);
    pointerId += 1;
    for (const type of ["pointerdown", "pointerup"]) {
      const event = new MouseEvent(type, { bubbles: true, clientX: point.x, clientY: point.y });
      Object.defineProperty(event, "pointerId", { value: pointerId });
      fireEvent(viewport, event);
    }
  };
  const hit = (targetId: string) => {
    const target = scene.targets.find(item => item.id === targetId)!;
    const { center } = targetGeometry(scene, target, store.getState().mission!.plan.variants[targetId] ?? "A");
    tap(center);
  };
  const visible = () => Array.from(view.container.querySelectorAll("[data-target]"), element => element.getAttribute("data-target")!);
  const curtainOpen = () => view.container.querySelector(".scene__curtain")?.classList.contains("is-open");
  return { ...view, store, stage, viewport, hit, tap, visible, curtainOpen, scene };
}

describe("the who-to-find card does not stay on the board", () => {
  const away = (view: { container: HTMLElement }) => view.container.querySelector(".mission")!.classList.contains("mission--away");

  it("fades two seconds into each board, comes back from the face in the corner, and holds for a find and a stuck player", async () => {
    const player = await mountPlayer({ width: 1600, height: 900 });
    expect(away(player)).toBe(false);
    expect(player.container.querySelector(".mission-handle")).toBeNull();
    act(() => vi.advanceTimersByTime(MISSION_PEEK_MS));
    expect(away(player)).toBe(true);
    const card = player.container.querySelector(".mission")!;
    expect(card.getAttribute("aria-hidden")).toBe("true");
    expect(card.hasAttribute("inert")).toBe(true);

    // The face in the corner is the way back; it stays for a while, then fades again.
    fireEvent.click(screen.getByRole("button", { name: getDict("en").game.scene.showMissionCard }), { detail: 1 });
    expect(away(player)).toBe(false);
    expect(player.container.querySelector(".mission-handle")).toBeNull();
    act(() => vi.advanceTimersByTime(MISSION_REOPEN_MS - 1));
    expect(away(player)).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(away(player)).toBe(true);

    // A hint needs reading time.
    fireEvent.click(screen.getByRole("button", { name: getDict("en").game.scene.showMissionCard }), { detail: 1 });
    fireEvent.click(player.container.querySelector(".mission__hintbtn")!);
    act(() => vi.advanceTimersByTime(MISSION_HINT_READ_MS - 1));
    expect(away(player)).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(away(player)).toBe(true);

    // A find holds the card while its star flies in; the next hiding spot opens with it for two seconds.
    player.hit(player.visible()[0]!);
    expect(away(player)).toBe(false);
    let reopened = false;
    for (let step = 0; step < 40 && !reopened; step++) {
      await act(async () => { vi.advanceTimersByTime(100); for (const image of LoadedImage.instances) image.onload?.(); });
      reopened = player.store.getState().mission!.phase === "searching" && player.container.querySelector(".scene")!.getAttribute("data-turning") === "false" && !!player.curtainOpen();
      expect(away(player)).toBe(false);
    }
    expect(reopened).toBe(true);
    act(() => vi.advanceTimersByTime(MISSION_PEEK_MS));
    expect(away(player)).toBe(true);

    // A player who has not found anyone for a while is offered the hint once: the card comes back with its
    // pulsing button, then fades again and the face in the corner keeps pulsing. It does not stay.
    const mission = player.store.getState().mission!;
    act(() => vi.advanceTimersByTime(Math.max(0, mission.missionStartedAt + HINT_PULSE_AFTER_MS - Date.now())));
    expect(player.container.querySelector(".mission__hintbtn--pulse")).not.toBeNull();
    expect(away(player)).toBe(false);
    act(() => vi.advanceTimersByTime(MISSION_REOPEN_MS));
    expect(away(player)).toBe(true);
    expect(player.container.querySelector(".mission-handle--hint")).not.toBeNull();
  });
});

describe("tablet interaction feedback", () => {
  it("schedules a find sound before subscribers render, once, and keeps progress if audio fails", async () => {
    const player = await mountPlayer({ width: 1366, height: 1024 });
    const order: string[] = [];
    const play = vi.spyOn(sounds(), "play").mockImplementation(cue => {
      order.push(`audio:${cue}`);
      if (cue === "success") throw new Error("Synthetic unavailable audio device");
    });
    const unsubscribe = player.store.subscribe(() => order.push("state"));
    const targetId = player.visible()[0]!;
    player.hit(targetId);
    expect(order[0]).toBe("audio:success");
    expect(order.indexOf("state")).toBeGreaterThan(0);
    expect(play.mock.calls.filter(([cue]) => cue === "success")).toHaveLength(1);
    expect(player.store.getState().mission!.found[targetId]).toBeDefined();
    expect(player.store.getState().progress.scenes[player.scene.slug]!.foundTargetIds).toContain(targetId);
    unsubscribe();
  });

  it("idles cloud animation after opening and wakes it for the next hidden swap", async () => {
    const player = await mountPlayer({ width: 1366, height: 1024 });
    const curtain = () => player.container.querySelector(".scene__curtain")!;
    act(() => vi.advanceTimersByTime(1000));
    expect(curtain().classList.contains("is-settled")).toBe(true);
    player.hit(player.visible()[0]!);
    act(() => vi.advanceTimersByTime(2200));
    expect(curtain().classList.contains("is-open")).toBe(false);
    expect(curtain().classList.contains("is-settled")).toBe(false);
    await act(async () => { vi.advanceTimersByTime(560); });
    act(() => vi.advanceTimersByTime(160));
    expect(curtain().classList.contains("is-open")).toBe(true);
    expect(curtain().classList.contains("is-settled")).toBe(false);
    act(() => vi.advanceTimersByTime(999));
    expect(curtain().classList.contains("is-settled")).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(curtain().classList.contains("is-settled")).toBe(true);
  });
});

describe("guided discoveries through the real viewport", () => {
  it("collects exact small objects on a phone even when their invisible touch padding overlaps", async () => {
    const {config}=guidedFixture();
    window.localStorage.clear();
    const discoveries=config.adventure!.boards[0]!.discoveries;
    discoveries[0]!.hitRect={x:.49,y:.24,w:.008,h:.012};
    discoveries[1]!.hitRect={x:.513,y:.24,w:.008,h:.012};
    for(const d of discoveries.slice(0,2))d.cardCrop={...d.hitRect};
    const player=await mountPlayer({width:360,height:640},config.scenes[0]!,[],true,config);
    // Empty space inside both expanded reaches must not guess either object.
    player.tap({x:.505,y:.246});
    expect(player.store.getState().album!.discoveries).toHaveLength(0);
    act(()=>vi.advanceTimersByTime(400));
    player.tap({x:.494,y:.246});
    expect(player.store.getState().album!.discoveries.map(d=>d.discoveryId)).toEqual(['item-0']);
    act(()=>vi.advanceTimersByTime(400));
    player.tap({x:.517,y:.246});
    expect(player.store.getState().album!.discoveries.map(d=>d.discoveryId).sort()).toEqual(['item-0','item-1']);
    expect(Object.keys(player.store.getState().mission!.found)).toHaveLength(0);
  });
  it("replays the last child hint after an item hint moved the camera, without adding hint usage", async () => {
    const {config}=guidedFixture();
    window.localStorage.clear();
    const player=await mountPlayer({width:1600,height:900},config.scenes[0]!,[],true,config);
    const childHint=player.container.querySelector<HTMLButtonElement>('.mission__hintbtn')!;
    for(let i=0;i<3;i++)fireEvent.click(childHint);
    act(()=>vi.advanceTimersByTime(800));
    const childCamera=player.stage.style.transform;
    expect(player.store.getState().mission!.hintLevel).toBe(3);
    fireEvent.click(screen.getByRole('button',{name:'Discoveries: 0 of 6 collected'}));
    fireEvent.click(screen.getByRole('button',{name:'Item 4 — still hiding'}));
    for(let i=0;i<3;i++)fireEvent.click(player.container.querySelector('.collect__hint')!);
    act(()=>vi.advanceTimersByTime(800));
    expect(player.stage.style.transform).not.toBe(childCamera);
    expect(childHint.disabled).toBe(false);
    fireEvent.click(childHint);
    act(()=>vi.advanceTimersByTime(800));
    expect(player.stage.style.transform).toBe(childCamera);
    expect(player.store.getState().mission!.hintLevel).toBe(3);
    expect(player.container.querySelector('.discovery-hint-region')).toBeNull();
    expect(Object.keys(player.store.getState().mission!.found)).toHaveLength(0);
  });
  it("collects out of order, only once, and continues after the third child without a fourth child", async () => {
    const {config}=guidedFixture(), scene=config.scenes[0]!;
    window.localStorage.clear();
    const player=await mountPlayer({width:1600,height:900},scene,[],true,config);
    const discoveries=config.adventure!.boards[0]!.discoveries;
    const collect=(index:number)=>{const r=discoveries[index]!.hitRect;player.tap({x:r.x+r.w/2,y:r.y+r.h/2});};
    expect(player.visible()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button",{name:"Discoveries: 0 of 6 collected"}));
    fireEvent.click(screen.getByRole("button",{name:"Item 4 — still hiding"}));
    collect(2); collect(2);
    expect(player.store.getState().album!.discoveries).toHaveLength(1);
    expect(Object.keys(player.store.getState().mission!.found)).toHaveLength(0);
    // The new discovery is shown in the tray for a moment; the search for the chosen one then comes back.
    expect(player.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    // One act per stage: each stage's timer is armed by the render the previous one caused.
    for (const ms of [TRAY_OPEN_MS, STICKER_FLIGHT_MS, TRAY_FIND_PEEK_MS, 400]) act(()=>vi.advanceTimersByTime(ms));
    expect(player.container.querySelector(".collect__sheet")).toBeNull();
    expect(screen.getByText("Looking for")).toBeTruthy();
    // Waiting out the tray let the two quick taps above play as a double-tap zoom: fit the picture again.
    fireEvent.click(screen.getByRole("button",{name:getDict("en").game.scene.reset}));
    act(()=>vi.advanceTimersByTime(1000));
    expect(player.visible()).toHaveLength(1);
    for(let i=0;i<3;i++) {
      player.hit(player.visible()[0]!);
      // Let React commit each stage before the next timer: celebrate, close,
      // swap/decode, then reopen. Collection is blocked during this sequence.
      const count=player.store.getState().album!.discoveries.length;
      collect(3);expect(player.store.getState().album!.discoveries).toHaveLength(count);
      for(let step=0;step<5;step++) await act(async()=>{vi.advanceTimersByTime(1000);for(const image of LoadedImage.instances)image.onload?.();});
    }
    expect(player.store.getState().mission!.phase).toBe("complete");
    expect(player.visible()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button",{name:/^Stay and find \d+ more$/}));
    collect(4);
    expect(player.store.getState().album!.discoveries).toHaveLength(2);
    expect(screen.queryByText("Looking for")).toBeNull();
    expect(adventureAlbum(player.store.getState().album!).postcards.collected).toBe(1);
    expect(Object.keys(player.store.getState().mission!.found)).toHaveLength(3);
    expect(player.visible()).toHaveLength(0);
  });
});

describe("one child at a time through the actual animated viewport", () => {
  it("uses one lightweight home board for preload, play and stickers and still accepts a tap on the head", async () => {
    const config = buildDemoConfig("he"), scene = config.scenes[0]!;
    const player = await mountPlayer({ width: 390, height: 658 }, scene, [], false, config, true);
    act(() => vi.advanceTimersByTime(2000));
    const image = player.stage.querySelector<HTMLImageElement>(".stage__base")!;
    const url = image.getAttribute("src")!;
    expect(url).not.toBe(scene.art.base);
    expect(LoadedImage.instances.map(i => i.src)).toContain(url);
    expect(LoadedImage.instances.map(i => i.src)).not.toContain(scene.art.base);
    expect([image.width, image.height]).toEqual([scene.art.width, scene.art.height]);
    const patch = player.stage.querySelector<HTMLImageElement>("[data-target] img")!.getAttribute("src");
    expect(patch).toMatch(/^\/demo\/beach-v1\/display-/);
    expect(LoadedImage.instances.map(i => i.src)).toContain(patch);
    expect(player.container.querySelector(".mission__face")?.getAttribute("src")).toBe(hero.faceThumb.src);
    expect(player.curtainOpen()).toBe(true);
    fireEvent.click(player.container.querySelector(".collect__fab")!);
    const stickers = player.container.querySelectorAll<HTMLElement>(".sticker__picture");
    expect(stickers).toHaveLength(6);
    for (const sticker of stickers) expect(sticker.style.backgroundImage).toContain(url);
    fireEvent.click(player.container.querySelector(".collect__fab")!);
    act(() => vi.advanceTimersByTime(500));
    const target = scene.targets.find(t => t.id === player.visible()[0])!;
    const variant = player.store.getState().mission!.plan.variants[target.id] ?? "A";
    player.tap(targetGeometry(scene, target, variant).head);
    expect(player.store.getState().mission!.found[target.id]).toBeDefined();
  });

  it.each([
    { demo: true, scenario: "never requests the heavy board through the third find and demo finale" },
    { demo: false, scenario: "keeps the original memory and sticker images for a paid game" },
  ])("$scenario", async ({ demo }) => {
    window.localStorage.clear();
    const config = buildDemoConfig("en"), scene = config.scenes[0]!;
    if (!demo) config.gameId = "paid-test";
    // jsdom does not fetch CSS backgrounds. Track every assigned URL, including transient crops.
    const style = Object.getPrototypeOf(document.createElement("div").style) as CSSStyleDeclaration;
    const backgrounds = vi.spyOn(style, "backgroundImage", "set");
    const images = vi.spyOn(HTMLImageElement.prototype, "src", "set");
    const player = await mountPlayer({ width: 1600, height: 900 }, scene, [], false, config, demo);
    act(() => vi.advanceTimersByTime(3000));
    const item = config.adventure!.boards[0]!.discoveries[0]!.hitRect;
    player.tap({ x: item.x + item.w / 2, y: item.y + item.h / 2 });
    for (const ms of [TRAY_OPEN_MS, STICKER_FLIGHT_MS, TRAY_FIND_PEEK_MS, 400]) act(() => vi.advanceTimersByTime(ms));
    let lastPatch: string | null = null;
    for (let i = 0; i < 3; i++) {
      lastPatch = player.stage.querySelector("[data-target] img")!.getAttribute("src");
      player.hit(player.visible()[0]!);
      for (let step = 0; step < 5; step++) await act(async () => {
        vi.advanceTimersByTime(1000);
        for (const image of LoadedImage.instances) image.onload?.();
      });
    }
    expect(player.store.getState().mission!.phase).toBe("complete");
    const finale = player.container.querySelector(".passport-finale")!;
    const memory = finale.querySelector<HTMLElement>(".passport-memory")!;
    const stickers = finale.querySelectorAll<HTMLElement>(".passport-finale__items .album__crop");
    expect(stickers).toHaveLength(1);
    const requested = [...backgrounds.mock.calls.map(([url]) => url), ...images.mock.calls.map(([url]) => url),
      ...LoadedImage.instances.map(image => image.src)];
    expect(requested.join("\n")).not.toContain(demo ? scene.art.base : demoBoard.display);
    const expected = demo ? demoBoard.display : scene.art.base;
    expect(memory.style.backgroundImage).toContain(expected);
    expect(stickers[0]!.style.backgroundImage).toContain(expected);
    expect(memory.querySelector("img")!.getAttribute("src")).toBe(lastPatch);
  });

  it("opens a fully decoded board even if optional foreground never responds", async () => {
    const scene = sceneFixture();
    scene.art.foreground = "/never-settles.webp";
    LoadedImage.stalled.add(scene.art.foreground);
    const { store } = await mountPlayer({ width: 390, height: 844 }, scene);
    const optional = LoadedImage.instances.find(image => image.src === scene.art.foreground)!;
    expect(optional.onload).toBeTypeOf("function");
    act(() => vi.advanceTimersByTime(20_000));
    expect(store.getState().mission!.phase).toBe("searching");
    expect(optional.src).toBe("");
    expect(optional.onload).toBeNull();
    expect(optional.onerror).toBeNull();
  });

  it("releases the active board's preload sources and handlers when leaving", async () => {
    const player = await mountPlayer({ width: 1024, height: 768 });
    const owned = [...LoadedImage.instances];
    expect(owned).toHaveLength(3); // Board + current hide, followed by only the next hide.
    expect(owned.every(image => image.src.length > 0)).toBe(true);
    player.unmount();
    expect(owned.every(image => image.src === "" && image.onload === null && image.onerror === null)).toBe(true);
  });

  it("opens the current hide before a slow future hide, and ignores that speculative failure", async () => {
    const scene = sceneFixture(), nextUrl = "/synthetic-1.png";
    LoadedImage.stalled.add(nextUrl);
    const player = await mountPlayer({ width: 390, height: 650 }, scene);
    expect(player.visible()).toEqual(["hide-0"]);
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    expect(player.container.querySelector(".scene__stage")?.getAttribute("aria-busy")).toBe("false");
    expect(LoadedImage.instances.filter(image => image.fetchPriority === "high").map(image => image.src)).toEqual([scene.art.base, "/synthetic-0.png"]);
    const warmup = LoadedImage.instances.filter(image => image.fetchPriority === "low");
    expect(warmup.map(image => image.src)).toEqual([nextUrl]);
    expect(LoadedImage.instances.some(image => image.src === "/synthetic-2.png")).toBe(false);
    await act(async () => warmup[0]!.onerror?.());
    act(() => vi.advanceTimersByTime(20_000));
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__retry")).toBeNull();
    expect(player.store.getState().mission!.phase).toBe("searching");
  });
  it.each([{ width: 1280, height: 800 }, { width: 320, height: 650 }])("awards once, then lights one gold star only when its real flight lands at $width×$height", async size => {
    const player = await mountPlayer(size);
    const star = player.container.querySelector(".mission__stars .stars__slot")!;
    vi.spyOn(star, "getBoundingClientRect").mockReturnValue({ x: 180, y: 30, left: 180, top: 30, right: 204, bottom: 54, width: 24, height: 24, toJSON() {} });
    const lit = () => player.container.querySelectorAll(".mission__stars .is-lit").length;
    const play = vi.spyOn(sounds(), "play");
    expect(lit()).toBe(0);
    player.hit(player.visible()[0]!);
    const saved = player.store.getState().progress;
    expect(saved.scenes[player.scene.slug]!.foundTargetIds).toHaveLength(1);
    expect(lit()).toBe(0); // Neither an early award nor the old 1→0 blink.
    act(() => vi.advanceTimersByTime(349));
    expect(lit()).toBe(0); expect(player.container.querySelector(".starfly")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(player.container.querySelector(".starfly")).not.toBeNull(); expect(lit()).toBe(0);
    act(() => vi.advanceTimersByTime(849));
    expect(lit()).toBe(0);
    act(() => vi.advanceTimersByTime(1));
    expect(player.container.querySelector(".starfly")).toBeNull(); expect(lit()).toBe(1);
    expect(play.mock.calls.filter(([cue]) => cue === "star")).toHaveLength(1);
    expect(player.store.getState().progress).toBe(saved);
    act(() => vi.advanceTimersByTime(1000 + 560 + 160));
    expect(lit()).toBe(1); expect(player.visible()).toHaveLength(1);
    expect(player.store.getState().progress).toBe(saved);
  });

  it("takes a find that arrives late from the account into the live board, and the next child is still found by a tap", async () => {
    const player = await mountPlayer({ width: 1280, height: 800 });
    const lit = () => player.container.querySelectorAll(".mission__stars .is-lit").length;
    const [first, second] = player.store.getState().mission!.plan.order;
    expect(player.visible()).toEqual([first]);
    // The account's answer, late, with the first child found on another device.
    act(() => { player.store.getState().dispatch({ type: "ADOPT_FOUND", found: { [first!]: { hintsUsed: 0, misses: 0, elapsedMs: 0 } }, now: Date.now() }); });
    expect(player.store.getState().mission!.phase).toBe("searching");
    expect(player.container.querySelector(".scene")?.getAttribute("data-mission-phase")).toBe("searching");
    expect(player.visible()).toEqual([second]);
    expect(lit()).toBe(1);
    // No restart happened: after the new mounted image decodes, a real tap on
    // the next child is accepted without another intro or celebration.
    await act(async () => {});
    expect(player.curtainOpen()).toBe(true);
    player.hit(second!);
    expect(player.store.getState().mission!.phase).toBe("found");
    expect(Object.keys(player.store.getState().mission!.found).sort()).toEqual([first!, second!].sort());
    expect(player.store.getState().progress.scenes[player.scene.slug]!.foundTargetIds).toHaveLength(2);
    // The tapped child's star still flies and lands on its own; the adopted one stays lit meanwhile.
    expect(lit()).toBe(1);
    act(() => vi.advanceTimersByTime(350 + 850));
    expect(lit()).toBe(2);
  });

  it("restores a saved star without replaying its flight and cancels an in-flight landing when leaving", async () => {
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), ["hide-1", "hide-3"]);
    const slots = player.container.querySelectorAll(".mission__stars .stars__slot");
    vi.spyOn(slots[2]!, "getBoundingClientRect").mockReturnValue({ x: 180, y: 30, left: 180, top: 30, right: 204, bottom: 54, width: 24, height: 24, toJSON() {} });
    const play = vi.spyOn(sounds(), "play");
    expect(player.container.querySelectorAll(".mission__stars .is-lit")).toHaveLength(2);
    expect(player.container.querySelector(".starfly")).toBeNull();
    player.hit(player.visible()[0]!);
    act(() => vi.advanceTimersByTime(350));
    expect(player.container.querySelector(".starfly")).not.toBeNull();
    const savedIds = player.store.getState().progress.scenes[player.scene.slug]!.foundTargetIds!;
    player.unmount();
    act(() => vi.advanceTimersByTime(3000));
    expect(play.mock.calls.filter(([cue]) => cue === "star")).toHaveLength(0);
    const resumed = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), savedIds);
    expect(resumed.container.querySelectorAll(".mission__stars .is-lit")).toHaveLength(3);
    expect(resumed.container.querySelector(".starfly")).toBeNull();
  });

  it.each([false, true])("a skipped flight still lands its star without changing saved progress (reduced motion=%s)", async reduced => {
    const player = await mountPlayer({ width: 320, height: 650 });
    window.matchMedia = (() => ({ matches: reduced, addEventListener() {}, removeEventListener() {} })) as never;
    if (reduced) vi.spyOn(player.container.querySelector(".mission__stars .stars__slot")!, "getBoundingClientRect")
      .mockReturnValue({ x: 180, y: 30, left: 180, top: 30, right: 204, bottom: 54, width: 24, height: 24, toJSON() {} });
    // No mocked tray geometry in the other case: a missing layout is not a lost star.
    player.hit(player.visible()[0]!);
    const saved = player.store.getState().progress;
    act(() => vi.advanceTimersByTime(350));
    expect(player.container.querySelector(".starfly")).toBeNull();
    expect(player.container.querySelectorAll(".mission__stars .is-lit")).toHaveLength(1);
    expect(player.store.getState().progress).toBe(saved);
  });

  it("the final board names its actual adventure-bag destination after three, without claiming another place exists", async () => {
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), ["hide-0", "hide-1", "hide-2"]);
    const button = player.container.querySelector<HTMLButtonElement>(".mission__continue")!;
    expect(button.textContent).toContain("To my passport");
    expect(button.textContent).not.toContain("next place");
    const saved = player.store.getState().progress;
    fireEvent.click(button);
    expect(player.store.getState().screen).toBe("passport");
    expect(player.store.getState().progress).toBe(saved);
  });

  it("does not expose a cold mounted image before decode, even after off-DOM preloads finish and the phone resizes", async () => {
    const ready: Array<() => void> = [];
    mountedDecode(() => new Promise<void>(resolve => ready.push(resolve)));
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), [], false);
    expect(LoadedImage.instances).toHaveLength(2); // No future hide competes with the current decode.
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__loading")?.textContent).toBe(getDict("en").game.scene.loadingWorld);
    expect(player.container.querySelector(".scene__loading")?.closest('[aria-busy="true"]')).toBeNull();
    expect(player.container.querySelector(".scene__stage")?.getAttribute("aria-busy")).toBe("true");
    expect(player.store.getState().mission!.phase).toBe("intro");
    act(() => LayoutObserver.latest.resize(390, 720));
    const camera = player.stage.style.transform;
    act(() => vi.advanceTimersByTime(1500));
    expect(player.curtainOpen()).toBe(false);
    await act(async () => ready.forEach(resolve => resolve()));
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    // Clamping every animation frame may round sub-pixel floating point noise.
    const numericTransform = (value: string) => value.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    numericTransform(player.stage.style.transform).forEach((value, index) => expect(value).toBeCloseTo(numericTransform(camera)[index]!, 8));
    expect(player.store.getState().mission!.phase).toBe("searching");
    expect(player.visible()).toHaveLength(1);
  });

  it("samples an initial layout change before opening even when its resize notification has not arrived", async () => {
    const ready: Array<() => void> = [];
    mountedDecode(() => new Promise<void>(resolve => ready.push(resolve)));
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), [], false);
    const oldCamera = player.stage.style.transform;
    // Mobile browser chrome changed the actual box; ResizeObserver is pending.
    vi.spyOn(player.viewport, "getBoundingClientRect").mockReturnValue({
      width: 390, height: 720, x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 720, toJSON() {},
    });
    expect(player.curtainOpen()).toBe(false);
    await act(async () => ready.forEach(resolve => resolve()));
    const fitted = player.stage.style.transform;
    expect(fitted).not.toBe(oldCamera);
    expect(player.curtainOpen()).toBe(true);
    act(() => LayoutObserver.latest.resize(390, 720));
    act(() => vi.advanceTimersByTime(1000));
    expect(player.stage.style.transform).toBe(fitted);
    expect(player.store.getState().mission!.phase).toBe("searching");
  });

  it("holds the covered swap for the actual next sprite decode and a quiet resized viewport, without awarding another star", async () => {
    let slowUrl = ""; let decodeReady: (() => void) | undefined;
    mountedDecode(image => image.getAttribute("src") === slowUrl ? new Promise<void>(resolve => { decodeReady = resolve; }) : Promise.resolve());
    const player = await mountPlayer({ width: 390, height: 650 });
    const first = player.visible()[0]!;
    const next = player.store.getState().mission!.plan.order.find(id => id !== first)!;
    slowUrl = `/synthetic-${next.slice(-1)}.png`;
    player.hit(first);
    act(() => vi.advanceTimersByTime(2200));
    await act(async () => vi.advanceTimersByTime(560));
    expect(player.visible()).toEqual([next]);
    expect(decodeReady).toBeTypeOf("function");
    const progress = player.store.getState().progress;
    act(() => vi.advanceTimersByTime(1200));
    expect(player.curtainOpen()).toBe(false); // Old fixed160ms timer opened here.
    expect(player.container.querySelector(".scene__loading")?.textContent).toBe(getDict("en").game.scene.loadingNext);
    player.hit(next);
    expect(player.store.getState().progress).toBe(progress);
    await act(async () => decodeReady!());
    act(() => vi.advanceTimersByTime(100));
    act(() => LayoutObserver.latest.resize(390, 720));
    const fitted = player.stage.style.transform;
    act(() => vi.advanceTimersByTime(159));
    expect(player.curtainOpen()).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    act(() => LayoutObserver.latest.resize(390, 720));
    act(() => vi.advanceTimersByTime(1000));
    expect(player.stage.style.transform).toBe(fitted);
    expect(player.store.getState().progress).toBe(progress);
    expect(player.visible()).toEqual([next]);
  });

  it("covers a remotely adopted current hide and blocks keyboard finding until the replacement image decodes", async () => {
    let slowUrl = "", ready!: () => void;
    mountedDecode(image => image.getAttribute("src") === slowUrl ? new Promise<void>(resolve => { ready = resolve; }) : Promise.resolve());
    const scene = sceneFixture();
    // Put each synthetic hide under the initial keyboard cursor; the viewport
    // must still route Enter through the covered-board guard during a swap.
    for (const target of scene.targets) if (target.sprite.kind === "image") target.sprite.hitRect = { x: .48, y: .425, w: .04, h: .15 };
    const player = await mountPlayer({ width: 390, height: 650 }, scene);
    const first = player.visible()[0]!, next = player.store.getState().mission!.plan.order.find(id => id !== first)!;
    slowUrl = `/synthetic-${next.slice(-1)}.png`;
    const before = player.store.getState().progress;
    act(() => player.store.getState().dispatch({ type: "ADOPT_FOUND", now: Date.now(),
      found: { [first]: { hintsUsed: 0, misses: 0, elapsedMs: 0 } } }));
    await act(async () => {});
    expect(player.visible()).toEqual([next]);
    expect(ready).toBeTypeOf("function");
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__loading")).not.toBeNull();
    expect(player.container.querySelector(".scene__stage")?.getAttribute("aria-busy")).toBe("true");
    fireEvent.keyDown(player.viewport, { key: "Enter" }); // Aim at the middle.
    fireEvent.keyDown(player.viewport, { key: "Enter" }); // Try the covered hide.
    expect(player.store.getState().progress).toBe(before);
    expect(player.store.getState().mission!.found[next]).toBeUndefined();
    await act(async () => ready());
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    expect(player.store.getState().progress).toBe(before);
    fireEvent.keyDown(player.viewport, { key: "Enter" });
    expect(player.store.getState().mission!.found[next]).toBeDefined();
    expect(player.store.getState().progress.scenes[scene.slug]!.foundTargetIds).toEqual([first, next]);
  });

  it("waits for the real next image load when the browser has no decode API", async () => {
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), [], false);
    const loaded = (image: HTMLImageElement) => {
      Object.defineProperty(image, "naturalWidth", { configurable: true, value: 512 });
      Object.defineProperty(image, "complete", { configurable: true, value: true });
      fireEvent.load(image);
    };
    await act(async () => { player.container.querySelectorAll<HTMLImageElement>("img.stage__base, [data-target] img").forEach(loaded); });
    act(() => vi.advanceTimersByTime(1000));
    expect(player.store.getState().mission!.phase).toBe("searching");
    player.hit(player.visible()[0]!);
    act(() => vi.advanceTimersByTime(2200));
    await act(async () => vi.advanceTimersByTime(560));
    const next = player.container.querySelector<HTMLImageElement>("[data-target] img")!;
    expect(next.complete).toBe(false);
    act(() => vi.advanceTimersByTime(1200));
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__loading")?.textContent).toBe(getDict("en").game.scene.loadingNext);
    const progress = player.store.getState().progress;
    player.hit(player.visible()[0]!);
    expect(player.store.getState().progress).toBe(progress);
    await act(async () => loaded(next));
    act(() => vi.advanceTimersByTime(160));
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
  });

  it("retries a failed native image without decode, ignoring the abandoned element's late load", async () => {
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), [], false);
    const loaded = (image: HTMLImageElement) => {
      Object.defineProperty(image, "naturalWidth", { configurable: true, value: 512 });
      Object.defineProperty(image, "complete", { configurable: true, value: true });
      fireEvent.load(image);
    };
    await act(async () => { player.container.querySelectorAll<HTMLImageElement>("img.stage__base, [data-target] img").forEach(loaded); });
    act(() => vi.advanceTimersByTime(1000));
    player.hit(player.visible()[0]!);
    act(() => vi.advanceTimersByTime(2200));
    await act(async () => vi.advanceTimersByTime(560));
    const abandoned = player.container.querySelector<HTMLImageElement>("[data-target] img")!;
    await act(async () => fireEvent.error(abandoned));
    expect(player.container.querySelector(".scene__retry")).not.toBeNull();
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    await act(async () => fireEvent.click(player.container.querySelector(".scene__retry-card button")!));
    const replacement = player.container.querySelector<HTMLImageElement>("[data-target] img")!;
    expect(replacement).not.toBe(abandoned);
    await act(async () => { LoadedImage.instances.forEach(image => image.onload?.()); loaded(abandoned); });
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__loading")?.textContent).toBe(getDict("en").game.scene.loadingNext);
    await act(async () => { player.container.querySelectorAll<HTMLImageElement>("img.stage__base, [data-target] img").forEach(loaded); });
    act(() => vi.advanceTimersByTime(160));
    expect(player.container.querySelector(".scene__retry")).toBeNull();
    expect(player.curtainOpen()).toBe(true);
  });

  it("keeps a mixed legacy SVG face critical when its earlier speculative warmup failed", async () => {
    const scene = mixedLegacyScene(), faceUrl = "/synthetic-legacy-face.png";
    const player = await mountPlayer({ width: 390, height: 650 }, scene);
    expect(player.visible()).toEqual(["hide-0"]);
    expect(player.curtainOpen()).toBe(true);
    const speculative = LoadedImage.instances.find(image => image.src === faceUrl && image.fetchPriority === "low")!;
    expect(speculative).toBeDefined();
    await act(async () => speculative.onerror?.());
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__retry")).toBeNull();
    player.hit("hide-0");
    act(() => vi.advanceTimersByTime(2200));
    await act(async () => vi.advanceTimersByTime(560));
    expect(player.visible()).toEqual(["hide-1"]);
    expect(player.container.querySelector("[data-target] image")?.getAttribute("href")).toBe(faceUrl);
    const selected = LoadedImage.instances.find(image => image.src === faceUrl && image.fetchPriority === "high")!;
    expect(selected).toBeDefined();
    const progress = player.store.getState().progress;
    act(() => vi.advanceTimersByTime(1200));
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__loading")?.textContent).toBe(getDict("en").game.scene.loadingNext);
    expect(player.container.querySelector(".scene__retry")).toBeNull();
    await act(async () => selected.onload?.());
    act(() => vi.advanceTimersByTime(160));
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    expect(player.store.getState().progress).toBe(progress);
    expect(Object.keys(player.store.getState().mission!.found)).toEqual(["hide-0"]);
  });

  it.each(["error", "timeout"] as const)("retries a selected legacy SVG face after %s without accepting its abandoned late decode", async failure => {
    const scene = mixedLegacyScene(), faceUrl = "/synthetic-legacy-face.png";
    const player = await mountPlayer({ width: 390, height: 650 }, scene);
    player.hit("hide-0");
    act(() => vi.advanceTimersByTime(2200));
    await act(async () => vi.advanceTimersByTime(560));
    const abandoned = player.container.querySelector<SVGImageElement>("[data-target] image")!;
    const selected = LoadedImage.instances.find(image => image.src === faceUrl && image.fetchPriority === "high")!;
    let lateDecode!: () => void;
    vi.spyOn(selected, "decode").mockImplementation(() => new Promise<void>(resolve => { lateDecode = resolve; }));
    await act(async () => selected.onload?.());
    expect(lateDecode).toBeTypeOf("function");
    if (failure === "error") await act(async () => fireEvent.error(abandoned));
    else await act(async () => vi.advanceTimersByTime(20_000));
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__retry")).not.toBeNull();
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    const progress = player.store.getState().progress;
    await act(async () => fireEvent.click(player.container.querySelector(".scene__retry-card button")!));
    expect(player.container.querySelector("[data-target] image")).not.toBe(abandoned);
    await act(async () => { lateDecode(); fireEvent.load(abandoned); fireEvent.error(abandoned); });
    act(() => vi.advanceTimersByTime(160));
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__retry")).toBeNull();
    expect(player.container.querySelector(".scene__loading")?.textContent).toBe(getDict("en").game.scene.loadingNext);
    await act(async () => { LoadedImage.instances.forEach(image => image.onload?.()); });
    act(() => vi.advanceTimersByTime(160));
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    expect(player.store.getState().progress).toBe(progress);
    expect(Object.keys(player.store.getState().mission!.found)).toEqual(["hide-0"]);
  });

  it("keeps a failed mounted decode behind the retry screen until an explicit successful retry", async () => {
    let rejectDecode: ((reason: Error) => void) | undefined;
    mountedDecode(() => new Promise<void>((_resolve, reject) => { rejectDecode = reject; }));
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), [], false);
    await act(async () => rejectDecode!(new Error("cold decode failed")));
    expect(player.container.querySelector(".scene__retry")).not.toBeNull();
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    expect(player.curtainOpen()).toBe(false);
    mountedDecode(() => Promise.resolve());
    await act(async () => fireEvent.click(player.container.querySelector(".scene__retry-card button")!));
    await act(async () => { for (const image of LoadedImage.instances) image.onload?.(); });
    act(() => vi.advanceTimersByTime(1000));
    expect(player.container.querySelector(".scene__retry")).toBeNull();
    expect(player.curtainOpen()).toBe(true);
    expect(player.store.getState().mission!.phase).toBe("searching");
  });

  it("ignores a timed-out image's late resolution while a new decode is still pending", async () => {
    const oldReady: Array<() => void> = [], newReady: Array<() => void> = [];
    mountedDecode(() => new Promise<void>(resolve => oldReady.push(resolve)));
    const player = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), [], false);
    act(() => vi.advanceTimersByTime(20_000));
    expect(player.container.querySelector(".scene__retry")).not.toBeNull();
    expect(player.container.querySelector(".scene__loading")).toBeNull();
    mountedDecode(() => new Promise<void>(resolve => newReady.push(resolve)));
    await act(async () => fireEvent.click(player.container.querySelector(".scene__retry-card button")!));
    await act(async () => { for (const image of LoadedImage.instances) image.onload?.(); oldReady.forEach(resolve => resolve()); });
    expect(player.curtainOpen()).toBe(false);
    expect(player.container.querySelector(".scene__loading")?.textContent).toBe(getDict("en").game.scene.loadingWorld);
    expect(player.store.getState().mission!.phase).toBe("intro");
    await act(async () => newReady.forEach(resolve => resolve()));
    expect(player.curtainOpen()).toBe(true);
    expect(player.container.querySelector(".scene__loading")).toBeNull();
  });

  it("does not flash the clouds or decode the unchanged board again when the fifth child disappears", async () => {
    const decode = vi.fn(() => Promise.resolve());
    mountedDecode(decode);
    const scene = sceneFixture();
    const saved = scene.targets.slice(0, 4).map(target => target.id);
    const player = await mountPlayer({ width: 390, height: 650 }, scene, saved);
    expect(decode).toHaveBeenCalledTimes(2); // Actual mounted board and last child.
    player.hit(player.visible()[0]!);
    await act(async () => vi.advanceTimersByTime(2200));
    expect(player.visible()).toEqual([]);
    expect(player.curtainOpen()).toBe(true);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(player.store.getState().mission!.phase).toBe("complete");
    expect(player.store.getState().progress.scenes[scene.slug]!.foundTargetIds).toHaveLength(5);
  });

  it.each([{ width: 1280, height: 800 }, { width: 390, height: 650 }])("finds all five via pointers, swaps under clouds and completes without a stuck curtain at $width×$height", async size => {
    const player = await mountPlayer(size);
    const { store, stage, hit, visible, curtainOpen, container, scene } = player;
    const initialCamera = stage.style.transform;
    const seen: string[] = [];
    expect(visible()).toHaveLength(1);
    for (let count = 1; count <= 5; count++) {
      const current = visible()[0]!;
      expect(seen).not.toContain(current);
      seen.push(current);
      hit(current);
      expect(store.getState().mission!.phase).toBe("found");
      expect(visible()).toEqual([current]); // Including the fifth during its celebration.
      expect(container.querySelectorAll(".bubble")).toHaveLength(1);
      expect(container.querySelectorAll(".found-particles")).toHaveLength(1);
      expect(store.getState().progress.scenes[scene.slug]!.foundTargetIds).toHaveLength(count);
      act(() => vi.advanceTimersByTime(2199));
      expect(visible()).toEqual([current]);
      expect(curtainOpen()).toBe(true);
      expect(container.querySelectorAll(".bubble")).toHaveLength(1);
      expect(stage.style.transform).toBe(initialCamera); // No forced find zoom in v7.
      act(() => vi.advanceTimersByTime(1));
      expect(container.querySelector(".bubble")).toBeNull();
      if (count === 5) {
        expect(store.getState().mission!.phase).toBe("complete");
        expect(visible()).toEqual([]);
        expect(curtainOpen()).toBe(true);
        act(() => vi.advanceTimersByTime(1000));
        expect(container.querySelector(".complete__card")).not.toBeNull();
        expect(curtainOpen()).toBe(true);
        expect(store.getState().progress.scenes[scene.slug]!.completed).toBe(true);
        break;
      }
      expect(curtainOpen()).toBe(false);
      expect(visible()).toEqual([current]);
      act(() => vi.advanceTimersByTime(559));
      expect(visible()).toEqual([current]);
      expect(store.getState().mission!.phase).toBe("found");
      await act(async () => vi.advanceTimersByTime(1));
      expect(visible()).toHaveLength(1);
      expect(visible()).not.toContain(current);
      expect(store.getState().mission!.phase).toBe("searching");
      expect(curtainOpen()).toBe(false);
      // Pointer delivery behind the closed curtain cannot award the next star.
      const savedProgress = store.getState().progress;
      hit(visible()[0]!);
      expect(store.getState().progress).toBe(savedProgress);
      act(() => vi.advanceTimersByTime(159));
      expect(curtainOpen()).toBe(false);
      act(() => vi.advanceTimersByTime(1));
      expect(curtainOpen()).toBe(true);
      act(() => vi.advanceTimersByTime(400));
      expect(stage.style.transform).toBe(initialCamera);
      if (count === 3) expect(container.querySelector(".mission__continue")).not.toBeNull();
    }
    expect(new Set(seen).size).toBe(5);
  });

  it("keeps manual zoom through success feedback, then resets for the next hide under the clouds", async () => {
    const { store, stage, container, hit, visible, curtainOpen } = await mountPlayer({ width: 1280, height: 800 });
    const initialCamera = stage.style.transform;
    fireEvent.click(container.querySelectorAll(".scene__tools button")[0]!);
    act(() => vi.advanceTimersByTime(300));
    const zoomed = stage.style.transform;
    expect(zoomed).not.toBe(initialCamera);
    hit(visible()[0]!);
    act(() => vi.advanceTimersByTime(2199));
    expect(stage.style.transform).toBe(zoomed);
    act(() => vi.advanceTimersByTime(1));
    expect(curtainOpen()).toBe(false);
    await act(async () => vi.advanceTimersByTime(560));
    expect(store.getState().mission!.phase).toBe("searching");
    expect(visible()).toHaveLength(1);
    expect(stage.style.transform).toBe(initialCamera);
    expect(curtainOpen()).toBe(false);
    act(() => vi.advanceTimersByTime(160));
    expect(curtainOpen()).toBe(true);
    act(() => vi.advanceTimersByTime(200));
    hit(visible()[0]!);
    expect(store.getState().mission!.phase).toBe("found");
  });

  it("restores non-prefix saved finds but only shows and awards the next unfound hide", async () => {
    const saved = ["hide-1", "hide-3"];
    const { store, visible, hit, scene, container } = await mountPlayer({ width: 390, height: 650 }, sceneFixture(), saved);
    expect(visible()).toHaveLength(1);
    expect(saved).not.toContain(visible()[0]);
    expect(Object.keys(store.getState().mission!.found).sort()).toEqual(saved);
    hit(visible()[0]!);
    expect(store.getState().progress.scenes[scene.slug]!.foundTargetIds).toHaveLength(3);
    act(() => vi.advanceTimersByTime(2200));
    await act(async () => vi.advanceTimersByTime(560));
    act(() => vi.advanceTimersByTime(400));
    expect(visible()).toHaveLength(1);
    expect(store.getState().progress.scenes[scene.slug]!.foundTargetIds).not.toContain(visible()[0]);
    expect(container.querySelector(".mission__continue")).not.toBeNull();
  });

  it("keeps the legacy serial focus, cloud turn and reset choreography", async () => {
    const scene: SceneConfig = { ...sceneFixture(), version: 6, playMode: undefined, appearancesPerBoard: undefined, findsRequiredToAdvance: undefined };
    scene.targets = scene.targets.slice(1, 4);
    const { store, stage, hit, visible, curtainOpen } = await mountPlayer({ width: 1280, height: 800 }, scene);
    const initialCamera = stage.style.transform;
    const first = visible()[0]!;
    hit(first);
    act(() => vi.advanceTimersByTime(500));
    expect(stage.style.transform).not.toBe(initialCamera);
    expect(store.getState().mission!.phase).toBe("found");
    act(() => vi.advanceTimersByTime(1700));
    expect(curtainOpen()).toBe(false);
    await act(async () => vi.advanceTimersByTime(560));
    act(() => vi.advanceTimersByTime(400));
    expect(store.getState().mission!.phase).toBe("searching");
    expect(store.getState().mission!.currentIndex).toBe(1);
    expect(visible()).toHaveLength(1);
    expect(visible()).not.toContain(first);
    expect(stage.style.transform).toBe(initialCamera);
    expect(curtainOpen()).toBe(true);
  });
});
