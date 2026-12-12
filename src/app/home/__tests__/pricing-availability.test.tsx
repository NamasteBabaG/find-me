// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";
import { formatMoney, tf } from "@/i18n";
import { LAUNCH_WORLD_PRICES, WORLD_PRICES, priceFor, worldPricesAt } from "@/domain/package";
import { Pricing } from "../sections";

vi.mock("../Reveal", () => ({ Reveal: ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={className}>{children}</div> }));
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const list = worldPricesAt(Date.parse("2027-03-01T00:00:00Z"), undefined);
const launch = worldPricesAt(Date.parse("2026-12-10T00:00:00Z"), "2026-12-31T22:00:00Z");

describe("homepage pricing", () => {
  it.each(["en", "he"] as const)("tells one price per world in %s, the same for every world", locale => {
    const t = locale === "he" ? he : en;
    const view = render(<Pricing t={t} locale={locale} currency="ILS" allowedTiers={["ONE_WORLD"]} prices={list} />);
    // One offer, not a ladder of package cards to compare, and no first-plus-additional pair.
    expect(view.container.querySelectorAll(".offer")).toHaveLength(1);
    expect(view.container.querySelector(".plan")).toBeNull();
    expect(view.container.querySelector(".offer__plus")).toBeNull();
    const prices = [...view.container.querySelectorAll(".offer__price")].map(price => price.textContent);
    expect(prices).toEqual([formatMoney(WORLD_PRICES.ILS.first, "ILS", locale)]);
    expect(view.getByText(t.home.pricing.sameForMore)).toBeTruthy();
    expect(view.container.querySelector(".price-launch")).toBeNull();
    const links = view.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute("href")).toBe("/create");
    expect(links[0]!.textContent).toBe(t.home.pricing.start);
  });

  // Guy, 2026-12-12: the launch period may run one month or two, so the page promises no end date.
  it.each(["en", "he"] as const)("shows the launch price in %s with the list price struck beside it, without an end date", locale => {
    const t = locale === "he" ? he : en;
    const view = render(<Pricing t={t} locale={locale} currency="ILS" allowedTiers={["ONE_WORLD"]} prices={launch} />);
    expect(view.container.querySelector(".offer__price")!.textContent).toBe(formatMoney(LAUNCH_WORLD_PRICES.ILS.first, "ILS", locale));
    expect(view.container.querySelector(".price-launch s")!.textContent).toBe(formatMoney(WORLD_PRICES.ILS.first, "ILS", locale));
    expect(view.getByText(t.home.pricing.launchBadge)).toBeTruthy();
    const note = view.container.querySelector(".offer__launch")!.textContent;
    expect(note).toBe(tf(t.home.pricing.launchNote, { price: formatMoney(WORLD_PRICES.ILS.first, "ILS", locale) }));
    expect(note).not.toContain(locale === "he" ? "בדצמבר" : "December");
  });

  it("adds a bundle link only when the purchase policy explicitly allows its tier", () => {
    const view = render(<Pricing t={en} locale="en" currency="USD" allowedTiers={["ONE_WORLD", "TWO_WORLDS"]} prices={list} />);
    const links = view.getAllByRole("link");
    expect(links).toHaveLength(2);
    expect(links[1]!.textContent).toBe(tf(en.home.pricing.bundle, { count: 2, price: formatMoney(priceFor("TWO_WORLDS", "USD"), "USD", "en") }));
  });

  it("offers no purchase link when the authoritative policy has no available tiers", () => {
    const view = render(<Pricing t={en} locale="en" currency="USD" allowedTiers={[]} prices={list} />);
    expect(view.queryAllByRole("link")).toHaveLength(0);
  });
});
