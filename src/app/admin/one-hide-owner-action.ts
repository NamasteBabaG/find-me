"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isOneHideWorldCeiling, parseOneHideCap } from "@/domain/generation/one-hide-owner-recovery";
import { requireAdmin } from "@/lib/server/require-admin";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { stageOneHideOwnerRecovery, type OneHideDecision, type OneHideSelection } from "@/services/generation/one-hide-owner-recovery";

function readChoice(get: (name: string) => string): OneHideSelection | null {
  const mode = get("mode");
  if (mode === "saved") {
    const assetId = get("assetId"), reason = get("reason").trim();
    return /^ast_lp_[a-f0-9]{24}$/.test(assetId) && reason.length >= 10 && reason.length <= 500
      ? { mode, assetId, reason } : null;
  }
  const cap = parseOneHideCap(get("cap"));
  return mode === "repair" && cap !== null ? { mode, capMicroUsd: cap } : null;
}

function readDecisions(form: FormData, get: (name: string) => string): OneHideDecision[] | null {
  const ids = form.getAll("hideId");
  if (ids.length < 1 || ids.length > 2 || new Set(ids).size !== ids.length) return null;
  if (["mode", "assetId", "reason", "cap"].some(name => form.has(name))) return null;
  const decisions: OneHideDecision[] = [];
  for (const [index, hideId] of ids.entries()) {
    if (typeof hideId !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(hideId)) return null;
    const choice = readChoice(name => get(`${name}.${index}`));
    if (!choice) return null;
    decisions.push({ hideId, ...choice });
  }
  return decisions;
}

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
  const selection = form.has("hideId") ? readDecisions(form, get) : readChoice(get);
  const ceiling = parseOneHideCap(get("worldCeiling"));
  const worldCeiling = isOneHideWorldCeiling(ceiling) ? ceiling : undefined;
  if (!selection || (form.has("worldCeiling") && worldCeiling === undefined)) redirect(location + "?oneHide=blocked");
  let queued = false;
  try {
    await stageOneHideOwnerRecovery(getContainer(), gameId, actor.id, selection, worldCeiling);
    queued = true;
  } catch { /* The UI contains no customer content or provider receipts. */ }
  revalidatePath(location);
  redirect(location + (queued ? "?oneHide=queued" : "?oneHide=blocked"));
}
