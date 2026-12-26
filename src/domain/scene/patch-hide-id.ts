/** Syntax only. Consumers still require the exact game, pinned catalog, pose
 * and purchase evidence. Versions 8 and 9 share the v7 id family. */
export function patchHideId(id: string) {
  if (typeof id !== "string" || id.length > 100) return null;
  const m = /^([a-z]+(?:-[a-z]+)*?)(?:-(v7|v10|v11|v12|explorers-hide|detectives-hide))?-([1-5])$/.exec(id);
  if (!m || m[1]!.length > 80 || /-(?:explorers|detectives)-hide$/.test(m[1]!)) return null;
  const board = m[1]!, position = Number(m[3]);
  const version = m[2] === "detectives-hide" ? 13 : m[2] === "explorers-hide" ? 12 : m[2] ? Number(m[2].slice(1)) : 6;
  if (version >= 10 && position > 3) return null;
  return { board, position, version };
}
export function explorerHideOnBoard(id: string, board: string | undefined) {
  const hide = patchHideId(id);
  return !!board && hide?.version === 12 && hide.board === board;
}
