// No planner/fixture imports. This enumerator starts with a bit matrix, not a list of filtered options.
// Bit 4*i+j means logical target i has position j. Four permitted layouts are the 3-subsets of ABCD.
export function reference(mask: number, funding: number) {
  let minimum = Infinity;
  const permitted: string[] = [];
  for (let tuple = 0; tuple < 64; tuple++) {
    const indices = [Math.floor(tuple / 16), Math.floor(tuple / 4) % 4, tuple % 4];
    const cells = indices.map((j, i) => 4 * i + j);
    if (cells.some(c => !(mask & 2 ** c)) || new Set(indices).size < 3) continue;
    const price = cells.reduce((n, c) => n + 30_000 + 10_000 * (c % 3), 0);
    if (price > minimum) continue;
    if (price < minimum) permitted.length = 0;
    minimum = price;
    permitted.push(indices.map(j => 'ABCD'[j]).join(''));
  }
  if (!permitted.length) return { kind: 'NO_PATH', reason: 'PARIS_NO_COMPATIBLE_TRIPLE' };
  if (minimum > funding) return { kind: 'NO_PATH', reason: 'UNFUNDED_COMPLETE_PATH', minimum };
  return { kind: 'RUN', minimum, permitted, rejectOptional: funding < minimum + 20_000 };
}
