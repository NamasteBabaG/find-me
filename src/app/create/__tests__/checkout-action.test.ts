import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ limit: vi.fn(), checkout: vi.fn(), container: vi.fn(), user: vi.fn(), draft: { id: "draft" }, enabled: true, headers: new Headers(), cookies: new Map<string, { value: string }>(), counts: vi.fn(), count: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => f.headers, cookies: async () => f.cookies }));
vi.mock("@/lib/purchasing", async original => ({ ...await original<typeof import("@/lib/purchasing")>(), purchasingEnabled: () => f.enabled }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw Error(`REDIRECT:${url}`); } }));
vi.mock("@/lib/server/qa-access", () => ({ requireQaAccess: async () => {} }));
vi.mock("@/lib/server/session", () => ({ currentUser: f.user, draftTokenFromCookie: async () => "cookie", requestHeaders: async () => ({ "x-forwarded-for": "192.0.2.1, 192.0.2.2" }) }));
vi.mock("@/i18n/server", () => ({ getCurrency: async () => "ILS" }));
vi.mock("@/lib/server/rate-limit", () => ({ LIMITS: { checkout: { limit: 10, windowMs: 600000 } }, rateLimit: f.limit }));
vi.mock("@/services/container", () => ({ getContainer: f.container }));
vi.mock("@/lib/server/current-draft", () => ({ currentDraft: async () => f.draft }));
vi.mock("@/services/order.service", () => ({ startCheckout: f.checkout }));
vi.mock("@/lib/server/db-guard", () => ({ guardDb: (run: () => unknown) => run() }));
vi.mock("@/lib/server/checkout-steps", () => ({ countsCheckoutSteps: f.counts, countCheckoutStep: f.count }));
import { checkoutAction } from "../actions";
import { LEGAL_VERSION } from "@/domain/legal";
import { describeArrival } from "@/domain/acquisition";
import { ARRIVAL_COOKIE } from "@/infra/analytics/arrival";
beforeEach(() => {
  vi.clearAllMocks(); f.limit.mockReturnValue({ ok: true });
  f.enabled = true; f.counts.mockResolvedValue(true);
  f.user.mockResolvedValue({ id: "owner" });
  f.container.mockReturnValue({ payment: { id: "mock" }, db: { game: { findUnique: async () => ({ ...f.draft, status: "PACKAGE_SELECTED" }) } } });
  f.checkout.mockResolvedValue({ ok: true, checkoutUrl: "/checkout/synthetic" });
});
afterEach(() => vi.unstubAllEnvs());
describe("checkout server action rate gates", () => {
  it("prelaunch refuses before any checkout or draft lookup", async () => {
    f.enabled = false;
    expect(await checkoutAction(null, new FormData())).toMatchObject({ ok: false, code: "PURCHASING_CLOSED" });
    expect(f.container).not.toHaveBeenCalled(); expect(f.checkout).not.toHaveBeenCalled(); expect(f.user).not.toHaveBeenCalled();
  });
  it("rejects an IP flood before reading a draft or contacting a provider", async () => {
    f.limit.mockReturnValue({ ok: false });
    expect(await checkoutAction(null, new FormData())).toMatchObject({ ok: false, code: "TOO_MANY_REQUESTS" });
    expect(f.container).not.toHaveBeenCalled(); expect(f.checkout).not.toHaveBeenCalled();
  });
  it("also fences the draft independently of IP", async () => {
    f.limit.mockReturnValueOnce({ ok: true }).mockReturnValueOnce({ ok: false });
    expect(await checkoutAction(null, new FormData())).toMatchObject({ ok: false, code: "TOO_MANY_REQUESTS" });
    expect(f.limit).toHaveBeenLastCalledWith("checkout-draft:draft", 10, 600000); expect(f.checkout).not.toHaveBeenCalled();
  });
  it("preserves normal checkout", async () => {
    const form = new FormData(); form.set("legalAccepted", "1"); form.set("legalVersion", LEGAL_VERSION);
    await expect(checkoutAction(null, form)).rejects.toThrow("REDIRECT:/checkout/synthetic");
    expect(f.checkout).toHaveBeenCalledOnce();
    expect(f.limit).toHaveBeenNthCalledWith(1, "checkout:192.0.2.1", 10, 600000);
  });
  it.each(["on", undefined])("routes a saved PayPlus link with the embedded setting %s", async setting => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", setting);
    f.container.mockReturnValue({ payment: { id: "payplus" } });
    const checkoutUrl = "https://payments.payplus.co.il/fixture/checkout";
    f.checkout.mockResolvedValue({ ok: true, checkoutUrl, orderId: "synthetic-order" });
    const form = new FormData();
    form.set("legalAccepted", "1");
    form.set("legalVersion", LEGAL_VERSION);
    if (setting === "on") {
      expect(await checkoutAction(null, form)).toEqual({ ok: true, checkoutPage: "/checkout/pay?order=synthetic-order" });
    } else {
      await expect(checkoutAction(null, form)).rejects.toThrow(`REDIRECT:${checkoutUrl}`);
    }
    expect(f.checkout).toHaveBeenCalledOnce();
    // Both ways count as a press that opened the payment page (measurement report).
    expect(f.count.mock.calls).toEqual([[expect.objectContaining({ kind: "pressed", refused: null })]]);
  });
  it("reloads the authorized checkout route after a stale tab submits an outdated draft", async () => {
    f.checkout.mockResolvedValue({ ok: false, code: "DRAFT_OUTDATED" });
    const form = new FormData(); form.set("draftGameId", f.draft.id); form.set("legalAccepted", "1"); form.set("legalVersion", LEGAL_VERSION);
    await expect(checkoutAction(null, form)).rejects.toThrow("REDIRECT:/checkout?draft=draft");
    expect(f.checkout).toHaveBeenCalledOnce();
  });
  it("passes the address the parent confirmed after a typo offer to checkout, unchanged", async () => {
    const form = new FormData(); form.set("legalAccepted", "1"); form.set("legalVersion", LEGAL_VERSION);
    form.set("email", "parent@xmail.com"); form.set("keptEmail", "parent@xmail.com");
    await expect(checkoutAction(null, form)).rejects.toThrow("REDIRECT:/checkout/synthetic");
    expect(f.checkout).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ email: "parent@xmail.com", keptEmail: "parent@xmail.com" }));
  });
  it("sends the recorded arrival to checkout only while visit measurement is allowed", async () => {
    vi.stubEnv("APP_ENV", "production"); vi.stubEnv("VERCEL_ENV", "production");
    const arrival = describeArrival({ params: new URLSearchParams("utm_campaign=winter"), referrer: null, linked: true, now: new Date("2026-12-28T10:00:00Z") });
    f.headers = new Headers({ host: "findmeworlds.com", "x-vercel-ip-country": "IL" });
    f.cookies = new Map([[ARRIVAL_COOKIE, { value: JSON.stringify(arrival) }]]);
    const form = new FormData(); form.set("legalAccepted", "1"); form.set("legalVersion", LEGAL_VERSION);
    try {
      await expect(checkoutAction(null, form)).rejects.toThrow("REDIRECT:/checkout/synthetic");
      expect(f.checkout).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ acquisition: arrival }));
      f.headers.set("sec-gpc", "1");
      await expect(checkoutAction(null, form)).rejects.toThrow("REDIRECT:/checkout/synthetic");
      expect(f.checkout).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ acquisition: null }));
    } finally {
      vi.unstubAllEnvs(); f.headers = new Headers(); f.cookies = new Map();
    }
  });
  it.each(["missing", "stale"])("rejects %s terms acceptance before any payment", async kind => {
    const form = new FormData();
    if (kind === "stale") { form.set("legalAccepted", "1"); form.set("legalVersion", "previous"); }
    expect(await checkoutAction(null, form)).toMatchObject({ ok: false, code: "TERMS_REQUIRED" });
    expect(f.checkout).not.toHaveBeenCalled();
  });
  it("an expired parent session preserves the explicit world draft through login before reading or opening payment", async () => {
    f.user.mockResolvedValue(null);
    const form = new FormData(); form.set("gameId", "world-draft"); form.set("legalAccepted", "1"); form.set("legalVersion", LEGAL_VERSION);
    await expect(checkoutAction(null, form)).rejects.toThrow("REDIRECT:/family?next=%2Fcheckout%3Fgame%3Dworld-draft");
    expect(f.checkout).not.toHaveBeenCalled();
  });
});

describe("counting the presses of pay", () => {
  const agreed = (first = false) => {
    const form = new FormData(); form.set("legalAccepted", "1"); form.set("legalVersion", LEGAL_VERSION); form.set("email", "parent@example.invalid");
    if (first) form.set("firstPress", "1");
    return form;
  };
  it("counts an opened payment page, and a refusal with its code alone", async () => {
    await expect(checkoutAction(null, agreed(true))).rejects.toThrow("REDIRECT:/checkout/synthetic");
    f.checkout.mockResolvedValue({ ok: false, code: "EMAIL_TYPO", reason: "synthetic", params: { suggestion: "other@example.invalid" } });
    expect(await checkoutAction(null, agreed())).toMatchObject({ ok: false, code: "EMAIL_TYPO", params: { suggestion: "other@example.invalid" } });
    expect(await checkoutAction(null, new FormData())).toMatchObject({ code: "TERMS_REQUIRED" });
    expect(f.count.mock.calls).toEqual([[{ kind: "pressed", first: true, refused: null }], [{ kind: "pressed", first: false, refused: "EMAIL_TYPO" }],
      [{ kind: "pressed", first: false, refused: "TERMS_REQUIRED" }]]);
  });
  it("counts a press that sends the parent elsewhere, and one that fails", async () => {
    f.checkout.mockResolvedValue({ ok: false, code: "DRAFT_OUTDATED" });
    await expect(checkoutAction(null, agreed())).rejects.toThrow("REDIRECT:/checkout?draft=draft");
    f.checkout.mockRejectedValue(new Error("synthetic failure"));
    await expect(checkoutAction(null, agreed())).rejects.toThrow("synthetic failure");
    f.user.mockResolvedValue(null);
    const form = agreed(); form.set("gameId", "world-draft");
    await expect(checkoutAction(null, form)).rejects.toThrow("REDIRECT:/family");
    expect(f.count.mock.calls.map(([step]) => step.refused)).toEqual(["DRAFT_OUTDATED", "ERROR", "SIGN_IN_REQUIRED"]);
  });
  it("counts nothing after the opt-out, and a counting fault never costs a payment", async () => {
    f.counts.mockResolvedValueOnce(false);
    await expect(checkoutAction(null, agreed())).rejects.toThrow("REDIRECT:/checkout/synthetic");
    expect(f.count).not.toHaveBeenCalled();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    f.counts.mockRejectedValueOnce(new Error("synthetic"));
    await expect(checkoutAction(null, agreed())).rejects.toThrow("REDIRECT:/checkout/synthetic");
    warn.mockRestore();
  });
});
