/** Parse the entire independent review key. A well-formed key is not
 * authorization: callers must still check the pinned catalog and binding. */
export function boardReviewKey(key: string) {
  if (typeof key !== "string" || key.length > 163) return null;
  const m = /^self-repair:board:([a-z]+(?:-[a-z]+)*):([0-9a-f]{64})$/.exec(key);
  return m && m[1]!.length <= 80 ? { board: m[1]!, fingerprint: m[2]! } : null;
}
