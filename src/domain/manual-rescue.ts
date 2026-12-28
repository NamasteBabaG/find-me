/**
 * A person released a paid game that the engine would not have delivered on its own. Most admin buttons already leave
 * an ADMIN audit row; this record is for the rescues that leave none, above all a code release made for a stuck game.
 * Codes only: never a name, an address or free text.
 */
export const MANUAL_RESCUE_ACTION = "ops:manual-rescue";
export const MANUAL_RESCUE_VERSION = "manual-rescue/v1";

export const MANUAL_RESCUE_KINDS = ["code-release", "script", "settings", "provider"] as const;
export type ManualRescueKind = (typeof MANUAL_RESCUE_KINDS)[number];

export const MANUAL_RESCUE_REASONS = ["stuck", "provider-failure", "identity", "picture-quality", "budget", "delivery", "other"] as const;
export type ManualRescueReason = (typeof MANUAL_RESCUE_REASONS)[number];

export interface ManualRescue { kind: ManualRescueKind; reason: ManualRescueReason; commit: string | null }

/** The three fields as a form sends them, or null when any is not one of the known codes. A code release names its commit. */
export function parseManualRescue(input: { kind: string; reason: string; commit: string }): ManualRescue | null {
  const kind = MANUAL_RESCUE_KINDS.find(k => k === input.kind);
  const reason = MANUAL_RESCUE_REASONS.find(r => r === input.reason);
  const commit = input.commit.trim().toLowerCase();
  if (!kind || !reason || (commit && !/^[0-9a-f]{7,40}$/.test(commit)) || (kind === "code-release" && !commit)) return null;
  return { kind, reason, commit: commit || null };
}
