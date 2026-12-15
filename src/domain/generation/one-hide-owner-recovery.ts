import { selfRepairProgress } from "../scene/local-patch-progress";
import { LOCAL_PATCH_MAX_ATTEMPTS } from "../scene/local-patch-attempts";

type ReviewedRow = { status: string; assetId: string | null; judgeJson: string | null };

export const ONE_HIDE_WORLD_CEILINGS = [5_000_000, 6_000_000] as const;
/** This release publishes stored candidates and permits no new R4 provider purchases. */
export const ONE_HIDE_NEW_PAID_REPAIRS: boolean = false;
export type OneHideWorldCeiling = typeof ONE_HIDE_WORLD_CEILINGS[number];
export function isOneHideWorldCeiling(value: unknown): value is OneHideWorldCeiling {
  return value === ONE_HIDE_WORLD_CEILINGS[0] || value === ONE_HIDE_WORLD_CEILINGS[1];
}

export function selectFailedHides<T extends ReviewedRow>(rows: readonly T[]): T[] | null {
  if (rows.length !== 27) return null;
  const failed = rows.filter(row => row.status === "FAILED");
  if (failed.length < 1 || failed.length > 2) return null;
  return rows.every(row => {
    if (row.status === "FAILED") return true;
    if (row.status !== "GENERATED" || !row.assetId) return false;
    try {
      const receipt = JSON.parse(row.judgeJson ?? "null");
      return receipt?.reviewState === "board-review-complete" && receipt.qualityDisposition?.state === "acceptable";
    } catch { return false; }
  }) ? failed : null;
}

export function ownerRepairableHide(row: { status: string; attempts: number; judgeJson: string | null }, evidenceExhausted: boolean) {
  if (row.status !== "FAILED" || row.attempts < 1 || row.attempts > 3) return false;
  if (row.attempts === 3 || evidenceExhausted) return true;
  try {
    return selfRepairProgress(JSON.parse(row.judgeJson ?? "null")?.selfRepair, row.attempts).exhausted;
  } catch { return false; }
}

export function ownerRepairAttemptAllowed(attempt: number, usesSourceBodyBirth: boolean) {
  // Budget authorization cannot extend the from-birth geometry contract.
  return Number.isInteger(attempt) && attempt >= 2 && attempt <= (usesSourceBodyBirth ? LOCAL_PATCH_MAX_ATTEMPTS : 4);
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
