import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ webhook: vi.fn(), denied: vi.fn() }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: f.denied }));
vi.mock("@/services/container", () => ({ getContainer: () => ({}) }));
vi.mock("@/services/order.service", () => ({ handlePaymentWebhook: f.webhook }));
import { POST } from "./route";
import { webhookLogLine } from "@/lib/server/webhook-log";

// Synthetic references shaped like PayPlus's: a transaction uid, a page request uid, an order id and an amount.
const UID = "3f2c9a1e-77b0-4c1d-9e55-0a1b2c3d4e5f", SESSION = "page-req-7d41c0e2", ORDER = "ord_escp1x9q", AMOUNT = "39.90";
const delivery = () => new Request("https://findmeworlds.com/api/webhooks/payment", { method: "POST",
  headers: { "content-type": "application/json", hash: "synthetic-hash" },
  body: JSON.stringify({ transaction_type: "Charge", transaction: { uid: UID, payment_request_uid: SESSION, more_info: ORDER, amount: AMOUNT } }) });

beforeEach(() => { vi.clearAllMocks(); f.denied.mockResolvedValue(null); });

describe("payment webhook log line (2026-12-07)", () => {
  it("logs one line per delivery with the endpoint, status and short answer", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      for (const [status, body] of [[200, "ok"], [400, "checkout session mismatch"], [503, "checkout charge verification pending"], [200, "duplicate event ignored"]] as const) {
        info.mockClear(); f.webhook.mockResolvedValue({ status, body });
        const response = await POST(delivery());
        expect(response.status).toBe(status); expect(await response.text()).toBe(body);
        expect(info).toHaveBeenCalledTimes(1);
        expect(info).toHaveBeenCalledWith("[payment-webhook]", { endpoint: "/api/webhooks/payment", status, body });
      }
    } finally { info.mockRestore(); }
  });

  it("never logs a uid, checkout session, order id or amount, even when an answer quotes one", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      f.webhook.mockResolvedValue({ status: 200, body: `ignored: transaction ${UID} of ${AMOUNT} for ${ORDER} on ${SESSION} is not approved` });
      await POST(delivery());
      const logged = JSON.stringify(info.mock.calls);
      for (const secret of [UID, SESSION, ORDER, AMOUNT, "39", "page-req"]) expect(logged).not.toContain(secret);
      expect(info).toHaveBeenCalledWith("[payment-webhook]", { endpoint: "/api/webhooks/payment", status: 200, body: "ignored: transaction # of # for # on # is not approved" });
    } finally { info.mockRestore(); }
  });

  it("logs a delivery the access gate refuses, without reaching the payment service", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      f.denied.mockResolvedValue(new Response("denied", { status: 401 }));
      expect((await POST(delivery())).status).toBe(401);
      expect(f.webhook).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledWith("[payment-webhook]", { endpoint: "/api/webhooks/payment", status: 401, body: "denied by access gate" });
    } finally { info.mockRestore(); }
  });

  it("keeps the summary short", () => {
    expect(webhookLogLine("/x", 400, "rejected: " + "word ".repeat(40)).body.length).toBeLessThanOrEqual(80);
  });
});
