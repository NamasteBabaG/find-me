import { afterEach, describe, expect, it, vi } from "vitest";
import { paymentReturnUrl } from "@/lib/payment-return-url";
import { PAYPLUS_FRAME_RETURN_PATH, PAYPLUS_FRAME_RETURN_SCRIPT } from "@/lib/payplus-frame";
import { GET, HEAD, POST } from "./route";

// The fields PayPlus attaches to a browser return, as production QA saw them (FM-PM-8, 2026-12-08). Every value is
// synthetic.
const DETAILS = { customer_name: "Synthetic Parent", email: "parent@example.invalid", identification_number: "000000018",
  four_digits: "9844", card_holder_name: "Synthetic Parent", page_request_uid: "page-req-1", transaction_uid: "trx-1", status_code: "000" };
const SENSITIVE = ["Synthetic", "example.invalid", "000000018", "9844", "trx-1"];

afterEach(() => vi.unstubAllEnvs());

const returnFor = (page: string) => new URL(paymentReturnUrl(`https://findmeworlds.com${page}`));
const ctx = (url: URL) => ({ params: Promise.resolve({ target: url.pathname.split("/").at(-1)! }) });

async function expectClean(res: Response, page: string) {
  expect(res.status).toBe(303);
  expect(res.headers.get("location")).toBe(page);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  const told = `${[...res.headers.entries()].map(([k, v]) => `${k}:${v}`).join("\n")}\n${await res.text()}`;
  for (const value of SENSITIVE) expect(told).not.toContain(value);
}

describe("payment-return-url/v1: the browser's way back from PayPlus", () => {
  it("drops the details PayPlus puts in the query, and sends a GET to the clean page", async () => {
    for (const page of ["/creating/game_1", "/checkout?game=game_1&declined=1", "/checkout?draft=game_1&cancelled=1"]) {
      const url = returnFor(page);
      for (const [key, value] of Object.entries(DETAILS)) url.searchParams.set(key, value);
      await expectClean(await GET(new Request(url), ctx(url)), page);
    }
  });

  it("drops the details PayPlus posts, without reading the body, and answers 303 so the browser follows with GET", async () => {
    const url = returnFor("/creating/game_1");
    const req = new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(DETAILS) });
    const read = vi.spyOn(req, "formData"), text = vi.spyOn(req, "text"), json = vi.spyOn(req, "json");
    await expectClean(await POST(req, ctx(url)), "/creating/game_1");
    expect(read).not.toHaveBeenCalled(); expect(text).not.toHaveBeenCalled(); expect(json).not.toHaveBeenCalled();
    expect(req.bodyUsed).toBe(false);
  });

  it("answers HEAD the same way, and sends a forged or broken target home", async () => {
    const url = returnFor("/creating/game_1");
    await expectClean(await HEAD(new Request(url, { method: "HEAD" }), ctx(url)), "/creating/game_1");
    const forged = new URL(`https://findmeworlds.com/api/payments/return/${Buffer.from("//evil.example/x").toString("base64url")}`);
    await expectClean(await GET(new Request(forged), ctx(forged)), "/");
    await expectClean(await GET(new Request(forged), { params: Promise.resolve({ target: "not base64!" }) }), "/");
  });

  it.each([
    ["/creating/game_1", "success"],
    ["/checkout?game=game_1&declined=1", "world-declined"],
    ["/checkout?game=game_1&cancelled=1", "world-cancelled"],
    ["/checkout?draft=game_1&declined=1", "draft-declined"],
    ["/checkout?draft=game_1&cancelled=1", "draft-cancelled"],
  ])("sends an embedded return to a bridge with only %s's outcome", async (page, outcome) => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    const url = returnFor(page);
    url.searchParams.set("email", DETAILS.email);
    const req = new Request(url, { method: "POST", headers: { "sec-fetch-dest": "iframe" }, body: new URLSearchParams(DETAILS) });
    const bridgePath = `${PAYPLUS_FRAME_RETURN_PATH}?outcome=${outcome}`;
    const response = await POST(req, ctx(url));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await response.text();
    expect(html).toBe(`<!doctype html><meta charset="utf-8"><script data-return="${bridgePath}">${PAYPLUS_FRAME_RETURN_SCRIPT}</script>`);
    for (const value of [...SENSITIVE, "game_1"]) expect(html).not.toContain(value);
    expect(req.bodyUsed).toBe(false);

    const bridgeUrl = new URL(bridgePath, url);
    const bridge = await GET(new Request(bridgeUrl, { headers: { "sec-fetch-dest": "iframe" } }), ctx(bridgeUrl));
    expect(bridge.status).toBe(200);
    expect(bridge.headers.get("cache-control")).toBe("no-store");
    expect(await bridge.text()).toBe("");

    const fullWindow = new Request(url, { headers: { "sec-fetch-dest": "document" } });
    await expectClean(await GET(fullWindow, ctx(url)), page);
  });

  it("leaves the v1 return intact with the setting absent, and disables the bridge", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", undefined);
    const url = returnFor("/creating/game_1");
    await expectClean(await GET(new Request(url, { headers: { "sec-fetch-dest": "iframe" } }), ctx(url)), "/creating/game_1");
    const bridgeUrl = new URL(`${PAYPLUS_FRAME_RETURN_PATH}?outcome=success`, url);
    expect((await GET(new Request(bridgeUrl, { headers: { "sec-fetch-dest": "iframe" } }), ctx(bridgeUrl))).status).toBe(404);
  });

  it("rejects any bridge outcome outside the fixed set", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    const url = new URL(`${PAYPLUS_FRAME_RETURN_PATH}?outcome=https://outside.invalid`, "https://findmeworlds.com");
    const bridge = await GET(new Request(url, { headers: { "sec-fetch-dest": "iframe" } }), ctx(url));
    expect(bridge.status).toBe(404);
    expect(await bridge.text()).toBe("");
  });

  it("serves the bridge only for a framed navigation", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    const url = new URL(`${PAYPLUS_FRAME_RETURN_PATH}?outcome=success`, "https://findmeworlds.com");
    expect((await GET(new Request(url), ctx(url))).status).toBe(404);
    expect((await POST(new Request(url, { method: "POST", headers: { "sec-fetch-dest": "iframe" } }), ctx(url))).status).toBe(404);
  });
});
