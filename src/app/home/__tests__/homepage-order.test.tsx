// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameConfig } from "@/domain/game/config";
import { LAUNCH_WORLD_PRICES, PACKAGES, WORLD_PRICES, formatMoney, type PackageTier } from "@/domain/package";

const fixture = vi.hoisted(() => ({
  demo: { child: { name: "Anna", avatarUrl: "/demo/noa-portrait.png" } },
  heroChild: vi.fn(),
  heroPrice: vi.fn(),
  settings: {} as Record<string, string>,
  demoConfig: vi.fn(),
  buildDemoConfig: vi.fn(),
  unusedActiveSceneRead: vi.fn(),
  offeredWorlds: ["public-world"],
  availablePackages: vi.fn(),
  pricing: vi.fn(),
  carousel: vi.fn(),
  levels: { shown: true, detectives: true },
}));

vi.mock("../../../../content/scenes", () => ({ SCENE_CATALOG: [{ scene: { slug: "beach" } }] }));
vi.mock("@/services/container", () => ({ getContainer: () => ({}) }));
vi.mock("@/services/scene-catalog.service", () => ({ activeSceneSlugs: fixture.unusedActiveSceneRead }));
vi.mock("@/services/world-catalog.service", () => ({
  ownedWorldSlugs: async () => [],
  boardsOfWorlds: () => ["beach"],
}));
vi.mock("@/services/create-flow.service", () => ({
  newDraftStyleVersion: () => "pinned-style",
  sceneVersionForDraft: () => 10,
  availablePackages: fixture.availablePackages,
  searchLevelChoice: async (_c: unknown, style: string) => {
    expect(style).toBe("pinned-style");
    return fixture.levels;
  },
  worldsForDraft: async (_c: unknown, style: string) => {
    expect(style).toBe("pinned-style");
    return fixture.offeredWorlds.map(slug => ({ slug }));
  },
}));
vi.mock("@/lib/env", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/env")>();
  return { ...actual, env: () => ({ ...actual.env(), ...fixture.settings }) };
});
vi.mock("@/services/demo", () => ({ buildDemoConfig: fixture.buildDemoConfig }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => null, isAdminEmail: () => false }));
vi.mock("@/i18n/server", () => ({
  // Only what the page itself reads (the structured data); every section is mocked below.
  getI18n: async () => ({ locale: "en", t: { common: { brand: "Brand" }, meta: { description: "Description" }, home: { faq: { items: [] } } } }),
  getCurrency: async () => "USD",
  getRouteLocale: async () => null,
}));
vi.mock("@/ui/Shell", () => ({ SiteHeader: () => <header />, SiteFooter: () => <footer /> }));
vi.mock("@/ui/analytics/PublicPageView", () => ({ PublicPageView: () => null }));
vi.mock("../worlds-data", () => ({ carouselWorlds: fixture.carousel }));
vi.mock("../Hero", () => ({
  Hero: ({ child, price, children }: { child: GameConfig["child"]; price: string | null; children: React.ReactNode }) => {
    fixture.heroPrice(price);
    fixture.heroChild(child);
    return <section data-section="Hero">{children}</section>;
  },
}));
vi.mock("../Transformation", () => ({ Transformation: () => <section data-section="Transformation" /> }));
vi.mock("../MoreChildren", () => ({ MoreChildren: () => <section data-section="MoreChildren" /> }));
vi.mock("../ExtraGamesSection", () => ({ ExtraGamesSection: () => <section data-section="ExtraGamesSection" /> }));
vi.mock("../PassportDemo", () => ({ PassportDemo: () => <section data-section="PassportDemo" /> }));
vi.mock("../DemoSection", () => ({
  DemoSection: ({ config }: { config: GameConfig }) => {
    fixture.demoConfig(config);
    return <section data-section="DemoSection" />;
  },
}));
vi.mock("../FinalCta", () => ({ FinalCta: () => <section data-section="FinalCta" /> }));
vi.mock("../sections", () => ({
  Marquee: () => <div data-section="Marquee" />,
  Voices: () => <section data-section="Voices" />,
  HowItWorks: () => <section data-section="HowItWorks" />,
  Levels: () => <section data-section="Levels" />,
  Inside: () => <section data-section="Inside" />,
  Worlds: () => <section data-section="Worlds" />,
  GiftSection: () => <section data-section="GiftSection" />,
  Pricing: (props: { allowedTiers: PackageTier[] }) => {
    fixture.pricing(props);
    return <section data-section="Pricing" />;
  },
  Trust: () => <section data-section="Trust" />,
  Faq: () => <section data-section="Faq" />,
}));

import HomePage from "../../page";

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.clearAllMocks();
  fixture.buildDemoConfig.mockReturnValue(fixture.demo);
  fixture.settings = {};
  fixture.offeredWorlds = ["public-world"];
  fixture.availablePackages.mockResolvedValue([PACKAGES.ONE_WORLD]);
  fixture.carousel.mockReturnValue([]);
  fixture.levels = { shown: true, detectives: true };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The page's sections in order, without the drawn seams between them. */
const sectionsOf = (main: HTMLElement) => Array.from(main.querySelectorAll(":scope > section"), section => section.getAttribute("data-section"));
const ground = (seam: HTMLElement, end: "from" | "to") => seam.style.getPropertyValue(`--seam-${end}`);

describe("homepage composition", () => {
  it.each([true, false])("draws every change of ground: each seam starts on the ground the last one ended on (search paths shown: %s)", async shown => {
    fixture.levels = { shown, detectives: shown };
    const view = render(await HomePage());
    const seams = Array.from(view.getByRole("main").querySelectorAll<HTMLElement>(":scope > .seam"));
    expect(ground(seams[0]!, "to")).toBe("var(--ground-sun)");
    // The messages leave the demo's sun by their own scalloped edge, for white.
    let on = "var(--ground-white)";
    for (const seam of seams.slice(1)) {
      expect(ground(seam, "from")).toBe(on);
      on = ground(seam, "to");
    }
    expect(on).toBe("var(--ground-white)");
  });

  it("places the visual transformation before the demo and the purchase explanation after it, sharing one public demo identity", async () => {
    const view = render(await HomePage());
    const main = view.getByRole("main");

    expect(sectionsOf(main)).toEqual([
      "Hero",
      "Transformation",
      "DemoSection",
      "Voices",
      "MoreChildren",
      "HowItWorks",
      "Levels",
      "Inside",
      "PassportDemo",
      "ExtraGamesSection",
      "Worlds",
      "GiftSection",
      "Pricing",
      "Trust",
      "Faq",
      "FinalCta",
    ]);
    expect(main.querySelectorAll('[data-section="Transformation"]')).toHaveLength(1);
    expect(main.querySelectorAll('[data-section="DemoSection"]')).toHaveLength(1);
    expect(fixture.buildDemoConfig).toHaveBeenCalledExactlyOnceWith("en");
    // Draft availability owns the catalogue; don't add an unversioned read.
    expect(fixture.unusedActiveSceneRead).not.toHaveBeenCalled();
    expect(fixture.demoConfig).toHaveBeenCalledTimes(1);
    expect(fixture.heroChild).toHaveBeenCalledTimes(1);
    const demo = fixture.demoConfig.mock.calls[0]![0] as GameConfig;
    expect(demo).toBe(fixture.demo);
    expect(fixture.heroChild.mock.calls[0]![0]).toBe(demo.child);
  });

  it.each([
    ["on", "2999-01-01T00:00:00Z", formatMoney(LAUNCH_WORLD_PRICES.USD.first, "USD")],
    ["on", "2000-01-01T00:00:00Z", formatMoney(WORLD_PRICES.USD.first, "USD")],
    ["testers", "2999-01-01T00:00:00Z", null],
    ["off", "2999-01-01T00:00:00Z", null],
  ])("the hero names the price in force only while everyone can buy (purchasing %s, launch until %s)", async (purchasing, until, price) => {
    fixture.settings = { PURCHASING_ENABLED: purchasing, LAUNCH_PRICE_UNTIL: until };
    render(await HomePage());
    expect(fixture.heroPrice).toHaveBeenCalledExactlyOnceWith(price);
  });

  it("leaves the two search paths out while the wizard does not offer them", async () => {
    fixture.levels = { shown: false, detectives: false };
    const view = render(await HomePage());
    const sections = sectionsOf(view.getByRole("main"));
    expect(sections).not.toContain("Levels");
    expect(sections.indexOf("Inside")).toBe(sections.indexOf("HowItWorks") + 1);
  });

  it("shows both independent world choices while pricing follows the checkout's one-world policy", async () => {
    fixture.offeredWorlds = ["journey", "kingdom"];
    render(await HomePage());
    expect(fixture.availablePackages).toHaveBeenCalledExactlyOnceWith({}, "pinned-style", 2);
    expect(fixture.pricing).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ allowedTiers: ["ONE_WORLD"] }));
    expect(fixture.carousel).toHaveBeenCalledExactlyOnceWith("en", [], { available: ["journey", "kingdom"] });
  });
});
