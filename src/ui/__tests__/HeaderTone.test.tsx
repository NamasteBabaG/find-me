// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HeaderTone } from "../HeaderTone";

let report: (crossings: Array<[string, boolean]>) => void;
const disconnect = vi.fn();

beforeEach(() => {
  vi.stubGlobal("React", React);
  disconnect.mockClear();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) {
      report = crossings => act(() => callback(crossings.map(([id, isIntersecting]) => ({ target: document.getElementById(id)!, isIntersecting }))));
    }
    observe() {}
    disconnect = disconnect;
  });
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function page() {
  const { container, unmount } = render(<>
    <header><HeaderTone /></header>
    <section id="sky" data-header-tone="sky" />
    <section id="worlds" data-header-tone="white"><span id="night" data-header-tone="night" /></section>
  </>);
  return { header: container.querySelector("header")!, unmount };
}

it("has no ground at the top of the page and gets one once the page moves", () => {
  const { header } = page();
  expect(header.hasAttribute("data-scrolled")).toBe(false);
  Object.defineProperty(window, "scrollY", { value: 40, configurable: true });
  window.dispatchEvent(new Event("scroll"));
  expect(header.hasAttribute("data-scrolled")).toBe(true);
  Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  window.dispatchEvent(new Event("scroll"));
  expect(header.hasAttribute("data-scrolled")).toBe(false);
});

it("wears the tone of the section behind it, the innermost one first, and falls back when it leaves", () => {
  const { header } = page();
  report([["sky", true], ["worlds", false], ["night", false]]);
  expect(header.dataset.tone).toBe("sky");
  report([["worlds", true], ["night", true]]);
  expect(header.dataset.tone).toBe("night");
  report([["sky", false], ["night", false]]);
  expect(header.dataset.tone).toBe("white");
  // Between two sections nothing is behind the line: the last colour stays.
  report([["worlds", false]]);
  expect(header.dataset.tone).toBe("white");
});

it("stops watching when the page goes", () => {
  const { unmount } = page();
  unmount();
  expect(disconnect).toHaveBeenCalled();
});
