import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

it.each([["v1", "v3"], ["v3", "v1"], ["v2", "v3"], ["v3", "off"]])(
  "blocks the split Detective release at startup (%s, %s)", async (windows, spares) => {
    vi.stubEnv("DETECTIVES_WINDOW_RELEASE", windows);
    vi.stubEnv("LOCAL_PATCH_SPARE_SPOTS", spares);
    const { env } = await import("../env");
    expect(env).toThrow("must opt into v3 together");
  },
);
