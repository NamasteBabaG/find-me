// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/dictionaries/en";
import CheckoutPage from "../page";
import ClosePaymentPage from "../close/page";

const f = vi.hoisted(() => ({
  draft: { id: "synthetic-old-draft", ownerId: "synthetic-parent", familyChildId: "synthetic-family-child", childProfile: { originalPhotoAssetId: "synthetic-photo" } },
  order: { id: "synthetic-order", provider: "payplus", paymentStatus: "PENDING", checkoutUrl: "https://pay.example.invalid/earlier-attempt" },
  needsRestart: vi.fn(), orderLookup: vi.fn(), purchaseLookup: vi.fn(), searchLevelTerms: vi.fn(), canClose: false,
}));
vi.mock("@/services/container", () => ({ getContainer: () => ({ appUrl: "https://shop.example.invalid",
  payment: { id: f.order.provider, ...(f.canClose ? { closeCheckout: vi.fn() } : {}) },
  db: { order: { findFirst: f.orderLookup }, childWorldPurchase: { findUnique: f.purchaseLookup },
    game: { findFirst: async () => ({ id: f.draft.id, status: "CHECKOUT_PENDING", orders: [f.order] }) } },
}) }));
vi.mock("@/lib/server/current-draft", () => ({ currentDraft: async () => f.draft }));
vi.mock("@/lib/server/qa-access", () => ({ requireQaAccess: async () => {} }));
vi.mock("@/lib/server/session", () => ({ currentUser: async () => ({ id: f.draft.ownerId, email: "parent@example.invalid" }), isAdminEmail: () => false }));
vi.mock("@/lib/purchasing", () => ({ purchasingEnabled: () => true, purchaseAllowedFor: () => true }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: en, locale: "en" }), getCurrency: async () => "ILS" }));
vi.mock("@/services/create-flow.service", () => ({ searchLevelTerms: f.searchLevelTerms }));
vi.mock("@/services/generation/image26-enrollment", () => ({ wizardDraftNeedsRestart: f.needsRestart }));
vi.mock("@/services/payment-charge-reconciliation.service", () => ({ payPlusDashboardRefundHeld: async () => false }));
vi.mock("@/ui/Shell", () => ({ SiteHeader: () => <header />, SiteFooter: () => <footer /> }));
vi.mock("../CheckoutForm", () => ({ CheckoutForm: () => <output>New checkout form</output> }));
vi.mock("../close/ClosePaymentForm", () => ({ ClosePaymentForm: ({ orderId }: { orderId: string }) => <output>{orderId}</output> }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  f.canClose = false;
  f.needsRestart.mockResolvedValue(true);
  f.orderLookup.mockResolvedValue(null);
  f.purchaseLookup.mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("checkout entry points for old drafts", () => {
  it("returns an outdated draft with a saved photo to the prefilled wizard before quoting", async () => {
    await expect(CheckoutPage({ searchParams: Promise.resolve({ draft: f.draft.id }) }))
      .rejects.toMatchObject({ digest: expect.stringContaining(`/create?draft=${f.draft.id}&fresh=1`) });
    expect(f.searchLevelTerms).not.toHaveBeenCalled();
  });

  it("goes to the existing payment's management screen when an outdated draft still has a payable order", async () => {
    f.orderLookup.mockResolvedValue({ id: f.order.id });
    await expect(CheckoutPage({ searchParams: Promise.resolve({ draft: f.draft.id }) }))
      .rejects.toMatchObject({ digest: expect.stringContaining(`/checkout/close?game=${f.draft.id}`) });
    expect(f.searchLevelTerms).not.toHaveBeenCalled();
  });

  it("returns a saved child's outdated checkout to the same world purchase", async () => {
    f.purchaseLookup.mockResolvedValue({ ownerId: f.draft.ownerId, familyChildId: f.draft.familyChildId, worldSlug: "journey", returnGameId: "synthetic-return" });
    await expect(CheckoutPage({ searchParams: Promise.resolve({ game: f.draft.id }) }))
      .rejects.toMatchObject({ digest: expect.stringContaining("/family/synthetic-family-child/worlds/journey/purchase?returnGame=synthetic-return") });
  });

  it("leaves a safe closure available when the adapter supports it", async () => {
    f.canClose = true;
    render(await ClosePaymentPage({ searchParams: Promise.resolve({ game: f.draft.id }) }));
    expect(screen.getByText(f.order.id)).toBeTruthy();
    expect(screen.queryByRole("link", { name: en.worldPurchase.returnPayment })).toBeNull();
  });

  it("sends an outdated PayPlus payment to support when the adapter cannot close it", async () => {
    render(await ClosePaymentPage({ searchParams: Promise.resolve({ game: f.draft.id }) }));
    expect(screen.getByRole("link", { name: en.create.assurance.helpLink }).getAttribute("href")).toBe("/support");
    expect(screen.queryByRole("link", { name: en.worldPurchase.returnPayment })).toBeNull();
    expect(screen.queryByText(f.order.id)).toBeNull();
  });

  it("still returns the saved payment link for a current draft", async () => {
    f.needsRestart.mockResolvedValue(false);
    render(await ClosePaymentPage({ searchParams: Promise.resolve({ game: f.draft.id }) }));
    expect(screen.getByRole("link", { name: en.worldPurchase.returnPayment }).getAttribute("href")).toBe(f.order.checkoutUrl);
  });

  it("reopens the saved order in a fresh document when PayPlus embedding is enabled", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    const url = f.order.checkoutUrl;
    f.order.checkoutUrl = "https://payments.payplus.co.il/fixture/session";
    try {
      f.needsRestart.mockResolvedValue(false);
      render(await ClosePaymentPage({ searchParams: Promise.resolve({ game: f.draft.id }) }));
      expect(screen.getByRole("link", { name: en.worldPurchase.returnPayment }).getAttribute("href"))
        .toBe("/checkout/pay?order=synthetic-order");
    } finally {
      f.order.checkoutUrl = url;
    }
  });
});
