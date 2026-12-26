import { patchHideId } from "./patch-hide-id";
import { QA_FLOWERS_SHA256, registeredPrimary } from "../../../content/detectives/spare-release";
import { KINGDOM_FALLBACK_PLACEMENT, KINGDOM_FALLBACK_PLACEMENT_SHA256 } from "../../../content/detectives/kingdom/fallback-placement-v1";
import { kingdomFallbackBoard } from "./kingdom-fallback-placement";
import type { LocalPatchBoard, LocalPatchHide } from "./local-patch-hides";
import { localPatchHideForVersion } from "./local-patch-family-hide";
import { localPatchBoardForVersion } from "./local-patch-catalog";

/** Apply the two known first-location overrides before validating any request pose. */
export function initialDetectivePlacement(hideId: string, primaryDigest?: string) {
  const authored = localPatchHideForVersion(hideId, 13);
  if (!authored) return null;
  if (primaryDigest === QA_FLOWERS_SHA256) {
    const { profile } = registeredPrimary(primaryDigest)!;
    if (hideId === profile.hideId) {
      if (profile.boardId !== authored.board.board || profile.targetId !== authored.hide.targetId) return null;
      const hide = { id: profile.hideId, targetId: profile.targetId, ...profile.replacement };
      const board = { ...authored.board, hides: authored.board.hides.map(h => h.id === hide.id ? hide : h) };
      return { board, hide };
    }
  }
  if (primaryDigest === KINGDOM_FALLBACK_PLACEMENT_SHA256 && hideId === KINGDOM_FALLBACK_PLACEMENT.hideId) {
    const board = kingdomFallbackBoard(authored.board);
    return { board, hide: board.hides.find(hide => hide.id === hideId)! };
  }
  return authored;
}

/** Both accounting authority and recovery use the catalog's exact pose, never
 * a second pose enum that can silently omit a valid child placement. */
export function interruptedLocalPatchImageRequest(key: string, primaryDigest?: string): { board: LocalPatchBoard; hide: LocalPatchHide; attempt: number; sceneVersion?: 13 } | null {
  const match = /^([^:]+):([^:]+):render:([12])$/.exec(key);
  if (!match) return null;
  const [, id, pose, n] = match;
  const parsed = patchHideId(id!);
  if (parsed?.version === 13) {
    const authored = initialDetectivePlacement(id!, primaryDigest);
    return authored && authored.hide.pose === pose ? { ...authored, attempt: Number(n), sceneVersion: 13 as const } : null;
  }
  if (parsed?.version !== 12) return null;
  const board = localPatchBoardForVersion(parsed.board, 12);
  const hide = board?.hides.find(h => h.id === id && h.pose === pose);
  return board && hide ? { board, hide, attempt: Number(n) } : null;
}

/** Shape checks only. Actual recovery must use the specific game's sealed release. */
export function registeredInterruptionKey(key: string) {
  return interruptedLocalPatchImageRequest(key) ?? interruptedLocalPatchImageRequest(key, QA_FLOWERS_SHA256) ??
    interruptedLocalPatchImageRequest(key, KINGDOM_FALLBACK_PLACEMENT_SHA256);
}
