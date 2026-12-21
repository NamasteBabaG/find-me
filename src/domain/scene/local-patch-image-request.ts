import { QA_FLOWERS_SHA256, registeredPrimary } from "../../../content/detectives/spare-release";
import type { LocalPatchBoard, LocalPatchHide } from "./local-patch-hides";
import { localPatchHideForVersion } from "./local-patch-family-hide";
import { localPatchBoardForVersion } from "./local-patch-catalog";

/** Both accounting authority and recovery use the catalog's exact pose, never
 * a second pose enum that can silently omit a valid child placement. */
export function interruptedLocalPatchImageRequest(key: string, primaryDigest?: string): { board: LocalPatchBoard; hide: LocalPatchHide; attempt: number; sceneVersion?: 13 } | null {
  const match = /^([a-z]+)-v12-([123]):([^:]+):render:([12])$/.exec(key);
  if (!match) {
    const modern = /^([a-z0-9-]+):([^:]+):render:([12])$/.exec(key);
    const authored = modern ? localPatchHideForVersion(modern[1]!, 13) : null;
    if (authored && primaryDigest === QA_FLOWERS_SHA256) {
      const { profile } = registeredPrimary(primaryDigest)!;
      if (authored.hide.id === profile.hideId) {
        if (profile.boardId !== authored.board.board || profile.targetId !== authored.hide.targetId ||
          profile.replacement.pose !== modern![2]) return null;
        const hide = { id: profile.hideId, targetId: profile.targetId, ...profile.replacement };
        const board = { ...authored.board, hides: authored.board.hides.map(h => h.id === hide.id ? hide : h) };
        return { board, hide, attempt: Number(modern![3]), sceneVersion: 13 };
      }
    }
    return authored && authored.hide.pose === modern![2] ? { ...authored, attempt: Number(modern![3]), sceneVersion: 13 as const } : null;
  }
  const board = localPatchBoardForVersion(match[1]!, 12);
  const hide = board?.hides.find(h => h.id === `${match[1]}-v12-${match[2]}` && h.pose === match[3]);
  return board && hide ? { board, hide, attempt: Number(match[4]) } : null;
}

/** Shape checks only. Actual recovery must use the specific game's sealed release. */
export function registeredInterruptionKey(key: string) {
  return interruptedLocalPatchImageRequest(key) ?? interruptedLocalPatchImageRequest(key, QA_FLOWERS_SHA256);
}
