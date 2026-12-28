import { describe, expect, it } from "vitest";
import { checkoutScreenReport, checkoutStepSeen } from "./checkout-steps";

describe("the checkout screen count", () => {
  it("separates tabs from presses, and keeps every reason apart", () => {
    expect(checkoutScreenReport([
      { kind: "opened" }, { kind: "opened" }, { kind: "opened" },
      { kind: "pressed", first: true, refused: "TERMS_REQUIRED" }, { kind: "pressed", first: false, refused: "EMAIL_TYPO" },
      { kind: "pressed", first: false, refused: "EMAIL_TYPO" }, { kind: "pressed", first: false, refused: null },
      { kind: "returned", outcome: "declined" }, { kind: "returned", outcome: "cancelled" },
    ])).toEqual({ opened: 3, pressedAtLeastOnce: 1, presses: 4, paymentPageOpened: 1, refused: 3,
      refusedByReason: { TERMS_REQUIRED: 1, EMAIL_TYPO: 2 }, returnedDeclined: 1, returnedCancelled: 1 });
  });
  it("takes only the three known words from a browser", () => {
    expect(checkoutStepSeen("opened")).toEqual({ kind: "opened" });
    expect(checkoutStepSeen("declined")).toEqual({ kind: "returned", outcome: "declined" });
    for (const other of ["pressed", "", null, "parent@example.invalid"]) expect(checkoutStepSeen(other)).toBeNull();
  });
});
