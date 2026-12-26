import { describe, expect, it } from "vitest";
import { localPatchBoardsForVersion } from "../local-patch-catalog";
import { patchHideId, explorerHideOnBoard } from "../patch-hide-id";
import { boardReviewKey } from "../board-review-key";
import { interruptedLocalPatchImageRequest } from "../local-patch-image-request";
import { interruptedLocalPatchReviewRequest } from "../local-patch-review-request";
import { placementFiles } from "../../../../content/time-travel/v1/placement-files";
import explorers from "../../../../content/time-travel/v1/explorers.json";
import detectives from "../../../../content/time-travel/v1/detectives.json";

const fingerprint = "ab".repeat(32);
const key = (board: string) => "self-repair:board:" + board + ":" + fingerprint;

describe("independent recovery identifiers", () => {
  for (const version of [6,7,8,9,10,11,12,13]) {
    it("round trips every registered board and mission at v" + version, () => {
      const boards = localPatchBoardsForVersion(version);
      expect(boards.length).toBeGreaterThan(0);
      for (const { board, hides } of boards) {
        expect(boardReviewKey(key(board))).toEqual({ board, fingerprint });
        if (version === 12) expect(interruptedLocalPatchReviewRequest(key(board), fingerprint)?.board).toBe(board);
        for (const hide of hides) {
          expect(patchHideId(hide.id), hide.id).toMatchObject({ board, version: [8,9].includes(version) ? 7 : version });
          if (version >= 12) {
            for (const n of [1,2]) {
              const req = interruptedLocalPatchImageRequest(hide.id + ":" + hide.pose + ":render:" + n);
              expect(req?.hide.id).toBe(hide.id);
              expect(req?.attempt).toBe(n);
            }
          }
        }
      }
    });
  }
  for (const [pack, files] of [[explorers,placementFiles.explorers],[detectives,placementFiles.detectives]] as const) {
    it("recognizes every inactive primary and spare mission at v" + pack.sceneVersion, () => {
      expect(pack.boards).toHaveLength(9);
      for (const [i, { board, definition }] of pack.boards.entries()) {
        expect(boardReviewKey(key(board))).toEqual({board,fingerprint});
        for (const [slot,hide] of definition.hides.entries()) {
          expect(files.spares[i]!.records[slot]!.hideId).toBe(hide.id);
          expect(patchHideId(hide.id)).toEqual({ board, position:slot + 1, version:pack.sceneVersion });
          expect(explorerHideOnBoard(hide.id,board)).toBe(pack.sceneVersion === 12);
          expect(explorerHideOnBoard(hide.id,board.split("-")[0])).toBe(false);
        }
      }
    });
  }
  it("rejects partial, cross-family, altered and unregistered requests", () => {
    for(const id of ["-a-v12-1","time--one-v12-1","test-v12-4","test-explorers-hide-5","test-detectives-hide-1:x","x-v13-1","t-v12-1\n","a".repeat(81)+"-v12-1","x-v12-0"])
      expect(patchHideId(id),id).toBeNull();
    expect(interruptedLocalPatchImageRequest("unknown-name-explorers-hide-1:pose:render:1")).toBeNull();
    expect(interruptedLocalPatchReviewRequest(key("giza"),"a".repeat(64))).toBeNull();
    expect(boardReviewKey(key("wrong--board"))).toBeNull();
    expect(boardReviewKey(key("giza")+":extra")).toBeNull();
  });
});
