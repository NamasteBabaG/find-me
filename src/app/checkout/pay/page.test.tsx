// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";
import { PAYPLUS_FRAME_RETURN_PATH } from "@/lib/payplus-frame";
import PayPlusCheckoutPage from "./page";
import { payPlusReturnDestination } from "./PayPlusFrame";

const f = vi.hoisted(() => ({
  readOrder: vi.fn(), resolveUser: vi.fn(), draftToken: vi.fn(), getI18n: vi.fn(),
  createCheckout: vi.fn(), needsRestart: vi.fn(), refundHeld: vi.fn(), purchaseAllowed: vi.fn(),
}));
vi.mock("@/lib/server/qa-access", () => ({ requireQaAccess: async () => {} }));
vi.mock("@/lib/server/session", () => ({ currentUser: f.resolveUser, draftTokenFromCookie: f.draftToken, isAdminEmail: () => false }));
vi.mock("@/i18n/server", () => ({ getI18n: f.getI18n }));
vi.mock("@/lib/purchasing", () => ({ purchaseAllowedFor: f.purchaseAllowed }));
vi.mock("@/services/container", () => ({ getContainer: () => ({
  db: { order: { findUnique: f.readOrder } }, payment: { id: "payplus", createCheckout: f.createCheckout },
}) }));
vi.mock("@/services/generation/image26-enrollment", () => ({ wizardDraftNeedsRestart: f.needsRestart }));
vi.mock("@/services/payment-charge-reconciliation.service", () => ({ payPlusDashboardRefundHeld: f.refundHeld }));
vi.mock("@/ui/Shell", () => ({ SiteHeader: () => <header /> }));

const savedUrl = "https://payments.payplus.co.il/fixture/one-saved-session";
const order = { id: "synthetic-order", userId: "owner", provider: "payplus", paymentStatus: "PENDING", checkoutUrl: savedUrl,
  amountAgorot: 2900, currency: "ILS", game: { id: "synthetic-game", deletedAt: null, ownerId: "owner",
    draftToken: "synthetic-cookie", status: "CHECKOUT_PENDING", styleVersion: "test", childProfile: { displayName: "Synthetic" } } };
const page = () => PayPlusCheckoutPage({ searchParams: Promise.resolve({ order: order.id }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ paid: false })));
  vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
  f.readOrder.mockResolvedValue(order);
  f.resolveUser.mockResolvedValue({ id: "owner" });
  f.draftToken.mockResolvedValue(null);
  f.getI18n.mockResolvedValue({ t: en, locale: "en" });
  f.needsRestart.mockResolvedValue(false);
  f.refundHeld.mockResolvedValue(false);
  f.purchaseAllowed.mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  expect(f.createCheckout).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the local PayPlus checkout page", () => {
  it("starts disabled and reads no order", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", undefined);
    await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    expect(f.readOrder).not.toHaveBeenCalled();
  });

  it.each([{ t: en, locale: "en" }, { t: he, locale: "he" }])("opens the stored session in the frame and as a full-window link in $locale", async ({ t, locale }) => {
    f.getI18n.mockResolvedValue({ t, locale });
    f.resolveUser.mockResolvedValue(null);
    f.draftToken.mockResolvedValue(order.game.draftToken);
    render(await page());
    const fallback = screen.getByRole("link", { name: t.create.checkout.hostedFullPage });
    const frame = screen.getByTitle(t.create.checkout.hostedFrameTitle);
    expect(frame.getAttribute("id")).toBe("pp_iframe");
    expect(frame.getAttribute("allow")).toBe("payment https://payments.payplus.co.il");
    expect(frame.hasAttribute("allowpaymentrequest")).toBe(true);
    expect(frame.getAttribute("src")).toBe(savedUrl);
    expect(fallback.getAttribute("href")).toBe(savedUrl);
    expect(fallback.getAttribute("target")).toBe("_top");
    expect(frame.compareDocumentPosition(fallback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(/29/)).toBeTruthy();
  });

  it("keeps the saved link private on a reload from another account", async () => {
    f.resolveUser.mockResolvedValue({ id: "other" });
    await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("returns the owner to preparation after a completed payment rather than showing a second pay form", async () => {
    f.readOrder.mockResolvedValue({ ...order, paymentStatus: "PAID" });
    await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("/creating/synthetic-game") });
  });

  it("opens payment management when the original draft is outdated or the order is held", async () => {
    f.needsRestart.mockResolvedValue(true);
    await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("/checkout/close?game=synthetic-game") });
    f.needsRestart.mockResolvedValue(false);
    f.refundHeld.mockResolvedValue(true);
    await expect(page()).rejects.toMatchObject({ digest: expect.stringContaining("/checkout/close?game=synthetic-game") });
  });
});

describe("the embedded return navigation", () => {
  const origin = "https://findme.example.invalid";
  const bridge = PAYPLUS_FRAME_RETURN_PATH;
  it.each([
    ["success", "/creating/synthetic-game"],
    ["draft-declined", "/checkout?draft=synthetic-game&declined=1"],
    ["world-cancelled", "/checkout?game=synthetic-game&cancelled=1"],
  ])("uses the already authorized game for %s", (outcome, expected) => {
    expect(payPlusReturnDestination(`${origin}${bridge}?outcome=${outcome}&game=another`, origin, order.game.id)).toBe(expected);
  });
  it("only reacts to the bridge on the checkout page's own origin", () => {
    expect(payPlusReturnDestination(`https://outside.invalid${bridge}?outcome=success`, origin, order.game.id)).toBeNull();
    expect(payPlusReturnDestination(`${origin}/other?outcome=success`, origin, order.game.id)).toBeNull();
    expect(payPlusReturnDestination(`${origin}${bridge}?outcome=refunded`, origin, order.game.id)).toBeNull();
  });
});
