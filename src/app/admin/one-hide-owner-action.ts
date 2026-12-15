"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { parseOneHideCap } from "@/domain/generation/one-hide-owner-recovery";
import { requireAdmin } from "@/lib/server/require-admin";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { stageOneHideOwnerRecovery, type OneHideSelection } from "@/services/generation/one-hide-owner-recovery";

export async function authorizeOneHideOwnerRecovery(form: FormData): Promise<void> {
  await requireQaAccess();
  const actor = await requireAdmin();
  const get = (name: string) => {
    const values = form.getAll(name);
    return values.length === 1 && typeof values[0] === "string" ? values[0] : "";
  };
  const gameId = get("gameId");
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(gameId)) redirect("/admin/orders");
  const location = `/admin/orders/${encodeURIComponent(gameId)}`;
  const h = await headers(), origin = h.get("origin"), host = h.get("x-forwarded-host") ?? h.get("host");
  const source = URL.parse(origin ?? "");
  const sameOrigin = source?.protocol === "https:" && source.host === host && h.get("sec-fetch-site") !== "cross-site";
  if (!sameOrigin || get("confirm") !== "yes") redirect(location + "?oneHide=blocked");
  const mode = get("mode"), assetId = get("assetId"), reason = get("reason").trim(), cap = parseOneHideCap(get("cap"));
  const selection: OneHideSelection | null = mode === "saved" && /^ast_lp_[a-f0-9]{24}$/.test(assetId) && reason.length >= 10 && reason.length <= 500
    ? { mode, assetId, reason } : mode === "repair" && cap !== null ? { mode, capMicroUsd: cap } : null;
  if (!selection) redirect(location + "?oneHide=blocked");
  let queued = false;
  try {
    await stageOneHideOwnerRecovery(getContainer(), gameId, actor.id, selection);
    queued = true;
  } catch { /* The UI contains no customer content or provider receipts. */ }
  revalidatePath(location);
  redirect(location + (queued ? "?oneHide=queued" : "?oneHide=blocked"));
}
