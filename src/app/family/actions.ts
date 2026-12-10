"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentUser, setDraftCookie } from "@/lib/server/session";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { rotateFamilyDraftToResume } from "@/services/family.service";
import { discardFamilyDraft, removeEmptyFamilyChild } from "@/services/family-removal.service";
import { deleteGame } from "@/services/game.service";

export async function resumeFamilyDraft(form: FormData) {
  await requireQaAccess();
  const user = await currentUser();
  if (!user) redirect("/family");
  // FM-PM-13 A1: a fresh token for this browser; whoever held the old one loses the draft.
  const draft = await rotateFamilyDraftToResume(getContainer().db, user.id, String(form.get("gameId") ?? ""));
  if (!draft?.draftToken) redirect("/family");
  await setDraftCookie(draft.draftToken);
  redirect("/create");
}

/** An unfinished, unpaid adventure, thrown away from the family overview. */
export async function discardFamilyDraftAction(form: FormData) {
  await requireQaAccess();
  const user = await currentUser();
  if (!user) redirect("/family");
  const done = await discardFamilyDraft(getContainer(), user.id, String(form.get("gameId") ?? ""));
  revalidatePath("/family", "layout");
  redirect(`/family?deleted=${done ? "draft" : "failed"}`);
}

/** A child's adventure, deleted from that child's page: the parent stays on the page and sees the notice there. */
export async function deleteFamilyAdventureAction(form: FormData) {
  await requireQaAccess();
  const user = await currentUser();
  if (!user) redirect("/family");
  const childId = String(form.get("childId") ?? "");
  const done = await deleteGame(getContainer(), String(form.get("gameId") ?? ""), { type: "USER", id: user.id }, user.id);
  revalidatePath("/library");
  revalidatePath("/family", "layout");
  redirect(`${childId ? `/family/${encodeURIComponent(childId)}` : "/family"}?deleted=${done ? "adventure" : "failed"}`);
}

/** A child card with no adventures left, removed from the family area. */
export async function removeFamilyChildAction(form: FormData) {
  await requireQaAccess();
  const user = await currentUser();
  if (!user) redirect("/family");
  const childId = String(form.get("childId") ?? "");
  const done = await removeEmptyFamilyChild(getContainer(), user.id, childId);
  revalidatePath("/family", "layout");
  redirect(done ? "/family?deleted=child" : `/family/${encodeURIComponent(childId)}?deleted=failed`);
}
