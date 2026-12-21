/**
 * fault-labels/v1 (21.12.2026): a fault row whose `check` names several checks.
 *
 * The judge is asked for one check per fault row, and the provider schema sends
 * no length limit. A paid Kingdom answer put four names in one row
 * ("childComplete, pictureWhole, neighborsIntact, severeSeam", 68 characters)
 * beside an explicit doubt. The 40-character label bound refused the whole
 * readable failure and the game stopped.
 *
 * Every reader of the same answer text reads a label the same way:
 * - A label of at most FAULT_LABEL_MAX characters is read exactly as before. Only
 *   labels that every earlier reader refused are read differently, so each
 *   saved answer that parsed still parses to the same result.
 * - A longer label is kept as written. An unknown label decides nothing by
 *   itself and stays a reason to look (unclassified), never a pass.
 * - When a longer label is entirely known check names, one more row per name is
 *   derived, with the same `where`. Rows are only ever added, never removed or
 *   renamed, so an answer with a fault is never clean and an "every fault is
 *   check X" rule never sees only X: the answer's own row is still there.
 * - The answer's own rows come first, longer labels before the others, so a
 *   later bounded re-reading that keeps the first rows keeps that row.
 */
export const FAULT_LABEL_MAX = 40;

/** The checks a structured quality verdict grades, in the question's order. */
export const QUALITY_FAULT_CHECKS = Object.freeze(["childPresent", "childOnlyOnce", "childComplete", "pictureWhole", "styleMatch",
  "scaleRight", "groundContact", "faceLikeness", "faceReadable", "severeSeam", "ageAppropriate", "lightingMatch", "neighborsIntact"] as const);

type Row = { check: string; where: string };
const SEPARATOR = /\s*(?:[,;/|&+]|\band\b)\s*|\s+/i;

/** The known check names a longer label lists, in order and once each; null when
 * the label is short enough to be read as written or names anything else. */
export function namedFaultChecks(label: string, known: readonly string[]): string[] | null {
  const text = label.trim();
  if (text.length <= FAULT_LABEL_MAX) return null;
  const words = text.split(SEPARATOR).filter(Boolean);
  if (!words.length || words.some(word => !known.includes(word))) return null;
  return [...new Set(words)];
}

const key = (row: Row) => JSON.stringify([row.check, row.where]);

/** The rows a reader decides: unchanged when no label is longer than the bound. */
export function withNamedFaultRows(rows: readonly Row[], known: readonly string[]): Row[] {
  const long = rows.filter(row => row.check.trim().length > FAULT_LABEL_MAX);
  if (!long.length) return [...rows];
  const seen = new Set(rows.map(key));
  const derived: Row[] = [];
  for (const row of long) for (const check of namedFaultChecks(row.check, known) ?? []) {
    const next = { check, where: row.where };
    if (!seen.has(key(next))) { seen.add(key(next)); derived.push(next); }
  }
  return [...long, ...rows.filter(row => !long.includes(row)), ...derived];
}

/** The answer's rows without the ones `withNamedFaultRows` derives, so a decided
 * verdict can be re-derived under the same row bound the answer was read with. */
export function withoutDerivedFaultRows<T extends Row>(rows: readonly T[], known: readonly string[]): T[] {
  const derived = new Set<string>();
  for (const row of rows) for (const check of namedFaultChecks(row.check, known) ?? []) derived.add(key({ check, where: row.where }));
  return derived.size ? rows.filter(row => !derived.has(key(row))) : [...rows];
}
