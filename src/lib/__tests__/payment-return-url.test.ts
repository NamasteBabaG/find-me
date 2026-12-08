import { describe, expect, it } from "vitest";
import { creationDraftHref } from "@/domain/creation-draft";
import { PAYMENT_RETURN_PREFIX, paymentReturnDestination, paymentReturnUrl } from "../payment-return-url";

const target = (url: string) => {
  const parsed = new URL(url);
  expect(parsed.pathname.startsWith(PAYMENT_RETURN_PREFIX)).toBe(true);
  expect(parsed.search).toBe("");
  return parsed.pathname.slice(PAYMENT_RETURN_PREFIX.length);
};
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

describe("payment-return-url/v1", () => {
  it("round-trips every page a payment returns to, on the app's own origin, with nothing in the query", () => {
    for (const page of ["/creating/game_1", "/checkout?game=game_1&cancelled=1", "/checkout?game=game_1&declined=1",
      `${creationDraftHref("checkout", "game_1")}&cancelled=1`, "/admin/orders/game_source"]) {
      const url = paymentReturnUrl(`https://findmeworlds.com${page}`);
      expect(new URL(url).origin).toBe("https://findmeworlds.com");
      expect(paymentReturnDestination(target(url))).toBe(page);
    }
  });

  it("only builds returns to the checkout destinations", () => {
    expect(() => paymentReturnUrl("https://findmeworlds.com/api/jobs/tick")).toThrow();
    expect(() => paymentReturnUrl(`https://findmeworlds.com${PAYMENT_RETURN_PREFIX}x`)).toThrow();
  });

  it("sends unknown destinations and unsupported parameters to the home page", () => {
    for (const forged of ["//evil.example/x", "https://evil.example/", "/\\evil.example", "/a/..//evil.example", "/api/jobs/tick",
      `${PAYMENT_RETURN_PREFIX}${b64("/creating/game_1")}`, "creating/game_1", "/x\u0000y",
      "/creating/game_1?email=parent%40example.invalid", "/checkout?draft=game_1&email=parent%40example.invalid",
      "/creating/game_1#anything", "/family?next=anything"]) {
      expect(paymentReturnDestination(b64(forged))).toBe("/");
    }
    for (const garbage of ["", "a b", "x".repeat(2049), "%2Fcreating", "../../etc"]) expect(paymentReturnDestination(garbage)).toBe("/");
  });
});
