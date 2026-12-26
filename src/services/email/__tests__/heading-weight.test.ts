import { expect, it } from "vitest";
import { magicLinkEmail } from "../templates";

// Seen on Windows, 2026-12-25: above 700 the Segoe UI fallback has no Hebrew, so the title alone fell to a serif face.
it.each(["he", "en"] as const)("keeps the title in the same face as the rest of the %s email", locale => {
  const { html } = magicLinkEmail({ to: "parent@example.invalid", link: "https://example.invalid", locale });
  const weights = [...html.matchAll(/font-weight:(\d+)/g)].map(match => Number(match[1]));
  expect(weights.length).toBeGreaterThan(0);
  expect(Math.max(...weights)).toBeLessThanOrEqual(700);
});
