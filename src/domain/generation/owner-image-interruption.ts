import { localPatchBoardForVersion } from "../scene/local-patch-catalog";
import { patchHideId } from "../scene/patch-hide-id";

/**
 * owner-image-interruption/v1: the answer to a second, spare or owner-requested painting was lost.
 *
 * Nothing is painted again because of it. The lost painting stays spent and its charge stays UNKNOWN and fully reserved,
 * but the world is no longer stopped by it: the hide goes on to its owner's question with the paintings it already has.
 * A lost FIRST painting keeps its own, older policies (local-patch-image-interruption/v1, kingdom-image-interruption/v1).
 */
export const OWNER_IMAGE_INTERRUPTION_POLICY = "owner-image-interruption/v1" as const;
/** Structural bound for one world. Each one spends real headroom, so the ledger ceiling binds long before it. */
export const OWNER_IMAGE_INTERRUPTION_LIMIT = 5;

/** Syntax and catalog only. The pose is the spare's own at a spare position, so the game's row and receipt prove the rest. */
export function laterPaintingKey(key: string) {
  const match = /^([^:]+):([a-z][a-z-]{0,60}):render:([2-5])$/.exec(key);
  const parsed = match && patchHideId(match[1]!);
  if (!match || !parsed || parsed.version !== 12 && parsed.version !== 13) return null;
  const hide = localPatchBoardForVersion(parsed.board, parsed.version)?.hides.find(h => h.id === match[1]);
  return hide ? { board: parsed.board, sceneVersion: parsed.version as 12 | 13, hideId: hide.id, pose: match[2]!, targetId: hide.targetId,
    attempt: Number(match[3]) } : null;
}

/** Any painting of a hide, first or later. Accounting readers must still authenticate the reservation. */
export const isPaintingKey = (key: string) => /:render:[1-5]$/.test(key);
