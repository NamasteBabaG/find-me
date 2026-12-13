// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/client";
import { getDict } from "@/i18n";
import type { PassportView } from "@/domain/passport/passport";
import { PassportBook } from "../PassportBook";
import { demoPassport } from "@/domain/passport/demo";

const book: PassportView = { name: "Example", preparing: 0, worlds: [{ id: "world", title: "My world", pages: [1, 2, 3].map(n => ({
  id: `p${n}`, title: `Place ${n}`, state: n === 1 ? "stamped" : "locked", finds: n === 1 ? 3 : 0, total: 3, stampIcon: "✦",
  ...(n === 1 ? { photoUrl: "/example.webp", photoChoices: [{ id: "t1", imageUrl: "/example.webp", selected: true }], playHref: "/play/example" } : {}),
  discoveries: Array.from({ length: 6 }, (_, i) => i === 0 && n === 1 ? { id: `item-${i}`, collected: true, rarity: "common", name: "Compass", description: "A little story.", imageUrl: "/item.webp" } : { id: `item-${i}`, collected: false, rarity: "rare" }),
})) }] };
let reduced = false;
beforeEach(() => {
  vi.stubGlobal("React", React); vi.useFakeTimers(); sessionStorage.clear(); reduced = false;
  vi.stubGlobal("matchMedia", vi.fn((q: string) => ({ matches: q.includes("reduced-motion") ? reduced : true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 1; });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
function mount(props: Partial<React.ComponentProps<typeof PassportBook>> = {}, locale: "en" | "he" = "en") {
  return render(<I18nProvider locale={locale} dict={getDict(locale)}><PassportBook book={book} {...props} /></I18nProvider>);
}
function open(locale: "en" | "he" = "en") { fireEvent.click(screen.getByRole("button", { name: getDict(locale).travelPassport.open })); }
function finish() { act(() => { vi.advanceTimersByTime(1000); }); }

describe("passport book interaction", () => {
  it.each(["en", "he"] as const)("recognizes QA expiry in %s and recovers the same page after normal sign-in in another tab", async locale => {
    const fetcher = vi.fn().mockResolvedValue({ status: 401, json: async () => ({ code: "QA_ACCESS_REQUIRED" }) });
    vi.stubGlobal("fetch", fetcher);
    const view = mount({ mode: "demo" }, locale); open(locale); finish();
    expect(fetcher).not.toHaveBeenCalled();
    await act(async () => { fireEvent.error(screen.getByRole("img", { name: "Place 1" })); });
    const copy = getDict(locale).travelPassport;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("/api/qa-access/status", expect.objectContaining({ credentials: "same-origin", cache: "no-store", redirect: "error" }));
    expect(screen.getByText(copy.qaSessionExpired)).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: copy.retryImages })).toHaveLength(0);
    const link = screen.getAllByRole("link", { name: copy.qaSignIn })[0]!;
    expect(link.getAttribute("href")).toBe("/qa-access?next=%2F%23passport-demo-title");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    act(() => vi.advanceTimersByTime(10_000));
    expect(fetcher).toHaveBeenCalledTimes(1); // No auth polling.
    fetcher.mockResolvedValue({ status: 204 });
    await act(async () => { fireEvent(window, new Event("focus")); });
    expect(screen.queryByText(copy.qaSessionExpired)).toBeNull();
    expect(screen.getByRole("img", { name: "Place 1" })).toBeTruthy();
    expect(view.container.querySelector('[data-state="stamped"]')).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Place 1" })).toBeTruthy();
  });
  it.each([404, 503, 200, 401])("does not mislabel generic status %s as expired QA access", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status, json: async () => ({ code: "SOMETHING_ELSE" }) }));
    mount({ mode: "demo" }); open(); finish();
    await act(async () => { fireEvent.error(screen.getByRole("img", { name: "Place 1" })); });
    expect(screen.queryByText(getDict("en").travelPassport.qaSessionExpired)).toBeNull();
    expect(screen.getAllByRole("button", { name: getDict("en").travelPassport.retryImages })).toHaveLength(2);
  });
  it.each(["owner", "shared"] as const)("never probes QA status for %s private images", async mode => {
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    mount({ mode }); open(); finish();
    await act(async () => { fireEvent.error(screen.getByRole("img", { name: "Place 1" })); });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("scopes image failures to the visible page, retaining recovery when returning", () => {
    const view = mount(); open(); finish();
    const copy = getDict("en").travelPassport;
    fireEvent.error(screen.getByRole("img", { name: "Place 1" }));
    expect(screen.getAllByRole("button", { name: copy.retryImages })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: copy.next })); finish();
    expect(screen.queryByRole("button", { name: copy.retryImages })).toBeNull();
    expect(view.container.querySelector('[aria-live]')?.textContent).toBe("Place 2 · Place 2 of 3");
    fireEvent.click(screen.getByRole("button", { name: copy.previous })); finish();
    expect(screen.getAllByRole("button", { name: copy.retryImages })).toHaveLength(2);
    fireEvent.load(screen.getByRole("img", { name: "Place 1" }));
    expect(screen.queryByRole("button", { name: copy.retryImages })).toBeNull();
  });
  it.each(["en", "he"] as const)("keeps the %s photo caption off the print but preserves accessible zoom", locale => {
    mount({}, locale); open(locale); finish();
    const label = getDict(locale).travelPassport.enlarge;
    const enlarge = screen.getByRole("button", { name: label });
    expect(enlarge.getAttribute("title")).toBe(label);
    expect(enlarge.textContent).toBe("");
    expect(within(enlarge).getByRole("img", { name: "Place 1" })).toBeTruthy();
    fireEvent.click(enlarge);
    expect(screen.getByRole("dialog", { name: label }).hasAttribute("open")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: getDict(locale).travelPassport.closePicture }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it.each(["en", "he"] as const)("uses the shared mark-only stamp with a %s accessible name", locale => {
    const view = mount({}, locale); open(locale); finish();
    const stamp = screen.getByRole("img", { name: getDict(locale).travelPassport.stamped });
    expect(stamp.classList.contains("passport-stamp")).toBe(true);
    expect(stamp.textContent).toBe("");
    expect(stamp.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(view.container.querySelectorAll(".passport-stamp")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: getDict(locale).travelPassport.next })); finish();
    expect(view.container.querySelector(".passport-stamp")).toBeNull();
  });
  it("opens a hinged cover onto two semantic leaves and turns at the edges", () => {
    const view = mount(); open();
    expect(view.container.querySelector("[data-opening=true]")).not.toBeNull();
    expect(screen.getByRole("region", { name: "My memory" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "My discoveries" })).toBeTruthy();
    finish(); expect(view.container.querySelector(".travel-passport__opening-cover")).toBeNull();
    expect((screen.getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByRole("heading", { name: "Place 2" })).toBeTruthy();
    expect(view.container.querySelector('[data-turn="next"]')).not.toBeNull();
    finish(); fireEvent.click(screen.getByRole("button", { name: "Next page" })); finish();
    expect((screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("keeps the same board across resize and data refresh without replaying the cover", () => {
    const view = mount({ cursorKey: "child" }); open(); finish();
    fireEvent.click(screen.getByRole("button", { name: "Next page" })); finish();
    fireEvent(window, new Event("resize"));
    view.rerender(<I18nProvider locale="en" dict={getDict("en")}><PassportBook book={{ ...book }} cursorKey="child" /></I18nProvider>);
    expect(screen.getByRole("heading", { name: "Place 2" })).toBeTruthy();
    expect(JSON.parse(sessionStorage.getItem("passport-cursor:child")!).page).toBe("p2");
    expect(view.container.querySelector(".travel-passport__opening-cover")).toBeNull();
  });
  it("restores the saved page under StrictMode instead of overwriting it with page one", () => {
    sessionStorage.setItem("passport-cursor:child", JSON.stringify({ world: "world", page: "p3" }));
    render(<React.StrictMode><I18nProvider locale="en" dict={getDict("en")}><PassportBook book={book} cursorKey="child" /></I18nProvider></React.StrictMode>);
    open(); finish();
    expect(screen.getByRole("heading", { name: "Place 3" })).toBeTruthy();
    expect(JSON.parse(sessionStorage.getItem("passport-cursor:child")!).page).toBe("p3");
  });
  it("honors physical Hebrew arrow direction and leaves the world tabs alone", () => {
    mount({}, "he"); open("he"); finish();
    fireEvent.keyDown(screen.getByRole("heading", { name: "Place 1" }), { key: "ArrowLeft" }); finish();
    expect(screen.getByRole("heading", { name: "Place 2" })).toBeTruthy();
    // Worlds are index tabs, not a form control: a plain button marked current,
    // so no tab/tablist arrow-roving can argue with the arrows that turn pages.
    const tab = screen.getByRole("button", { name: "My world" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(tab.getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(tab, { key: "ArrowLeft" }); finish();
    expect(screen.getByRole("heading", { name: "Place 2" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("heading", { name: "Place 2" }), { key: "ArrowRight" }); finish();
    expect(screen.getByRole("heading", { name: "Place 1" })).toBeTruthy();
  });
  it("turns immediately without decorative 3D layers for reduced motion", () => {
    reduced = true; const view = mount(); open();
    expect(view.container.querySelector(".travel-passport__opening-cover")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByRole("heading", { name: "Place 2" })).toBeTruthy();
    expect(view.container.querySelector(".travel-passport__turning-leaf")).toBeNull();
  });
  it("switches divider worlds during a turn without keeping the old leaf or cursor", () => {
    const second = { ...book.worlds[0]!, id: "second", title: "Another world", pages: book.worlds[0]!.pages.map(p => ({ ...p, id: `second-${p.id}`, title: `Second ${p.title}` })) };
    const view = mount({ book: { ...book, worlds: [...book.worlds, second] }, cursorKey: "child" });
    open(); finish();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    const back = view.container.querySelector(".travel-passport__turn-back")!;
    expect(back.textContent).not.toContain("Place");
    expect(back.textContent).not.toContain("My world");
    fireEvent.click(screen.getByRole("button", { name: "Another world" }));
    expect(view.container.querySelector(".travel-passport__turning-leaf")).toBeNull();
    expect(screen.getByRole("heading", { name: "Second Place 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Another world" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "My world" }).getAttribute("aria-current")).toBeNull();
    expect(JSON.parse(sessionStorage.getItem("passport-cursor:child")!)).toEqual({ world: "second", page: "second-p1" });
    finish();
    expect(screen.getByRole("heading", { name: "Second Place 1" })).toBeTruthy();
  });
  it.each(["shared", "demo"] as const)("keeps %s pages read-only even when an editing callback was supplied", mode => {
    mount({ mode, onPhotoSelect: vi.fn() }); open(); finish();
    expect(screen.queryByText("Choose my picture")).toBeNull();
    expect(screen.queryByRole("link", { name: "Back to this place" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About Compass" }));
    expect(within(screen.getByRole("region", { name: "Compass" })).getByText("A little story.")).toBeTruthy();
  });
  it("keeps six slots but never reveals the names of uncollected discoveries", () => {
    const view = mount(); open(); finish();
    expect(view.container.querySelectorAll(".travel-passport__items > li")).toHaveLength(6);
    expect(view.container.querySelectorAll(".travel-passport__missing")).toHaveLength(5);
    expect(screen.getAllByRole("button", { name: /About / })).toHaveLength(1);
  });
  it("closes and reopens on the same board", () => {
    mount(); open(); finish(); fireEvent.click(screen.getByRole("button", { name: "Next page" })); finish();
    fireEvent.click(screen.getByRole("button", { name: "Back to the cover" }));
    expect(screen.queryByRole("heading", { name: "Place 2" })).toBeNull(); open(); finish();
    expect(screen.getByRole("heading", { name: "Place 2" })).toBeTruthy();
  });
  it("retries a failed picture twice without losing earned stamps or blocking navigation", () => {
    const view = mount(); open(); finish();
    fireEvent.error(screen.getByRole("img", { name: "Place 1" }));
    expect(screen.getByText(getDict("en").travelPassport.photoUnavailable)).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1000); });
    fireEvent.error(screen.getByRole("img", { name: "Place 1" }));
    act(() => { vi.advanceTimersByTime(2000); });
    fireEvent.error(screen.getByRole("img", { name: "Place 1" }));
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByRole("img", { name: "Place 1" })).toBeNull();
    expect(view.container.querySelector('[data-state="stamped"]')).not.toBeNull();
    expect(view.container.querySelectorAll(".travel-passport__items > li")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Next page" })); finish();
    expect(screen.getByRole("heading", { name: "Place 2" })).toBeTruthy();
  });
  it("loads the visible spread eagerly and lets the reader retry after automatic retries expire", () => {
    mount(); open(); finish();
    expect(screen.getByRole("img", { name: "Place 1" }).getAttribute("loading")).toBe("eager");
    for (const delay of [1000, 2000, 10000]) {
      fireEvent.error(screen.getByRole("img", { name: "Place 1" }));
      act(() => vi.advanceTimersByTime(delay));
    }
    fireEvent.click(screen.getAllByRole("button", { name: getDict("en").travelPassport.retryImages })[0]!);
    expect(screen.getByRole("img", { name: "Place 1" })).toBeTruthy();
    expect(screen.getByRole("img", { name: getDict("en").travelPassport.stamped })).toBeTruthy();
  });
  it("clears the recovery notice only after every failed image has loaded", () => {
    const view = mount(); open(); finish();
    const copy = getDict("en").travelPassport;
    fireEvent.error(screen.getByRole("img", { name: "Place 1" }));
    fireEvent.error(view.container.querySelector(".travel-passport__item img")!);
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.load(screen.getByRole("img", { name: "Place 1" }));
    expect(screen.getByText(copy.photoUnavailable)).toBeTruthy();
    fireEvent.load(view.container.querySelector(".travel-passport__item img")!);
    expect(screen.queryByText(copy.photoUnavailable)).toBeNull();
    expect(screen.queryByRole("button", { name: copy.retryImages })).toBeNull();
  });
  it.each(["en", "he"] as const)("offers in-page recovery and one announcement for simultaneous %s image failures", locale => {
    const view = mount({}, locale); open(locale); finish();
    const copy = getDict(locale).travelPassport;
    fireEvent.error(screen.getByRole("img", { name: "Place 1" }));
    fireEvent.error(view.container.querySelector(".travel-passport__item img")!);
    expect(screen.getAllByText(copy.pictureUnavailable)).toHaveLength(2);
    expect(screen.getAllByText(copy.photoUnavailable)).toHaveLength(1);
    expect(view.container.querySelectorAll('.travel-passport__photo-wait[role="status"]')).toHaveLength(0);
    expect(view.container.querySelector('[aria-live="polite"]')?.textContent).toBe(copy.photoUnavailable);
    const photo = view.container.querySelector(".travel-passport__memory > .travel-passport__photo")!;
    const retry = within(photo as HTMLElement).getByRole("button", { name: copy.retryImages });
    expect(retry.parentElement).toBe(photo); // Never nest recovery inside zoom.
    fireEvent.click(retry);
    expect(screen.getByRole("img", { name: "Place 1" })).toBeTruthy();
    expect(view.container.querySelector(".travel-passport__item img")).not.toBeNull();
    expect(screen.queryByText(copy.photoUnavailable)).toBeNull();
    expect(view.container.querySelector('[data-state="stamped"]')).not.toBeNull();
    expect(view.container.querySelectorAll(".travel-passport__items > li")).toHaveLength(6);
  });
  it("warms only the public demo's first spread when its closed cover approaches the viewport", () => {
    let notify: IntersectionObserverCallback = () => {};
    const observe = vi.fn(), disconnect = vi.fn(), sources: string[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: IntersectionObserverCallback) { notify = callback; }
      observe = observe; disconnect = disconnect;
    });
    vi.stubGlobal("Image", class { set src(value: string) { sources.push(value); } decode() { return Promise.resolve(); } });
    mount({ mode: "demo", book: demoPassport("en") });
    expect(sources).toEqual([]);
    act(() => notify([{ isIntersecting: false }] as IntersectionObserverEntry[], {} as IntersectionObserver));
    expect(sources).toEqual([]);
    act(() => notify([{ isIntersecting: true }] as IntersectionObserverEntry[], {} as IntersectionObserver));
    expect(sources).toHaveLength(6);
    expect(sources.every(src => /^\/demo\/passport-v1\/[a-f0-9]{64}\.webp$/.test(src))).toBe(true);
    expect(disconnect).toHaveBeenCalled();
  });
  it("shows a cached cover portrait without waiting for another load event", () => {
    const complete = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    const width = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(112);
    try {
      const view = mount({ mode: "demo", book: demoPassport("en") });
      const portrait = view.container.querySelector(".travel-passport__avatar .travel-passport__picture");
      expect(portrait?.getAttribute("data-ready")).toBe("true");
    } finally {
      complete.mockRestore();
      width.mockRestore();
    }
  });
  it("leaves the home page's sample book lazy, so its pictures never race the hero's", () => {
    const view = mount({ mode: "demo", book: demoPassport("en") });
    const portrait = view.container.querySelector<HTMLImageElement>(".travel-passport__avatar .travel-passport__picture img");
    expect(portrait?.getAttribute("loading")).toBe("lazy");
  });
  it("does not prefetch private owner or capability media", () => {
    const observer = vi.fn(); vi.stubGlobal("IntersectionObserver", observer);
    mount({ mode: "owner" });
    expect(observer).not.toHaveBeenCalled();
  });
});
