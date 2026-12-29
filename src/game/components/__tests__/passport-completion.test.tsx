// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { publicBeachDemo } from "../../../../content/demo/beach-v1";
import { emptyAdventureProgress, recordAdventureEvent } from "@/domain/adventure/progress";
import { createPlayStore } from "../../store/play-store";
import { GameI18nProvider } from "../../i18n";
import { PassportCompletion } from "../PassportCompletion";
import { readPassportPreferences } from "../../engine/passport-storage";
import { getDict } from "@/i18n";

const audio = vi.hoisted(() => ({ muted: false, restoreMutePreference() { return false; }, subscribeMuted() { return () => {}; }, play: vi.fn(), unlock: vi.fn(), setScene: vi.fn(), startAmbient: vi.fn() }));
vi.mock("../../audio/sounds", () => ({ sounds: () => audio }));
vi.mock("../CelebrationOverlay", () => ({ CelebrationOverlay: () => <div data-testid="celebration" /> }));
vi.mock("../PassportMemory", () => ({ PassportMemory: ({ targetId }: { targetId: string }) => <span data-testid="memory">{targetId}</span> }));
const shelf = vi.hoisted(() => ({ open: false }));
vi.mock("@/domain/game/afterplay", async original => ({ ...await original<object>(), afterplay: () => ({ shelf: shelf.open }) }));
const copy = { wrongTarget: "no", wrongTargetNoItem: "no", bonus: "bonus", fallbackSuccess: "found" };

beforeEach(() => {
  vi.stubGlobal("React", React); vi.useFakeTimers(); localStorage.clear();
  window.matchMedia = (() => ({ matches: false })) as never;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  audio.play.mockClear(); shelf.open = false;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function fixture(owner = false) {
  const config = publicBeachDemo("en"), scene = config.scenes[0]!, board = config.adventure!.boards[0]!;
  let album = emptyAdventureProgress(config.gameId, config.adventure!);
  for (const targetId of board.targetIds) album = recordAdventureEvent(album, config.gameId, config.adventure!, { kind: "target-found", boardSlug: board.boardSlug, targetId, variant: "A" }).progress;
  album = recordAdventureEvent(album, config.gameId, config.adventure!, { kind: "discovery-found", boardSlug: board.boardSlug, discoveryId: board.discoveries[0]!.id }).progress;
  const store = { ...createPlayStore(config, { copy }).getState(), album, albumMode: owner ? "owner" as const : "guest" as const, albumState: "saved" as const, nextScene: vi.fn(() => "next-place"), openScene: vi.fn(), openPassport: vi.fn() };
  const onStay = vi.fn();
  const ui = () => <GameI18nProvider locale="en"><PassportCompletion store={store} scene={scene} onStay={onStay} /></GameI18nProvider>;
  return { store, scene, board, onStay, ui };
}

describe("passport completion choreography", () => {
  it.each([0, 1, 2])("labels and routes the final board correctly with %s worlds", count => {
    const f = fixture();
    Object.assign(f.store.config, { world: undefined, worlds: Array.from({ length: count }, (_, i) => ({ slug: `world-${i}` })) });
    const goToMap = vi.fn(), goToWorlds = vi.fn();
    Object.assign(f.store, { nextScene: () => null, goToMap, goToWorlds });
    render(f.ui());
    const g = getDict("en").game;
    fireEvent.click(screen.getByRole("button", { name: count > 1 ? g.hub.back : g.scene.backToMap }));
    expect(goToMap).toHaveBeenCalledTimes(count < 2 ? 1 : 0);
    expect(goToWorlds).toHaveBeenCalledTimes(count > 1 ? 1 : 0);
  });
  it.each([1, 2])("names the extra games beside the map only when a single world has opened them (%s worlds)", count => {
    shelf.open = true;
    const f = fixture(), goToMap = vi.fn(), goToWorlds = vi.fn(), g = getDict("en").game;
    Object.assign(f.store.config, { world: undefined, worlds: Array.from({ length: count }, (_, i) => ({ slug: `world-${i}` })) });
    Object.assign(f.store, { nextScene: () => null, goToMap, goToWorlds });
    render(f.ui());
    fireEvent.click(screen.getByRole("button", { name: count > 1 ? g.hub.back : g.scene.toMapAndGames }));
    expect(goToMap).toHaveBeenCalledTimes(count > 1 ? 0 : 1);
  });
  it("still leads to the next picture while one is waiting", () => {
    shelf.open = true;
    const f = fixture(); render(f.ui());
    expect(screen.queryByRole("button", { name: getDict("en").game.scene.toMapAndGames })).toBeNull();
    expect(screen.getByRole("button", { name: getDict("en").game.complete.next })).toBeTruthy();
  });
  it("mounts the memory and six discoveries on two bound, numbered passport leaves", () => {
    const f = fixture(), view = render(f.ui());
    const binding = view.container.querySelector(".passport-finale__binding");
    expect(binding?.querySelector(".passport-finale__memory [data-testid=memory]")).not.toBeNull();
    expect(binding?.querySelectorAll(".passport-finale__collection li")).toHaveLength(6);
    const folios = Array.from(binding!.querySelectorAll(".passport-finale__folio"));
    expect(folios.map(leaf => leaf.textContent)).toEqual(["1", "2"]);
    expect(folios.every(leaf => leaf.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(view.container.querySelector("dialog")?.getAttribute("aria-labelledby")).toBe(screen.getByRole("heading", { level: 2 }).id);
  });
  it("lands the same accessible mark-only die as the book, retaining the animation trigger", () => {
    const f = fixture(); render(f.ui());
    const stamp = screen.getByRole("img", { name: getDict("en").travelPassport.stamped });
    expect(stamp.classList.contains("passport-stamp")).toBe(true);
    expect(stamp.classList.contains("passport-finale__stamp")).toBe(true);
    expect(stamp.getAttribute("data-new")).toBe("true");
    expect(stamp.textContent).toBe("");
    expect(stamp.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });
  it("a tap anywhere settles without navigating, keeps six slots and never auto-closes", () => {
    const f = fixture(), view = render(f.ui());
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("playing");
    expect(view.container.querySelectorAll(".passport-finale__items li")).toHaveLength(6);
    // Skipping the flourish is a tap on the page, not a fourth button competing with the way forward.
    expect(screen.queryByRole("button", { name: "Show my page" })).toBeNull();
    fireEvent.click(view.container.querySelector(".passport-finale__inside")!);
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("settled");
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(view.container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
    expect(f.onStay).not.toHaveBeenCalled(); expect(f.store.openScene).not.toHaveBeenCalled();
    expect(readPassportPreferences(f.store.config.gameId)[f.scene.slug]?.stampSeen).toBe(true);
  });
  it("staying names what is left to find, and is gone once nothing is", () => {
    const f = fixture(), c = getDict("en").game.collection;
    render(f.ui());
    fireEvent.click(screen.getByRole("button", { name: c.keepMore.replace("{n}", "5") }));
    expect(f.onStay).toHaveBeenCalledTimes(1);
    cleanup();
    for (const item of f.board.discoveries) f.store.album = recordAdventureEvent(f.store.album, f.store.config.gameId, f.store.config.adventure!, { kind: "discovery-found", boardSlug: f.scene.slug, discoveryId: item.id }).progress;
    render(f.ui());
    expect(screen.queryByRole("button", { name: /Stay/ })).toBeNull();
  });
  it("a replay does not stamp again; a newly collected item still has its own arrival", () => {
    const f = fixture();
    const first = render(f.ui()); fireEvent.click(first.container.querySelector(".passport-finale__inside")!); cleanup();
    const second = render(f.ui());
    expect(second.container.querySelector("dialog")?.dataset.phase).toBe("settled");
    expect(second.container.querySelector(".passport-finale__stamp")?.getAttribute("data-new")).toBe("false");
    cleanup();
    f.store.album = recordAdventureEvent(f.store.album, f.store.config.gameId, f.store.config.adventure!, { kind: "discovery-found", boardSlug: f.scene.slug, discoveryId: f.board.discoveries[1]!.id }).progress;
    const third = render(f.ui());
    expect(third.container.querySelectorAll('.passport-finale__items [data-new="true"]')).toHaveLength(1);
    expect(third.container.querySelector(".passport-finale__stamp")?.getAttribute("data-new")).toBe("false");
  });
  it("reduced motion settles immediately; mute suppresses cues", () => {
    const f = fixture(); window.matchMedia = (() => ({ matches: true })) as never;
    const view = render(f.ui());
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("settled");
    expect(screen.queryByTestId("celebration")).toBeNull();
    act(() => { vi.advanceTimersByTime(3000); }); expect(audio.play).not.toHaveBeenCalled();
    cleanup(); localStorage.clear(); window.matchMedia = (() => ({ matches: false })) as never;
    f.store.muted = true; render(f.ui());
    act(() => { vi.advanceTimersByTime(3000); }); expect(audio.play).not.toHaveBeenCalled();
  });
  it("uses the owner's chosen photo and acknowledges only after the account confirms progress", async () => {
    const f = fixture(true), chosen = f.board.targetIds[0]!;
    const request = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? { ok: true } : { pending: { stamp: true, discoveryIds: [f.board.discoveries[0]!.id] }, childId: "family-test", photoTargetId: chosen }), { status: 200 }));
    vi.stubGlobal("fetch", request);
    const view = render(f.ui());
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
    expect(screen.getByTestId("memory").textContent).toBe(chosen);
    fireEvent.click(view.container.querySelector(".passport-finale__inside")!);
    expect(request.mock.calls.filter(call => call[1]?.method === "POST")).toHaveLength(1);
    expect(view.container.querySelector("dialog")?.hasAttribute("open")).toBe(true);
  });
  it("celebrates immediately while saving, with one prompt stamp impact and no false saved claim", async () => {
    const f = fixture(true);
    Object.assign(f.store, { albumState: "saving" });
    const request = vi.fn(async () => new Response(JSON.stringify({ pending: { stamp: true, discoveryIds: [] }, childId: "family-test" })));
    vi.stubGlobal("fetch", request);
    const view = render(f.ui());
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("playing");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(getDict("en").travelPassport.ceremony);
    expect(screen.getByRole("status").textContent).toBe(getDict("en").travelPassport.saving);
    act(() => { vi.advanceTimersByTime(250); });
    expect(audio.play).toHaveBeenCalledWith("stamp");
    expect(request).not.toHaveBeenCalled();
    f.store.muted = true; view.rerender(f.ui());
    act(() => { vi.advanceTimersByTime(650); });
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("settled");
    Object.assign(f.store, { albumState: "saved" }); view.rerender(f.ui());
    await act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
    expect(request.mock.calls.filter(call => (call as unknown as [string, RequestInit])[1]?.method === "POST")).toHaveLength(1);
    expect(audio.play.mock.calls.filter(call => call[0] === "stamp")).toHaveLength(1);
  });
  it("a slow or failed preference request cannot hold the ceremony behind a waiting screen", async () => {
    let reject!: (error: Error) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((_resolve, no) => { reject = no; })));
    const f = fixture(true), view = render(f.ui());
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("playing");
    act(() => { vi.advanceTimersByTime(900); });
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("settled");
    await act(async () => { reject(new Error("offline")); });
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("settled");
    expect(screen.getByRole("status").textContent).toBe(getDict("en").travelPassport.unavailable);
    expect(audio.play.mock.calls.filter(call => call[0] === "stamp")).toHaveLength(1);
  });
  it.each(["offline", "refused", "unsaved"])("celebrates without claiming account persistence when %s", albumState => {
    const f = fixture(true); Object.assign(f.store, { albumState });
    const view = render(f.ui());
    act(() => { vi.advanceTimersByTime(900); });
    expect(view.container.querySelector("dialog")?.dataset.phase).toBe("settled");
    expect(screen.getByRole("status").textContent).toBe(albumState === "unsaved" ? getDict("en").game.album.unsaved : getDict("en").game.album.offline);
    expect(fetch).not.toHaveBeenCalled();
  });
});
