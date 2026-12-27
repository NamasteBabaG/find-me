import { configDefaults, defineConfig } from "vitest/config";
import base from "./vitest.config.ts";
import { extended, fullOnly } from "./scripts/ci-test-tiers.mjs";

// Explicit config only. Local npm run check still collects the entire suite.
const tier = process.env.FM_CI_TIER;
const group = extended.find((_, index) => tier === "extended-" + (index + 1));
if (!group && tier !== "core") throw Error("Unknown CI test tier");
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    ...(group ? { include: group } : { exclude: [...(base.test.exclude ?? configDefaults.exclude), ...fullOnly] }),
  },
});
