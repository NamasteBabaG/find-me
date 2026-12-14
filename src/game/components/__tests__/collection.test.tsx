// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guidedFixture } from "../../../domain/adventure/__tests__/guided-fixture";
import { GameI18nProvider } from "../../i18n";
import { Collection, PEEK_MS, REMINDER_MS, STICKER_FLIGHT_MS } from "../Collection";
import { TRAY_FIND_PEEK_MS, TRAY_OPEN_MS } from "../../hud-timing";

/**
 * The sticker collection on the board: ONE shape on every screen — a button in
 * the corner and a tray above it. Every sticker is in colour whether or not it
 * has been found; the tick is what says "found". Choosing one is guidance only:
 * nothing here collects, and the child mission is untouched.
 */
const { config } = guidedFixture();
const board = config.adventure!.boards[0]!;
const scene = config.scenes[0]!;
const base = { board, scene, selectedId: null, hintLevel: 0 as const, disabled: false, muted: false };

/** The only media query the tray reads now is the motion one. */
function motion(still: boolean) {
  window.matchMedia = ((query: string) => ({ matches: query.includes("reduce") ? still : false, media: query, addEventListener() {}, removeEventListener() {} })) as never;
}
const provide = (ui: React.ReactElement, locale: "en" | "he" = "en") => <GameI18nProvider locale={locale}>{ui}</GameI18nProvider>;

beforeEach(() => {
  vi.stubGlobal("React", React); motion(false);
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the discovery tray", () => {
  it("clears the painting during a gesture without taking focus or clearing the selected hint", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn(), onHint = vi.fn();
    const props = { ...base, selectedId: "item-4", hintLevel: 2 as const, collectedIds: [], onSelect, onHint };
    const ui = (obscured = false) => provide(<><button type="button">Board control</button><Collection {...props} obscured={obscured} /></>);
    const view = render(ui());
    fireEvent.click(screen.getByRole("button", { name: "Discoveries: 0 of 6 collected" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    const boardControl = screen.getByRole("button", { name: "Board control" });
    boardControl.focus();
    view.rerender(ui(true));
    const collection = view.container.querySelector(".collect")!;
    expect(collection.getAttribute("aria-hidden")).toBe("true");
    expect(collection.hasAttribute("inert")).toBe(true);
    expect(collection.classList.contains("collect--obscured")).toBe(true);
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    expect(document.activeElement).toBe(boardControl);
    act(() => vi.advanceTimersByTime(6000));
    view.rerender(ui());
    expect(collection.hasAttribute("inert")).toBe(false);
    expect(collection.hasAttribute("aria-hidden")).toBe(false);
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    expect(screen.getByText("Item 4")).toBeTruthy();
    expect(screen.getByText("Look inside the marked area")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show me" }));
    expect(onHint).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("waits to peek or remind until the camera is still, including an interrupted peek", () => {
    vi.useFakeTimers();
    const props = { ...base, collectedIds: [], onSelect: vi.fn(), onHint: vi.fn() };
    const view = render(provide(<Collection {...props} obscured />));
    act(() => vi.advanceTimersByTime(6000));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    view.rerender(provide(<Collection {...props} />));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    view.rerender(provide(<Collection {...props} obscured />));
    act(() => vi.advanceTimersByTime(6000));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    view.rerender(provide(<Collection {...props} />));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    act(() => vi.advanceTimersByTime(PEEK_MS + 400));
    view.rerender(provide(<Collection {...props} searchComplete obscured />));
    act(() => vi.advanceTimersByTime(6000));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    view.rerender(provide(<Collection {...props} searchComplete />));
    act(() => vi.advanceTimersByTime(1199));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it.each(["en", "he"] as const)("opens the existing board crop for a closer look and returns to the same guidance in %s", locale => {
    motion(true);
    const onSelect = vi.fn(), onHint = vi.fn(), item = board.discoveries[4]!;
    const view = render(provide(<Collection {...base} collectedIds={[]} selectedId={item.id} hintLevel={1} onSelect={onSelect} onHint={onHint} />, locale));
    const inspect = screen.getByRole("button", { name: locale === "en" ? `Take a closer look at ${item.name}` : `מגדילים את ${item.name}` });
    expect(inspect.getAttribute("aria-haspopup")).toBe("dialog");
    inspect.focus(); fireEvent.click(inspect);
    const dialog = screen.getByRole("dialog", { name: item.name });
    const crop = view.container.querySelector<HTMLElement>(".collect__preview-picture")!;
    expect(crop.getAttribute("role")).toBe("img");
    expect(crop.getAttribute("aria-label")).toBe(item.name);
    expect(crop.style.backgroundImage).toContain(scene.art.base);
    expect(crop.style.aspectRatio).toBe(`${item.cardCrop.w * scene.art.width} / ${item.cardCrop.h * scene.art.height}`);
    expect(dialog.textContent).toContain(item.hint);
    fireEvent.click(screen.getByRole("button", { name: locale === "en" ? "Back to the discovery" : "חוזרים לתגלית" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(inspect);
    fireEvent.click(inspect);
    fireEvent(screen.getByRole("dialog", { name: item.name }), new Event("cancel", { bubbles: true, cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(inspect);
    expect(onSelect).not.toHaveBeenCalled(); expect(onHint).not.toHaveBeenCalled();
  });

  it("closes the closer look when the painting is obscured and retains its selected discovery", () => {
    motion(true);
    const onSelect = vi.fn(), onHint = vi.fn();
    const props = { ...base, collectedIds: [], selectedId: "item-4", hintLevel: 2 as const, onSelect, onHint };
    const view = render(provide(<Collection {...props} />));
    fireEvent.click(screen.getByRole("button", { name: "Take a closer look at Item 4" }));
    expect(screen.getByRole("dialog", { name: "Item 4" })).toBeTruthy();
    view.rerender(provide(<Collection {...props} obscured />));
    expect(view.container.querySelector(".collect__preview")).toBeNull();
    view.rerender(provide(<Collection {...props} />));
    expect(screen.getByText("Item 4")).toBeTruthy();
    expect(screen.getByText("Look inside the marked area")).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled(); expect(onHint).not.toHaveBeenCalled();
  });

  it("is one button and one tray — no second, wider arrangement and nothing to fold", () => {
    const view = render(provide(<Collection {...base} collectedIds={["item-1"]} onSelect={vi.fn()} onHint={vi.fn()} />));
    expect(view.container.querySelector(".collect__strip")).toBeNull();
    expect(view.container.querySelector(".collect__fold")).toBeNull();
    expect(view.container.querySelector(".collect__slots")).toBeNull();
    expect(view.container.querySelectorAll(".collect__fab")).toHaveLength(1);
  });

  it("says how many are left with a still badge once the hiding spots are done, for every motion setting", () => {
    vi.useFakeTimers();
    for (const still of [false, true]) {
      motion(still);
      // Mid-search: no badge yet, the child is still looking for themself.
      const view = render(provide(<Collection {...base} collectedIds={["item-1"]} disabled onSelect={vi.fn()} onHint={vi.fn()} />));
      expect(view.container.querySelector(".collect__left")).toBeNull();
      // Hiding spots done, five of six left: the badge says so, whether or not the reminder may move.
      view.rerender(provide(<Collection {...base} collectedIds={["item-1"]} searchComplete disabled onSelect={vi.fn()} onHint={vi.fn()} />));
      expect(view.container.querySelector(".collect__left")?.textContent).toContain(`${board.discoveries.length - 1} left`);
      expect(view.container.querySelector(".collect__left")?.getAttribute("aria-hidden")).toBe("true");
      // Everything collected: nothing left to point at.
      view.rerender(provide(<Collection {...base} collectedIds={board.discoveries.map((d) => d.id)} searchComplete disabled onSelect={vi.fn()} onHint={vi.fn()} />));
      expect(view.container.querySelector(".collect__left")).toBeNull();
      cleanup();
    }
    const he = render(provide(<Collection {...base} collectedIds={[]} searchComplete disabled onSelect={vi.fn()} onHint={vi.fn()} />, "he"));
    expect(he.container.querySelector(".collect__left")?.textContent).toContain(`עוד ${board.discoveries.length}`);
  });

  it("holds itself open for two seconds without taking focus or announcing a dialog, then folds back into the button", () => {
    vi.useFakeTimers();
    const view = render(provide(<Collection {...base} collectedIds={[]} onSelect={vi.fn()} onHint={vi.fn()} />));
    // Showing, but decoration: inert, hidden from the tree, and it took no focus.
    const peek = view.container.querySelector(".collect__sheet")!;
    expect(peek.classList.contains("collect__sheet--peek")).toBe(true);
    expect(peek.getAttribute("aria-hidden")).toBe("true");
    expect(peek.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.body);
    act(() => { vi.advanceTimersByTime(PEEK_MS); });
    expect(view.container.querySelector(".collect__sheet--closing")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(400); });
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
  });

  it("peeks once only, never behind a busy board, and never when less motion was asked for", () => {
    vi.useFakeTimers();
    // Busy at first: no peek while the curtain is shut.
    const view = render(provide(<Collection {...base} collectedIds={[]} disabled onSelect={vi.fn()} onHint={vi.fn()} />));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    view.rerender(provide(<Collection {...base} collectedIds={[]} onSelect={vi.fn()} onHint={vi.fn()} />));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    // It folds away and does not come back on the next busy/idle swing.
    act(() => { vi.advanceTimersByTime(PEEK_MS + 400); });
    view.rerender(provide(<Collection {...base} collectedIds={[]} disabled onSelect={vi.fn()} onHint={vi.fn()} />));
    view.rerender(provide(<Collection {...base} collectedIds={[]} onSelect={vi.fn()} onHint={vi.fn()} />));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    cleanup();

    motion(true);
    const still = render(provide(<Collection {...base} collectedIds={[]} onSelect={vi.fn()} onHint={vi.fn()} />));
    expect(still.container.querySelector(".collect__sheet")).toBeNull();
  });

  it("hands the tray over to a tap made during the peek instead of closing it", () => {
    vi.useFakeTimers();
    const view = render(provide(<Collection {...base} collectedIds={[]} onSelect={vi.fn()} onHint={vi.fn()} />));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discoveries: 0 of 6 collected" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    // The peek's own timer must not close what the child just opened.
    act(() => { vi.advanceTimersByTime(PEEK_MS + 400); });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("shows every sticker in colour and marks only the found ones with a tick", () => {
    vi.useFakeTimers();
    const view = render(provide(<Collection {...base} collectedIds={["item-0", "item-5"]} onSelect={vi.fn()} onHint={vi.fn()} />));
    act(() => { vi.advanceTimersByTime(PEEK_MS + 400); });
    fireEvent.click(screen.getByRole("button", { name: "Discoveries: 2 of 6 collected" }));
    const stickers = view.container.querySelectorAll<HTMLElement>(".collect__grid .sticker");
    expect(stickers).toHaveLength(6);
    // Nothing is ghosted out: every one of the six carries its own picture.
    expect(view.container.querySelectorAll(".collect__grid .sticker__picture")).toHaveLength(6);
    expect(view.container.querySelector(".collect__grid .sticker__blank")).toBeNull();
    expect(stickers[0]!.classList.contains("sticker--got")).toBe(true);
    expect(stickers[0]!.querySelector(".sticker__check")).not.toBeNull();
    expect(stickers[1]!.classList.contains("sticker--got")).toBe(false);
    expect(stickers[1]!.querySelector(".sticker__check")).toBeNull();
    expect(view.container.querySelectorAll(".collect__grid .sticker__check")).toHaveLength(2);
    // Nothing celebrates on mount: the two already there are simply there.
    expect(view.container.querySelector(".sticker--fresh")).toBeNull();
  });

  it("names the six, keeps their rarity words and starts looking for the one picked, closing the tray", () => {
    vi.useFakeTimers();
    const onSelect = vi.fn(), onHint = vi.fn();
    const view = render(provide(<Collection {...base} collectedIds={["item-1"]} onSelect={onSelect} onHint={onHint} />));
    act(() => { vi.advanceTimersByTime(PEEK_MS + 400); });
    fireEvent.click(screen.getByRole("button", { name: "Discoveries: 1 of 6 collected" }));
    expect(screen.getByRole("dialog", { name: "Discoveries in Synthetic market" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Item 1 — collected" }).hasAttribute("disabled")).toBe(false);
    expect(view.container.querySelectorAll(".collect__grid .sticker")).toHaveLength(6);
    expect(screen.getAllByText("Common")).toHaveLength(3);
    expect(screen.getAllByText("Special")).toHaveLength(2);
    expect(screen.getAllByText("Extraordinary")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Item 4 — still hiding" }));
    expect(onSelect).toHaveBeenCalledWith("item-4");
    act(() => { vi.advanceTimersByTime(400); });
    expect(screen.queryByRole("dialog")).toBeNull();

    vi.useRealTimers();
    // Looking for it: the card names it and hands out hints, then leaves once it is collected.
    view.rerender(provide(<Collection {...base} collectedIds={["item-1"]} selectedId="item-4" onSelect={onSelect} onHint={onHint} />));
    expect(screen.getByText("Looking for")).toBeTruthy();
    expect(screen.getByText("Item 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "A hint, please?" }));
    expect(onHint).toHaveBeenCalledOnce();
    view.rerender(provide(<Collection {...base} collectedIds={["item-1"]} selectedId="item-4" hintLevel={1} onSelect={onSelect} onHint={onHint} />));
    fireEvent.click(screen.getByRole("button", { name: "Where should I look?" }));
    expect(onHint).toHaveBeenCalledTimes(2);
    view.rerender(provide(<Collection {...base} collectedIds={["item-1"]} selectedId="item-4" hintLevel={2} onSelect={onSelect} onHint={onHint} />));
    expect(screen.getByText("Look inside the marked area")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show me" }));
    expect(onHint).toHaveBeenCalledTimes(3);
    view.rerender(provide(<Collection {...base} collectedIds={["item-1"]} selectedId="item-4" hintLevel={3} onSelect={onSelect} onHint={onHint} />));
    expect(screen.getByRole("button", { name: "Show me" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to the search" }));
    expect(onSelect).toHaveBeenLastCalledWith(null);
    view.rerender(provide(<Collection {...base} collectedIds={["item-1", "item-4"]} selectedId="item-4" onSelect={onSelect} onHint={onHint} />));
    expect(screen.queryByText("Looking for")).toBeNull();
    expect(screen.getByText("In my passport")).toBeTruthy();
    expect(view.container.querySelector(".collect__seek-thumb")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "A hint, please?" })).toBeNull();
  });

  it("reminds once after all hides, waits for the celebration, and lets a tap take over", () => {
    vi.useFakeTimers();
    const props = { ...base, collectedIds: ["item-0"], onSelect: vi.fn(), onHint: vi.fn() };
    const view = render(provide(<Collection {...props} />));
    act(() => vi.advanceTimersByTime(PEEK_MS + 400));
    view.rerender(provide(<Collection {...props} searchComplete disabled />));
    act(() => vi.advanceTimersByTime(6000));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    view.rerender(provide(<Collection {...props} searchComplete />));
    act(() => vi.advanceTimersByTime(1200));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discoveries: 1 of 6 collected" }));
    act(() => vi.advanceTimersByTime(REMINDER_MS + 400));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    act(() => vi.advanceTimersByTime(400));
    view.rerender(provide(<Collection {...props} searchComplete disabled />));
    view.rerender(provide(<Collection {...props} searchComplete />));
    act(() => vi.advanceTimersByTime(6000));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
  });

  it("folds the reminder away smoothly and never reminds for a full collection", () => {
    vi.useFakeTimers();
    const props = { ...base, onSelect: vi.fn(), onHint: vi.fn() };
    const view = render(provide(<Collection {...props} collectedIds={[]} />));
    act(() => vi.advanceTimersByTime(PEEK_MS + 400));
    view.rerender(provide(<Collection {...props} collectedIds={[]} searchComplete />));
    act(() => vi.advanceTimersByTime(1200));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    act(() => vi.advanceTimersByTime(REMINDER_MS));
    expect(view.container.querySelector(".collect__sheet--closing")).not.toBeNull();
    act(() => vi.advanceTimersByTime(400));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    cleanup();
    const full = render(provide(<Collection {...props} collectedIds={board.discoveries.map(d => d.id)} searchComplete />));
    act(() => vi.advanceTimersByTime(6000));
    expect(full.container.querySelector(".collect__sheet")).toBeNull();
  });

  it("moves focused low-edge discovery guidance away from the bottom item", () => {
    const edgeBoard = { ...board, discoveries: board.discoveries.map((d, i) => i === 0 ? { ...d, hitRect: { ...d.hitRect, y: 0.87, h: 0.08 } } : d) };
    const props = { ...base, board: edgeBoard, collectedIds: [], selectedId: edgeBoard.discoveries[0]!.id, onSelect: vi.fn(), onHint: vi.fn() };
    const view = render(provide(<Collection {...props} hintLevel={1} />));
    expect(view.container.querySelector(".collect--seek-above")).toBeNull();
    view.rerender(provide(<Collection {...props} hintLevel={3} />));
    expect(view.container.querySelector(".collect--seek-above")).not.toBeNull();
    const highBoard = { ...edgeBoard, discoveries: edgeBoard.discoveries.map(d => ({ ...d, hitRect: { ...d.hitRect, y: 0.05 } })) };
    view.rerender(provide(<Collection {...props} board={highBoard} hintLevel={3} />));
    expect(view.container.querySelector(".collect--seek-above")).toBeNull();
  });

  it("closes on Escape with focus back on the button, and folds away while the board is busy", () => {
    vi.useFakeTimers();
    const view = render(provide(<Collection {...base} collectedIds={[]} onSelect={vi.fn()} onHint={vi.fn()} />, "he"));
    act(() => { vi.advanceTimersByTime(PEEK_MS + 400); });
    const fab = screen.getByRole("button", { name: "תגליות: נאספו 0 מתוך 6" });
    fireEvent.click(fab);
    expect(screen.getByRole("dialog", { name: "התגליות של Synthetic market" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(fab);
    act(() => { vi.advanceTimersByTime(400); });
    fireEvent.click(fab);
    expect(screen.getByRole("dialog")).toBeTruthy();
    view.rerender(provide(<Collection {...base} collectedIds={[]} disabled onSelect={vi.fn()} onHint={vi.fn()} />, "he"));
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => { vi.advanceTimersByTime(400); });
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    expect(fab.hasAttribute("disabled")).toBe(true);
  });

  it("flies a collected sticker into its slot and ticks it only when it lands", () => {
    vi.useFakeTimers();
    const view = render(provide(<Collection {...base} collectedIds={[]} onSelect={vi.fn()} onHint={vi.fn()} />));
    fireEvent.click(screen.getByRole("button", { name: "Discoveries: 0 of 6 collected" }));
    const slot = () => view.container.querySelector('[data-discovery="item-2"]')!;
    vi.spyOn(slot(), "getBoundingClientRect").mockReturnValue({ x: 100, y: 500, left: 100, top: 500, right: 148, bottom: 548, width: 48, height: 48, toJSON() {} });
    view.rerender(provide(<Collection {...base} collectedIds={["item-2"]} arrival={{ id: "item-2", from: { x: 400, y: 200 }, key: 1 }} onSelect={vi.fn()} onHint={vi.fn()} />));
    expect(view.container.querySelector(".collect__fly")).not.toBeNull();
    expect(slot().classList.contains("sticker--arriving")).toBe(true);
    expect(slot().classList.contains("sticker--got")).toBe(false);
    expect(slot().querySelector(".sticker__check")).toBeNull();
    act(() => { vi.advanceTimersByTime(STICKER_FLIGHT_MS); });
    expect(view.container.querySelector(".collect__fly")).toBeNull();
    expect(slot().classList.contains("sticker--got")).toBe(true);
    expect(slot().classList.contains("sticker--fresh")).toBe(true);
    expect(slot().querySelector(".sticker__check")).not.toBeNull();
    expect(view.container.querySelector(".collect__tally")?.textContent).toBe("1/6");
    // A tray the child opened stays theirs: the find does not fold it away.
    act(() => { vi.advanceTimersByTime(TRAY_FIND_PEEK_MS + 400); });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("opens a shut tray to show a new discovery, flies it into its slot, and folds away two seconds after it lands", () => {
    vi.useFakeTimers();
    const props = { ...base, onSelect: vi.fn(), onHint: vi.fn() };
    const view = render(provide(<><button type="button">Board control</button><Collection {...props} collectedIds={[]} /></>));
    act(() => { vi.advanceTimersByTime(PEEK_MS + 400); });
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    const boardControl = screen.getByRole("button", { name: "Board control" });
    boardControl.focus();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 100, y: 500, left: 100, top: 500, right: 148, bottom: 548, width: 48, height: 48, toJSON() {} });
    view.rerender(provide(<><button type="button">Board control</button><Collection {...props} collectedIds={["item-2"]} arrival={{ id: "item-2", from: { x: 400, y: 200 }, key: 1 }} /></>));
    // Open at once, as decoration: inert, hidden from the tree, no focus taken from the board.
    const sheet = view.container.querySelector(".collect__sheet")!;
    expect(sheet.classList.contains("collect__sheet--peek")).toBe(true);
    expect(sheet.getAttribute("aria-hidden")).toBe("true");
    expect(sheet.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(boardControl);
    const slot = () => view.container.querySelector('[data-discovery="item-2"]')!;
    // The sticker waits for the tray to finish opening, then flies into its own slot.
    expect(slot().classList.contains("sticker--arriving")).toBe(true);
    expect(view.container.querySelector(".collect__fly")).toBeNull();
    act(() => { vi.advanceTimersByTime(TRAY_OPEN_MS); });
    expect(view.container.querySelector(".collect__fly")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(STICKER_FLIGHT_MS); });
    expect(slot().classList.contains("sticker--got")).toBe(true);
    expect(slot().querySelector(".sticker__check")).not.toBeNull();
    // Two seconds to see it, then it folds back into the button.
    act(() => { vi.advanceTimersByTime(TRAY_FIND_PEEK_MS - 1); });
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(view.container.querySelector(".collect__sheet--closing")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(400); });
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    expect(document.activeElement).toBe(boardControl);
    vi.restoreAllMocks();
  });

  it("with less motion, shows the new discovery at once and simply hides again, with no flight or fold", () => {
    vi.useFakeTimers();
    motion(true);
    const props = { ...base, onSelect: vi.fn(), onHint: vi.fn() };
    const view = render(provide(<Collection {...props} collectedIds={[]} />));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    view.rerender(provide(<Collection {...props} collectedIds={["item-3"]} arrival={{ id: "item-3", from: { x: 10, y: 10 }, key: 1 }} />));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    expect(view.container.querySelector(".collect__fly")).toBeNull();
    expect(view.container.querySelector('[data-discovery="item-3"]')!.classList.contains("sticker--got")).toBe(true);
    act(() => { vi.advanceTimersByTime(TRAY_FIND_PEEK_MS); });
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
  });

  it("does not owe the welcome peek again when a find's peek is cut short by a camera gesture", () => {
    vi.useFakeTimers();
    const props = { ...base, onSelect: vi.fn(), onHint: vi.fn() };
    const view = render(provide(<Collection {...props} collectedIds={[]} />));
    act(() => { vi.advanceTimersByTime(PEEK_MS + 400); });
    // One arrival, held as state by the player: the same object across renders.
    const arrival = { id: "item-1", from: { x: 10, y: 10 }, key: 1 };
    view.rerender(provide(<Collection {...props} collectedIds={["item-1"]} arrival={arrival} />));
    expect(view.container.querySelector(".collect__sheet--peek")).not.toBeNull();
    view.rerender(provide(<Collection {...props} collectedIds={["item-1"]} arrival={arrival} obscured />));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    view.rerender(provide(<Collection {...props} collectedIds={["item-1"]} arrival={arrival} />));
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    act(() => { vi.advanceTimersByTime(6000); });
    expect(view.container.querySelector(".collect__sheet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discoveries: 1 of 6 collected" }));
    expect(view.container.querySelector('[data-discovery="item-1"]')!.classList.contains("sticker--got")).toBe(true);
  });
});
