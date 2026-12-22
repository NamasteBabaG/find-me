import { expect, it } from "vitest";
import { AUTHORED_BOARD_SPARES, pinnedBoardSpareSubset } from "../board-spare-release";

it("resolves the originally pinned board mappings even after the catalog adds more", () => {
  const [original, extra] = AUTHORED_BOARD_SPARES;
  expect(original).toBeDefined();
  expect(extra).toBeDefined();
  const pin = [original!.sha256];
  expect(pinnedBoardSpareSubset([original!], pin)).toEqual([original]);
  expect(pinnedBoardSpareSubset([extra!, original!], pin)).toEqual([original]);
  expect(() => pinnedBoardSpareSubset([extra!], pin)).toThrow("original authored record");
  expect(() => pinnedBoardSpareSubset([original!], [...pin, ...pin])).toThrow("duplicate");
});
