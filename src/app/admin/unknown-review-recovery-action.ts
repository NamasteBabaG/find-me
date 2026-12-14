"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/server/require-admin";
import { getContainer } from "@/services/container";
import { applyUnknownReviewRecovery } from "@/services/generation/unknown-review-recovery";

export async function applyUnknownReviewRecoveryAction(form: FormData): Promise<void> {
  const admin = await requireAdmin();
  const gameId = form.get("gameId");
  if (typeof gameId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(gameId)) redirect("/admin/orders");
  const destination = `/admin/orders/${encodeURIComponent(gameId)}`;
  const planSha256 = form.get("planSha256");
  const h = await headers();
  const origin = URL.parse(h.get("origin") ?? "");
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (origin?.protocol !== "https:" || origin.host !== host || h.get("sec-fetch-site") === "cross-site"
    || form.getAll("gameId").length !== 1 || typeof planSha256 !== "string" || !/^[a-f0-9]{64}$/.test(planSha256)
    || form.getAll("planSha256").length !== 1 || form.getAll("confirm").length !== 1 || form.get("confirm") !== "on") {
    redirect(`${destination}?unknownReviewRecovery=blocked`);
  }
  let authorized = false;
  try {
    await applyUnknownReviewRecovery(getContainer(), { gameId, operatorId: admin.id, expectedPlanSha256: planSha256 });
    authorized = true;
  } catch { /* The page surfaces a safe status without provider or customer details. */ }
  revalidatePath(destination);
  revalidatePath("/admin/orders");
  redirect(`${destination}?unknownReviewRecovery=${authorized ? "authorized" : "blocked"}`);
}
