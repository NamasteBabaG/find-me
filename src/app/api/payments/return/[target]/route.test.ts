import { describe, expect, it, vi } from "vitest";
import { paymentReturnUrl } from "@/lib/payment-return-url";
import { GET, HEAD, POST } from "./route";

// The fields PayPlus attaches to a browser return, as production QA saw them (FM-PM-8, 2026-12-08). Every value is
// synthetic.
const DETAILS = { customer_name: "Synthetic Parent", email: "parent@example.invalid", identification_number: "000000018",
  four_digits: "9844", card_holder_name: "Synthetic Parent", page_request_uid: "page-req-1", transaction_uid: "trx-1", status_code: "000" };
const SENSITIVE = ["Synthetic", "example.invalid", "000000018", "9844", "trx-1"];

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
});
