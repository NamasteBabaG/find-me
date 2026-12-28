// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDict } from "@/i18n";
import { boardsFor } from "@/domain/package";
import CheckoutPage from "../page";

const f = vi.hoisted(() => ({ locale: "en" as "en" | "he",
  draft: { id: "synthetic-draft", ownerId: null, familyChildId: null, status: "DRAFT", styleVersion: "pinned", searchLevel: null, childProfile: { originalPhotoAssetId: "synthetic-photo", photoCropJson: null } } }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: { order: { findFirst: async () => null } } }) }));
vi.mock("@/lib/server/current-draft", () => ({ currentDraft: async () => f.draft }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => null, isAdminEmail: () => false }));
vi.mock("@/lib/server/checkout-steps", () => ({ countsCheckoutSteps: async () => false }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: getDict(f.locale), locale: f.locale }), getCurrency: async () => "ILS" }));
vi.mock("@/services/create-flow.service", () => ({
  searchLevelTerms: async () => ({ openPayment: false, stale: false, required: false }),
  worldsForDraft: async () => [{ slug: "journey" }, { slug: "kingdom" }],
  draftSummary: async () => ({ pkg: { tier: "ONE_WORLD", worldCount: 1 }, scenes: Array(boardsFor("ONE_WORLD")).fill({}), game: { scenes: [] }, child: { displayName: "Synthetic", ageYears: 6 } }),
}));
vi.mock("@/services/world-catalog.service", () => ({ gameShape: () => ({ places: 9, spots: 27 }), worldsOwned: () => [] }));
vi.mock("@/services/generation/image26-enrollment", () => ({ wizardDraftNeedsRestart: async () => false }));
vi.mock("../../create/CreateLayout", () => ({ CreateFrame: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("../CheckoutForm", () => ({ CheckoutForm: () => null }));
vi.mock("../close/ClosePaymentForm", () => ({ ClosePaymentForm: () => null }));

beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(["en", "he"] as const)("the %s order summary says the refund above the total, and leaves the passport to the home page", async locale => {
  f.locale = locale;
  const t = getDict(locale);
  render(await CheckoutPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByText(t.common.offerRefund).nextElementSibling?.textContent).toContain(t.create.checkout.total);
  expect(screen.queryByText(t.home.pricing.passport)).toBeNull();
});
