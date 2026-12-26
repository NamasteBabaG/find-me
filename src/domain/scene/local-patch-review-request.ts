import { boardReviewKey } from "./board-review-key";
import { localPatchBoardForVersion } from "./local-patch-catalog";

/** Only independently fingerprinted collection reviews qualify for automatic
 * interruption recovery. Historical grouped questions retain their own rules. */
export function interruptedLocalPatchReviewRequest(key: string, fingerprint: string, sceneVersion = 12) {
  const match = boardReviewKey(key);
  return match && match.fingerprint === fingerprint && (sceneVersion === 12 || sceneVersion === 13)
    ? localPatchBoardForVersion(match.board, sceneVersion) : null;
}
