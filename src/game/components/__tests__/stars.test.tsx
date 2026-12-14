// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyProgress, parseProgress, recordSceneCompleted } from "@/domain/game/progress";
import { GameConfigSchema, type GameConfig } from "@/domain/game/config";
import { buildDemoConfig } from "@/services/demo";
import { GameI18nProvider } from "../../i18n";
import { StarTray } from "../StarTray";
import { StarCounter } from "../StarCounter";
import { flightLift } from "../StarFlight";
import { MissionCard } from "../MissionCard";
import { Passport } from "../Passport";

/**
 * The gold-star chrome: what a child sees light up, and what a screen reader
 * is told. The animations themselves are CSS and are not tested here; what
 * is tested is the contract the CSS hangs off - which slot is lit, which is
 * new, and that a re-render never takes "new" away from a star that landed.
 */

// tsconfig keeps JSX for Next (jsx: preserve), so under vitest the components
// compile to React.createElement and need React in scope.
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const he = (ui: React.ReactElement) => render(<GameI18nProvider locale="he">{ui}</GameI18nProvider>);

describe("StarTray", () => {
  it("lights the first N slots and leaves the rest empty", () => {
    const { container } = render(<StarTray lit={2} total={3} label="2 of 3" />);
    const slots = [...container.querySelectorAll(".stars__slot")];
    expect(slots).toHaveLength(3);
    expect(slots.map((s) => s.classList.contains("is-lit"))).toEqual([true, true, false]);
    expect(container.querySelectorAll(".star--empty")).toHaveLength(1);
    expect(container.querySelector(".stars")?.getAttribute("aria-label")).toBe("2 of 3");
  });

  it("pops only the star that lands after mount, and keeps it popped through re-renders", () => {
    const { container, rerender } = render(<StarTray lit={1} total={3} />);
    const fresh = () => [...container.querySelectorAll(".stars__slot")].map((s) => s.classList.contains("is-new"));
    expect(fresh()).toEqual([false, false, false]);
    rerender(<StarTray lit={2} total={3} />);
    expect(fresh()).toEqual([false, true, false]);
    // The board re-renders every second for the hint clock: the landed star must stay "new".
    rerender(<StarTray lit={2} total={3} />);
    expect(fresh()).toEqual([false, true, false]);
    rerender(<StarTray lit={3} total={3} />);
    expect(fresh()).toEqual([false, true, true]);
  });

  it("celebrating, every lit star is new so the row pops in one after another", () => {
    const { container } = render(<StarTray lit={3} total={3} celebrate />);
    expect([...container.querySelectorAll(".stars__slot.is-new")]).toHaveLength(3);
    expect(container.querySelector(".stars--celebrate")).not.toBeNull();
  });

  it("is decoration to a screen reader unless it is given something to say", () => {
    const { container } = render(<StarTray lit={0} total={3} />);
    expect(container.querySelector(".stars")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("StarCounter", () => {
  it("shows the count and says it in words", () => {
    const { container, getByRole } = render(<StarCounter earned={12} total={27} label="12 of 27 gold stars" />);
    expect(getByRole("img", { name: "12 of 27 gold stars" })).toBeTruthy();
    expect(container.querySelector(".starcount__n")?.textContent).toBe("12");
    expect(container.querySelector(".starcount__of")?.textContent).toBe("/27");
  });

  it("starts from the old number and rolls up to the new one", () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("React", React);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const { container } = render(<StarCounter earned={3} total={27} from={0} label="3 of 27" />);
    const n = () => container.querySelector(".starcount__n")?.textContent;
    expect(n()).toBe("0");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    const began = performance.now();
    // Halfway through the roll the number is between; at the end it has arrived and bumps.
    act(() => frames.shift()?.(began + 350));
    const mid = Number(n());
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThanOrEqual(3);
    act(() => frames.shift()?.(began + 800));
    expect(n()).toBe("3");
    expect(container.querySelector(".starcount__n")?.classList.contains("is-bumped")).toBe(true);
  });

  it("does not roll when the count is what it already shows", () => {
    const raf = vi.fn();
    vi.stubGlobal("requestAnimationFrame", raf);
    render(<StarCounter earned={9} total={27} label="9 of 27" />);
    expect(raf).not.toHaveBeenCalled();
  });
});

describe("flightLift", () => {
  it("is a visible hop for a short flight and never a rocket for a long one", () => {
    expect(flightLift({ from: { x: 0, y: 0 }, to: { x: 30, y: 30 } })).toBe(48);
    expect(flightLift({ from: { x: 0, y: 0 }, to: { x: 300, y: 0 } })).toBe(100);
    expect(flightLift({ from: { x: 0, y: 0 }, to: { x: 2000, y: 0 } })).toBe(160);
  });
});

const target = (id: string) =>
  ({
    id,
    targetType: "hide",
    difficulty: 1 as const,
    mission: `find ${id}`,
    item: "a hat",
    success: ["found"],
    animation: "bounce" as const,
    slots: [
      { x: 0.5, y: 0.5, scale: 0.1, rotation: 0, flip: false, zIndex: 1, layer: "aboveForeground" as const, hintZone: { x: 0.5, y: 0.5, r: 0.1 }, hintText: "" },
      { x: 0.5, y: 0.5, scale: 0.1, rotation: 0, flip: false, zIndex: 1, layer: "aboveForeground" as const, hintZone: { x: 0.5, y: 0.5, r: 0.1 }, hintText: "" },
    ] as never,
    sprite: { kind: "composed" as const, faceUrl: "/f.png", bodyTemplate: "t" },
  }) as never;

describe("MissionCard", () => {
  it("reserves the 320px HUD's face and hint space without hiding any of its five stars", () => {
    const css = readFileSync(resolve(process.cwd(), "src/game/game.css"), "utf8");
    const tokens = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf8");
    const rule = (selector: string, source = css) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const body = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]+)\\}`))?.[1];
      expect(body, selector).toBeDefined();
      return body!;
    };
    // Pin the CSS contract, not a simulated browser layout: JSDOM does not
    // implement media-query layout. All screens use the compact mission tray.
    expect(rule(".mission__stars.stars--sm")).toContain("--star-size: var(--space-2)");
    expect(rule(".mission__stars .star--empty .star__body")).toContain("stroke: var(--ink-3); stroke-dasharray: none");
    expect(rule(".stars--sm")).toContain("--star-size: var(--space-3)");
    expect(rule(".mission__hintbtn")).toContain("min-width: var(--touch-kid)");
    expect(rule(".mission__hintbtn")).toContain("min-height: var(--touch-kid)");
    expect(rule(".mission__expand")).toContain("min-width: var(--touch-kid)");
    expect(rule(".mission__expand")).toContain("min-height: var(--touch-kid)");
    expect(rule(".mission__text")).toContain("white-space: normal");
    expect(rule(".mission__face")).toContain("object-fit: contain");
    expect(css).toContain(".mission__thumb--face { width: var(--space-5); height: var(--space-5); }");
    const px = (name: string) => Number(tokens.match(new RegExp(`--${name}:\\s*(\\d+)px`))?.[1]);
    const face = px("space-5");
    const row = 320 - px("space-8") - 2 * px("space-1");
    const available = row - face - px("touch-kid") - 2 * px("space-1");
    const tray = 5 * px("space-2") + 4 * px("space-0-5");
    expect(face).toBe(40); expect(available).toBe(120); expect(tray).toBe(96);
    expect(tray).toBeLessThanOrEqual(available);
    const view = he(<MissionCard index={3} total={5} target={target("c")} found={["a", "b"]}
      order={["a", "b", "c", "d", "e"]} hintLevel={0} hintPulse={false} hintText={null}
      onHint={() => undefined} childName="עומר" />);
    const slots = [...view.container.querySelectorAll(".mission__stars .stars__slot")];
    expect(slots).toHaveLength(5);
    expect(slots.map(slot => slot.classList.contains("is-lit"))).toEqual([true, true, false, false, false]);
    const top = view.container.querySelector(".mission__top")!;
    expect(top.querySelector(".mission__text")?.parentElement).toBe(top.querySelector(".mission__stars")?.parentElement);
    expect(top.querySelector(".mission__hintbtn")?.parentElement).toBe(top);
    expect(top.querySelector(".mission__thumb--face")?.parentElement).toBe(top);
    expect(view.container.querySelector(".mission__body")).toBeNull();
  });

  it.each(["Enter", " "])("keeps hint/continue and the folded identity disclosure independent and native (%s)", key => {
    const onHint = vi.fn(), onAdvance = vi.fn(), onExpand = vi.fn();
    const view = he(<MissionCard index={4} total={5} target={target("d")} found={["a", "b", "c"]}
      order={["a", "b", "c", "d", "e"]} hintLevel={1} hintPulse={false} hintText="Behind the tree" onHint={onHint}
      onAdvance={onAdvance} childName="יובל" quiet onExpand={onExpand} />);
    expect(view.getByRole("heading").textContent).toContain("יובל");
    for (const selector of [".mission__hintbtn", ".mission__continue"]) {
      const button = view.container.querySelector(selector)!;
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      act(() => button.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      expect(onExpand).not.toHaveBeenCalled();
      // Browser activation is a native click after the uncancelled key event.
      fireEvent.click(button);
      expect(onExpand).not.toHaveBeenCalled();
    }
    expect(onHint).toHaveBeenCalledTimes(1); expect(onAdvance).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector("button button")).toBeNull();
    const expand = view.container.querySelector<HTMLButtonElement>(".mission__expand")!;
    expect(expand.tagName).toBe("BUTTON");
    expect(expand.getAttribute("aria-controls")).toBe(view.container.querySelector(".mission__body")?.id);
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => expand.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(onExpand).not.toHaveBeenCalled();
    // Native buttons turn an uncancelled Enter/Space into a click.
    fireEvent.click(expand);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it("after staying, the way forward is still the gold one and playing again is the quieter choice", () => {
    const onAdvance = vi.fn(), onReplay = vi.fn();
    const view = he(<MissionCard index={5} total={5} target={null} found={["a", "b", "c", "d", "e"]}
      order={["a", "b", "c", "d", "e"]} hintLevel={0} hintPulse={false} hintText={null} onHint={vi.fn()}
      onAdvance={onAdvance} onReplay={onReplay} advanceLabel="למקום הבא" childName="נועה" findAny />);
    const buttons = Array.from(view.container.querySelectorAll<HTMLButtonElement>(".mission > button"));
    // Forward first and gold; replay second and white. Neither is the 40px small button any more.
    expect(buttons.map(b => b.className)).toEqual(["mission__continue", "mission__continue mission__continue--secondary"]);
    expect(buttons[0]!.textContent).toContain("למקום הבא");
    expect(view.container.querySelector(".fm-btn--sm")).toBeNull();
    fireEvent.click(buttons[0]!); fireEvent.click(buttons[1]!);
    expect(onAdvance).toHaveBeenCalledTimes(1); expect(onReplay).toHaveBeenCalledTimes(1);
  });

  it("does not offer an inert expand control before any hint details exist", () => {
    const onExpand = vi.fn(), onHint = vi.fn();
    const view = he(<MissionCard index={1} total={5} target={target("a")} found={[]}
      order={["a", "b", "c", "d", "e"]} hintLevel={0} hintPulse={false} hintText={null}
      onHint={onHint} childName="עומר" quiet onExpand={onExpand} findAny />);
    const card = view.container.querySelector(".mission")!;
    expect(card.getAttribute("role")).toBeNull(); expect(card.getAttribute("tabindex")).toBeNull();
    expect(card.getAttribute("aria-expanded")).toBeNull();
    expect(view.getAllByRole("button")).toHaveLength(1);
    expect(view.container.querySelector(".mission__body")).toBeNull();
    expect(view.getByRole("heading").textContent).toContain("עומר");
    fireEvent.keyDown(card, { key: "Enter" }); expect(onExpand).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button")); expect(onHint).toHaveBeenCalledOnce();
  });

  it("carries the tray: the stars that landed, out of the board's three", () => {
    const { container } = he(<MissionCard index={2} total={3} target={target("b")} found={["a", "b"]} order={["a", "b", "c"]} stars={1} hintLevel={0} hintPulse={false} hintText={null} onHint={() => undefined} childName="יובל" />);
    const slots = [...container.querySelectorAll(".mission__stars .stars__slot")];
    expect(slots.map((s) => s.classList.contains("is-lit"))).toEqual([true, false, false]);
    // The words count what has been found; the star in the air is still a find.
    expect(container.querySelector(".mission__stars")?.getAttribute("aria-label")).toBe("2 מתוך 3 כוכבי זהב");
  });

  it("with no flight in front of it, every found child is a landed star", () => {
    const { container } = he(<MissionCard index={3} total={3} target={target("c")} found={["a", "b"]} order={["a", "b", "c"]} hintLevel={0} hintPulse={false} hintText={null} onHint={() => undefined} childName="יובל" />);
    expect([...container.querySelectorAll(".mission__stars .stars__slot.is-lit")]).toHaveLength(2);
  });

  it("fades away to the child's face in the corner, which brings the card back and hands a keyboard its first button", () => {
    const onReveal = vi.fn();
    const props = { index: 1, total: 3, target: target("a"), found: [], order: ["a", "b", "c"], hintLevel: 0 as const, hintPulse: false, hintText: null, onHint: vi.fn(), childName: "יובל", avatarUrl: "/face.png", onReveal };
    const view = he(<MissionCard {...props} away />);
    const card = view.container.querySelector(".mission")!;
    expect(card.classList.contains("mission--away")).toBe(true);
    expect(card.hasAttribute("inert")).toBe(true);
    expect(card.getAttribute("aria-hidden")).toBe("true");
    // The one way back, named in words and not a red X; the gold ring only when the card holds a way forward.
    const handle = view.getByRole("button", { name: "להראות את מי מחפשים" });
    expect(handle.classList.contains("mission-handle--go")).toBe(false);
    expect(handle.querySelector(".mission__face")).not.toBeNull();
    fireEvent.click(handle);
    expect(onReveal).toHaveBeenCalledWith(true);
    view.rerender(<GameI18nProvider locale="he"><MissionCard {...props} /></GameI18nProvider>);
    expect(card.classList.contains("mission--away")).toBe(false);
    expect(card.hasAttribute("inert")).toBe(false);
    expect(view.queryByRole("button", { name: "להראות את מי מחפשים" })).toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector(".mission__hintbtn"));
    // A finger's tap does not move focus.
    view.rerender(<GameI18nProvider locale="he"><MissionCard {...props} away onAdvance={vi.fn()} /></GameI18nProvider>);
    const go = view.getByRole("button", { name: "להראות את מי מחפשים" });
    expect(go.classList.contains("mission-handle--go")).toBe(true);
    fireEvent.click(go, { detail: 1 });
    expect(onReveal).toHaveBeenLastCalledWith(false);
    // While a camera gesture clears the board, the handle goes too.
    view.rerender(<GameI18nProvider locale="he"><MissionCard {...props} away obscured /></GameI18nProvider>);
    expect(view.container.querySelector(".mission-handle")!.classList.contains("mission-handle--obscured")).toBe(true);
    expect(view.container.querySelector(".mission-handle")!.hasAttribute("inert")).toBe(true);
  });

  it("is see-through glass whose handle keeps the child's touch floor and whose fade stops for less motion", () => {
    const css = readFileSync(resolve(process.cwd(), "src/game/game.css"), "utf8");
    const tray = readFileSync(resolve(process.cwd(), "src/game/components/collection.css"), "utf8");
    const rule = (selector: string, source = css) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const body = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]+)\\}`))?.[1];
      expect(body, selector).toBeDefined();
      return body!;
    };
    expect(rule(".mission")).toContain("background: var(--hud-glass)");
    expect(rule(".mission--away")).toContain("opacity: 0");
    expect(rule(".mission-handle")).toContain("width: var(--touch-kid)");
    expect(rule(".mission-handle")).toContain("height: var(--touch-kid)");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.mission, \.mission-handle, \.mission-handle--hint \{ transition: none; animation: none; \} \}/);
    // Touch screens drop the blur, never the glass.
    expect(css).toMatch(/\.game \.collect__fab \{ background: var\(--hud-glass-bare\); \}/);
    expect(rule(".collect__sheet", tray)).toContain("background: var(--hud-glass-bare, var(--white))");
  });
});

function gameConfig(): GameConfig {
  const scene = (slug: string) =>
    ({
      slug,
      version: 1,
      name: slug,
      tagline: "",
      artStatus: "final",
      art: { width: 100, height: 100, base: `/${slug}/base.webp`, thumbnail: `/${slug}/thumb.webp`, palette: { sky: "#fff", ground: "#fff", accent: "#fff" } },
      targets: [target("a"), target("b"), target("c")],
      ambient: [],
      celebration: { kind: "confetti", completeText: "done" },
      collectible: { id: `c-${slug}`, name: `${slug} stamp`, icon: "★" },
      sounds: {},
    }) as never;
  return {
    version: 1,
    gameId: "g",
    locale: "he",
    child: { name: "יובל", avatarUrl: "/avatar.png" },
    scenes: [scene("newyork"), scene("amazon"), scene("paris")],
  } as never;
}

describe("Passport", () => {
  it.each([3, 5])("uses all nine five-hide boards: %i per board, no early completion or twenty-seven-star ceiling", found => {
    const base = buildDemoConfig("he"), original = base.scenes[0]!;
    const config = GameConfigSchema.parse({ ...base, world: undefined, worlds: undefined, adventure: undefined,
      scenes: Array.from({ length: 9 }, (_, boardIndex) => ({ ...original, slug: `five-board-${boardIndex}`, version: 9,
        playMode: "find-any", appearancesPerBoard: 5, findsRequiredToAdvance: 3,
        targets: Array.from({ length: 5 }, (_, hideIndex) => ({ ...original.targets[hideIndex % 3]!, id: `hide-${hideIndex}` })) })) });
    const progress = parseProgress(JSON.stringify({ v: 1, gameId: config.gameId, revealed: true,
      scenes: Object.fromEntries(config.scenes.map(scene => [scene.slug, { sceneVersion: 9,
        foundTargetIds: scene.targets.slice(0, found).map(target => target.id) }])) }), config.gameId);
    const view = he(<Passport config={config} progress={progress} onMap={() => undefined} onOpen={() => undefined} />);
    expect(view.getByRole("img", { name: `${9 * found} מתוך 45 כוכבי זהב נאספו` })).toBeTruthy();
    expect([...view.container.querySelectorAll(".loot")].map(card => card.querySelectorAll(".stars__slot.is-lit").length)).toEqual(Array(9).fill(found));
    expect(view.container.querySelectorAll(".loot__completed")).toHaveLength(found === 5 ? 9 : 0);
    expect(view.queryByText("כל כוכבי הזהב שלכם!") !== null).toBe(found === 5);
  });

  it("counts every gold star in the game and shows each board's three", () => {
    const config = gameConfig();
    const progress = recordSceneCompleted(emptyProgress("g"), "amazon", { variants: {}, order: ["a", "b", "c"], noHints: false, bonusFound: false }, 3);
    const { container, getByRole } = he(<Passport config={config} progress={progress} onMap={() => undefined} onOpen={() => undefined} />);
    expect(getByRole("img", { name: "3 מתוך 9 כוכבי זהב נאספו" })).toBeTruthy();
    expect(container.querySelector(".starmeter__fill")?.getAttribute("style")).toContain("width: 33%");
    const lit = [...container.querySelectorAll(".loot")].map((card) => card.querySelectorAll(".stars__slot.is-lit").length);
    expect(lit).toEqual([0, 3, 0]);
    // A completed board IS its three stars: the button keeps its plain name and the stars stay decoration.
    expect(getByRole("button", { name: "amazon — הושלם" }).querySelector(".loot__stars")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("says so when every star has been collected", () => {
    const config = gameConfig();
    const done = { variants: {}, order: ["a", "b", "c"], noHints: false, bonusFound: false };
    const progress = ["newyork", "amazon", "paris"].reduce((p, slug) => recordSceneCompleted(p, slug, done, 3), emptyProgress("g"));
    const { container, getByText } = he(<Passport config={config} progress={progress} onMap={() => undefined} onOpen={() => undefined} />);
    expect(getByText("כל כוכבי הזהב שלכם!")).toBeTruthy();
    expect(container.querySelector(".starmeter__fill.is-full")).not.toBeNull();
  });
});
