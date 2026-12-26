import { installLocalTimeTravel } from "../time-travel-bootstrap";
import { activeWorlds } from "../../../../content/worlds";
import { interruptedLocalPatchImageRequest } from "@/domain/scene/local-patch-image-request";
import { interruptedLocalPatchReviewRequest } from "@/domain/scene/local-patch-review-request";
import { localPatchBoardsForVersion, releasedPatchBoardsForVersion } from "@/domain/scene/local-patch-catalog";
import { timeEntry } from "../../../../content/time-travel/registry";
import { expect, it, afterEach, vi } from "vitest";
import { sourcePlacementSha256 as hash } from "@/domain/scene/source-placement-release";
type Level = "explorers" | "detectives";
function register(level: Level) {
  vi.stubEnv("LOCAL_TIME_TRAVEL", "local-v1");
  installLocalTimeTravel();
  return timeEntry(level === "explorers" ? 12 : 13)!;
}

afterEach(() => vi.unstubAllEnvs());
it("requires explicit local registration, keeps the storefront closed and preserves the two released catalogs", () => {
  vi.stubEnv("LOCAL_TIME_TRAVEL", undefined);
  expect(() => installLocalTimeTravel()).toThrow(/disabled/);
  const live = activeWorlds().map((w) => w.slug);
  const before = [12, 13].map((v) => hash(localPatchBoardsForVersion(v)));
  for (const level of ["explorers", "detectives"] as const) {
    const { pin, family } = register(level);
    const version = pin.sceneVersion,
      fp = hash("request");
    expect(family.world).toMatchObject({ active: false, purchasable: false });
    expect(activeWorlds().map((w) => w.slug)).toEqual(live);
    expect(hash(releasedPatchBoardsForVersion(version))).toBe(before[version - 12]);
    for (const board of family.boards) {
      const key = "self-repair:board:" + board.board + ":" + fp;
      expect(interruptedLocalPatchReviewRequest(key, fp, version)?.board).toBe(board.board);
      for (const hide of board.hides) {
        const req = interruptedLocalPatchImageRequest(hide.id + ":" + hide.pose + ":render:1");
        expect(req?.hide.id).toBe(hide.id);
      }
    }
  }
  vi.stubEnv("VERCEL", "1");
  expect(timeEntry(12)).toBeUndefined();
  expect(timeEntry(13)).toBeUndefined();
  expect([12, 13].map((v) => hash(localPatchBoardsForVersion(v)))).toEqual(before);
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("NODE_ENV", "production");
  expect(timeEntry(13)).toBeUndefined();
});
