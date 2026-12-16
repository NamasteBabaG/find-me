import type { GameStatus } from "./order-state";

/**
 * The admin order list's status groups. One definition, read by the admin list and counts
 * (src/services/admin.service.ts) and by the owner's aggregate stats (src/services/internal-stats.service.ts),
 * so "generating" or "in QA" means the same thing on both screens.
 */
export type AdminFilter = "new" | "pending_payment" | "generating" | "qa" | "needs_photo" | "ready" | "failed" | "refunded" | "all";

export const ADMIN_FILTER_STATUSES: Record<AdminFilter, GameStatus[] | null> = {
  new: ["PAID"],
  pending_payment: ["CHECKOUT_PENDING", "PAYMENT_FAILED"],
  generating: ["AVATAR_GENERATING", "TARGETS_GENERATING", "SCENES_COMPOSING"],
  qa: ["QA_PENDING", "MANUAL_REVIEW", "NEEDS_REGENERATION"],
  needs_photo: ["NEEDS_NEW_PHOTO"],
  ready: ["APPROVED", "READY", "DELIVERED"],
  failed: ["GENERATION_FAILED"],
  refunded: ["REFUNDED", "CANCELLED"],
  all: null,
};
