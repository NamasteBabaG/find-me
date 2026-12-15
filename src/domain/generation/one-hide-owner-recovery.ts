type ReviewedRow = { status: string; assetId: string | null; judgeJson: string | null };

export function selectExhaustedHide<T extends ReviewedRow>(rows: readonly T[]): T | null {
  if (rows.length !== 27) return null;
  const failed = rows.filter(row => row.status === "FAILED");
  if (failed.length !== 1) return null;
  return rows.every(row => {
    if (row === failed[0]) return true;
    if (row.status !== "GENERATED" || !row.assetId) return false;
    try {
      const receipt = JSON.parse(row.judgeJson ?? "null");
      return receipt?.reviewState === "board-review-complete" && receipt.qualityDisposition?.state === "acceptable";
    } catch { return false; }
  }) ? failed[0]! : null;
}

export function parseOneHideCap(value: string): number | null {
  if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(value)) return null;
  const [dollars, cents = ""] = value.split(".");
  const microUsd = (Number(dollars) * 100 + Number(cents.padEnd(2, "0"))) * 10_000;
  return microUsd > 0 ? microUsd : null;
}

export function oneHideRoom(audit: { held: boolean; committedMicroUsd: number; capMicroUsd: number },
  baseline: number, cap: number, newReserve: number): boolean {
  const committed = audit.committedMicroUsd;
  return !audit.held && committed >= baseline && newReserve >= 0
    && committed + newReserve <= Math.min(audit.capMicroUsd, baseline + cap);
}
