import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it("accepts both v3 settings together with receipt and parent delay delivery disabled by default", async () => {
  vi.stubEnv("DETECTIVES_WINDOW_RELEASE", "v3");
  vi.stubEnv("LOCAL_PATCH_SPARE_SPOTS", "v3");
  vi.stubEnv("GENERATION_PARENT_DELAY_EMAIL", undefined);
  vi.stubEnv("PAYMENT_RECEIPT_EMAIL", undefined);
  const { env } = await import("../env");
  expect(env()).toMatchObject({
    DETECTIVES_WINDOW_RELEASE: "v3",
    LOCAL_PATCH_SPARE_SPOTS: "v3",
    GENERATION_PARENT_DELAY_EMAIL: "off",
    PAYMENT_RECEIPT_EMAIL: "off",
  });
});

it.each([["v1", "v3"], ["v3", "v1"], ["v2", "v3"], ["v3", "off"]])(
  "blocks the split Detective release at startup (%s, %s)", async (windows, spares) => {
    vi.stubEnv("DETECTIVES_WINDOW_RELEASE", windows);
    vi.stubEnv("LOCAL_PATCH_SPARE_SPOTS", spares);
    const { env } = await import("../env");
    expect(env).toThrow("must opt into v3 together");
  },
);
