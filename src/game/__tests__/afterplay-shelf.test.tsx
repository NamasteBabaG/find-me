// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterplayFixture } from "@/domain/game/__tests__/afterplay-fixture";
import { afterplay } from "@/domain/game/afterplay";
import { ACTIVITIES } from "@/domain/game/afterplay-rounds";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { ExtraGames } from "../afterplay/ExtraGames";

beforeEach(() => {
  vi.stubGlobal("React", React);
  Object.defineProperties(HTMLDialogElement.prototype, {
    scrollTo: { configurable:true, value:vi.fn() },
    // Native showModal can scroll past the top inset to focus its first child.
    showModal: { configurable:true, value(this: HTMLDialogElement) {this.open = true; this.scrollTop = 16;} },
    close: { configurable:true, value(this: HTMLDialogElement) {this.open = false;} },
  });
  vi.spyOn(history, "back").mockImplementation(() => {});
  vi.spyOn(history, "pushState").mockImplementation(() => {});
  localStorage.clear();
});
afterEach(() => { cleanup(); Reflect.deleteProperty(HTMLDialogElement.prototype, "scrollTo"); Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"); Reflect.deleteProperty(HTMLDialogElement.prototype, "close"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function mount(openOnEntry = false, completed = 9) {
  const { config, world, progress } = afterplayFixture();
  const state = completed === 9 ? afterplay(config, world, progress)! : { shelf: null, completed };
  const view = render(<ExtraGames config={config} world={world} progress={progress} state={state}
    onPassport={vi.fn()} onReplay={vi.fn()} openOnEntry={openOnEntry} />);
  return { view, t: afterCopy[config.locale] };
}

describe("completed world games", () => {
  it.each(ACTIVITIES)("opens %s in one click without the hub and keeps a single way back to the map", async activity => {
    const { view, t } = mount();
    const tile = await view.findByRole("button", { name: t[activity] });
    expect(document.getElementById(tile.getAttribute("aria-describedby")!)?.textContent).toBeTruthy();
    fireEvent.click(tile);
    const element = await view.findByRole("dialog", {}, { timeout: 5_000 });
    expect(element.scrollTop).toBe(0);
    const dialog = within(element);
    expect(dialog.queryByText(t.hub)).toBeNull();
    if (activity === "boards" || activity === "hunt") expect(dialog.getByText(t[activity])).toBeTruthy();
    else expect(view.container.querySelector('[data-activity-screen="' + activity + '"]')).toBeTruthy();
    expect(dialog.queryByText(t.create)).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: t.menu }));
    expect(dialog.getByText(t.hub)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: t.map }));
    expect(view.queryByRole("dialog")).toBeNull();
  });
  it("keeps the family shortcut and shows the entrance animation once", async () => {
    const { view, t } = mount(true);
    expect(await view.findByText(t.hub)).toBeTruthy();
    await waitFor(() => expect(view.container.querySelector(".gshelf")?.getAttribute("data-celebrate")).toBe("true"));
    view.unmount();
    const next = mount();
    await next.view.findByText(t.unlocked);
    expect(next.view.container.querySelector(".gshelf")?.getAttribute("data-celebrate")).toBe("false");
  });
  it("keeps all games playable without storage for the entrance animation", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const { view, t } = mount();
    await view.findByText(t.unlocked);
    expect(view.container.querySelectorAll(".gtile")).toHaveLength(ACTIVITIES.length);
    expect(view.container.querySelector(".gshelf")?.getAttribute("data-celebrate")).toBe("false");
  });
  it("shows the last-board hint without a disabled or early game button", () => {
    const { view,t } = mount(true, 8);
    expect(view.getByText(t.lastBoard)).toBeTruthy();
    expect(view.container.querySelectorAll(".gstrip svg")).toHaveLength(5);
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByRole("dialog")).toBeNull();
  });
});
