import { describe, expect, it } from "vitest";
import {
  CROP26, FACE_IDENTITY26, IDENTITY26, IMAGE26, identity26Route, kingdomRelease26,
  type Family26Scope, type Image26Scope, type Selection26,
} from "../planner/image26";

const synthetic: Image26Scope = Object.freeze({ source: "synthetic", trial: "authorized-copy", worldId: "world-1", epoch: 3,
  world: "journey", level: "detectives", version: 13, verified: true, permitted: true, modelAvailable: true,
  identityPin: IDENTITY26.version, identityModel: IMAGE26, artworkPin: IMAGE26, atlas: "a".repeat(64),
  catalog: "c".repeat(64), prior: null });
const face = Object.freeze({ x: .2, y: .1, w: .4, h: .5 });
const family: Family26Scope = Object.freeze({ ...synthetic, source: "family", trial: "production",
  identityPin: FACE_IDENTITY26.version, face });
const selection: Selection26 = Object.freeze({ worldId: "world-1", epoch: 3, sourceSha256: "d".repeat(64),
  normalizedSha256: "e".repeat(64), x: .1, y: .1, w: .5, h: .5, ageYears: 7, safety: "pass", faces: 1,
  completeFace: true, grantVersion: "grant-1", project: "proj-1" });
const prior = Object.freeze({ approved: true, owner: "world-1", fingerprint: "f".repeat(64), originalModel: IMAGE26, reachable: true });

describe("identity26Route for a production family source", () => {
  it.each([["journey", "explorers", 12], ["journey", "detectives", 13], ["kingdom", "explorers", 12],
    ["kingdom", "detectives", 13]] as const)("creates a face-crop sheet in %s / %s", (world, level, version) => {
    expect(identity26Route({ ...family, world, level, version, kingdomRelease: kingdomRelease26(world, level) })).toBe("CREATE");
  });

  it("reuses an approved sheet only under the face-crop pin", () => {
    expect(identity26Route({ ...family, prior })).toBe("REUSE");
    expect(identity26Route({ ...family, prior: { ...prior, owner: "elsewhere" } })).toBe("FAULT");
    expect(identity26Route({ ...family, identityPin: IDENTITY26.version, face: undefined, prior })).toBe("STOP");
  });

  it("stops production with the full source or the CROP26 contract", () => {
    expect(identity26Route({ ...family, identityPin: IDENTITY26.version, face: undefined })).toBe("STOP");
    expect(identity26Route({ ...family, identityPin: CROP26.version, face: undefined, selection })).toBe("STOP");
    expect(identity26Route({ ...family, selection })).toBe("STOP");
    // The same CROP26 and full-source scopes still create on the synthetic trial.
    expect(identity26Route(synthetic)).toBe("CREATE");
    expect(identity26Route({ ...synthetic, identityPin: CROP26.version, selection })).toBe("CREATE");
  });

  it("stops a mixed or unknown source/trial pair", () => {
    expect(identity26Route({ ...family, trial: "authorized-copy" } as unknown as Family26Scope)).toBe("STOP");
    expect(identity26Route({ ...synthetic, trial: "production" } as unknown as Image26Scope)).toBe("STOP");
    expect(identity26Route({ ...family, source: "other" } as unknown as Family26Scope)).toBe("STOP");
  });

  it.each([{ verified: false }, { permitted: false }, { modelAvailable: false }, { face: undefined },
    { face: { x: 0, y: 0, w: 1, h: 1 } }, { version: 12 }, { identityModel: "gpt-image-2" }, { artworkPin: "gpt-image-2" },
    { atlas: "short" }, { world: "kingdom" as const }])("keeps every other check for production %j", patch => {
    expect(identity26Route({ ...family, ...patch })).toBe("STOP");
  });

  it("leaves the synthetic face-crop route as it was", () => {
    expect(identity26Route({ ...synthetic, identityPin: FACE_IDENTITY26.version, face })).toBe("CREATE");
    expect(identity26Route({ ...synthetic, identityPin: FACE_IDENTITY26.version, face, selection })).toBe("STOP");
  });
});
