import { expect, it } from "vitest";
import { paidPaintKey, paintSendKey, paintSendNumber } from "../parallel-paint-key";

it("keeps the canonical price ticket until cancellation and restricts every replacement to that exact paint", () => {
  const base = "synthetic-hide:standing:render:3";
  expect(paidPaintKey(base, {})).toBe(base);
  for (const n of [1, 2, 3, 10]) {
    const requestKey = paintSendKey(base, n);
    expect(paintSendNumber(base, requestKey)).toBe(n);
    const receipt = {parallelPaint:{hideId:"synthetic-hide",attempt:3,requestKey}};
    expect(paidPaintKey(base, receipt)).toBe(requestKey);
    expect(() => paidPaintKey("other-hide:standing:render:3",receipt)).toThrow();
    expect(() => paidPaintKey("synthetic-hide:standing:render:2",receipt)).toThrow();
  }
  for (const suffix of ["1","02","-2","3.5","2:send:3","9007199254740992"," 2","2x"])
    expect(paintSendNumber(base, base + ":send:" + suffix)).toBeNull();
});
