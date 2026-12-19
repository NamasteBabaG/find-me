import { expect, it } from "vitest";
import { needsFreshPublicationTurn, retainedVerificationTimeout } from "../publication-window";

it("leaves a reserve for handoff and bounds lengthy evidence checks without requiring a full two-minute slot", () => {
  const now = 12_000;
  expect(retainedVerificationTimeout(undefined, now)).toBe(120_000);
  expect(retainedVerificationTimeout(now + 270_000, now)).toBe(120_000);
  expect(retainedVerificationTimeout(now + 90_000, now)).toBe(78_000);
  expect(retainedVerificationTimeout(now + 42_000, now)).toBe(30_000);
  expect(retainedVerificationTimeout(now + 41_999, now)).toBeNull();
  expect(retainedVerificationTimeout(now - 1, now)).toBeNull();
});

it("hands assembly to a fresh turn after a lengthy final review without starving the next turn", () => {
  expect(needsFreshPublicationTurn(170_000, true)).toBe(true);
  expect(needsFreshPublicationTurn(170_000, false)).toBe(false);
  expect(needsFreshPublicationTurn(180_000, true)).toBe(false);
});
