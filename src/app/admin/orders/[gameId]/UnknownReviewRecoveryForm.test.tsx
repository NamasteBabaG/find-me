import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";

const f = vi.hoisted(() => ({ locale: "he", plan: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: f.locale === "he" ? he : en }) }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ synthetic: true }) }));
vi.mock("@/services/generation/unknown-review-recovery", () => ({ planUnknownReviewRecovery: f.plan }));
vi.mock("../../unknown-review-recovery-action", () => ({ applyUnknownReviewRecoveryAction: async () => {} }));

import { UnknownReviewRecoveryForm } from "./UnknownReviewRecoveryForm";

beforeEach(() => {
  f.plan.mockReset().mockResolvedValue({
    planSha256: "a".repeat(64),
    reserveMicroUsd: 184_250,
    committedMicroUsd: 3_120_740,
    remainingMicroUsd: 2_879_260,
    capMicroUsd: 6_000_000,
  });
});

it.each(["he", "en"])("shows the current budget and exact reserve before confirmation in %s", async (locale) => {
  f.locale = locale;
  const copy = (locale === "he" ? he : en).adminUnknownReviewRecovery;
  const html = renderToStaticMarkup(await UnknownReviewRecoveryForm({ gameId: "synthetic-game" }));
  expect(html).toContain(copy.confirm);
  expect(html).toContain(copy.cap);
  expect(html).toContain(copy.remaining);
  for (const amount of ["$0.18425", "$3.12074", "$2.87926", "$6.00"]) expect(html).toContain(amount);
  expect(html).toContain('name="planSha256"');
  expect(html).toContain('required=""');
});

it("shows no approval form if the current hold is ineligible", async () => {
  f.plan.mockRejectedValue(new Error("ineligible hold"));
  expect(await UnknownReviewRecoveryForm({ gameId: "synthetic-game" })).toBeNull();
});
