// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GameConfig } from "@/domain/game/config";

/**
 * The demo's painting is an 11 MB game master: the game must not mount (and fetch it) until its frame comes near the
 * screen, or every first visit pays for it before anything else (Lighthouse slow-phone LCP was 64 s, 2026-12-13).
 */
const observers = vi.hoisted(() => [] as Array<(entries: Array<{ isIntersecting: boolean }>) => void>);
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="game" /> }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/ui/SkyClouds", () => ({ SkyClouds: () => null }));
vi.mock("../Reveal", () => ({ Reveal: ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={className}>{children}</div> }));
vi.mock("@/i18n/client", () => ({
  useI18n: () => ({ t: { home: { demo: { title: "Find {name}", lead: "lead", foot: "foot", cta: "Create" } } }, tf: (s: string) => s }),
}));

import { DemoSection } from "../DemoSection";

beforeEach(() => {
  vi.stubGlobal("React", React);
  observers.length = 0;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { observers.push(callback); }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const config = { locale: "en", child: { name: "Anna" }, scenes: [{ art: { width: 1600, height: 900 } }] } as unknown as GameConfig;

it("mounts the demo game only once its frame comes near the screen", () => {
  const view = render(<DemoSection config={config} />);
  expect(view.queryByTestId("game")).toBeNull();
  expect(view.container.querySelector(".demo__frame > .fm-skeleton")).not.toBeNull();
  act(() => observers.forEach(callback => callback([{ isIntersecting: false }])));
  expect(view.queryByTestId("game")).toBeNull();
  act(() => observers.forEach(callback => callback([{ isIntersecting: true }])));
  expect(view.queryByTestId("game")).not.toBeNull();
  expect(view.container.querySelector(".demo__frame > .fm-skeleton")).toBeNull();
});
