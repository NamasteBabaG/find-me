// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/client";
import { getDict, tf } from "@/i18n";
import { ShareGame } from "../ShareGame";

const l = getDict("en").library.share, url = "https://example.test/play/synthetic";
const writeText = vi.fn();
const ui = () => <I18nProvider locale="en" dict={getDict("en")}><ShareGame playUrl={url} childName="Synthetic" /></I18nProvider>;
const press = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: l.send })); }); };
function native(share?: unknown) { Object.defineProperty(navigator, "share", { value: share, configurable: true }); }

beforeEach(() => {
  vi.stubGlobal("React", React); writeText.mockReset().mockResolvedValue(undefined); native();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("sharing a finished game", () => {
  it("opens the phone's own share sheet with the game's link", async () => {
    const share = vi.fn(async () => {}); native(share); render(ui()); await press();
    expect(share).toHaveBeenCalledExactlyOnceWith({ title: tf(l.shareTitle, { name: "Synthetic" }), text: tf(l.shareText, { name: "Synthetic" }), url });
    expect(writeText).not.toHaveBeenCalled();
  });
  it("copies nothing when the parent closes the sheet", async () => {
    native(vi.fn(async () => { throw new DOMException("closed", "AbortError"); })); render(ui()); await press();
    expect(writeText).not.toHaveBeenCalled(); expect(screen.getByRole("button", { name: l.send })).toBeTruthy();
  });
  it("copies the link and says so where there is no share sheet", async () => {
    render(ui()); await press();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
    expect(screen.getByRole("status").textContent).toBe(l.copied);
  });
  it("falls back to copying when the sheet itself fails", async () => {
    native(vi.fn(async () => { throw new Error("unavailable"); })); render(ui()); await press();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
  });
  it("shows the link to select by hand when copying is blocked", async () => {
    writeText.mockRejectedValue(new Error("blocked")); render(ui()); await press();
    expect(screen.getByRole("alert").textContent).toBe(l.copyFailed);
    expect((screen.getByRole("textbox", { name: l.linkAria }) as HTMLInputElement).value).toBe(url);
  });
});
