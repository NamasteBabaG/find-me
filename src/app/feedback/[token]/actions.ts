"use server";

import { redirect } from "next/navigation";
import { getContainer } from "@/services/container";
import { feedbackInput } from "@/domain/feedback";
import { saveFeedback, unsubscribeFeedback } from "@/services/first-play-feedback.service";

export async function submitFeedback(token: string, form: FormData) {
  const parsed = feedbackInput.safeParse({
    likeness: form.get("likeness"), creation: form.get("creation") ?? undefined, difficulty: form.get("difficulty") ?? undefined,
    extras: form.get("extras") ?? undefined, more: form.get("more") ?? undefined,
    change: form.get("change") ?? "", contact: form.get("contact") === "on",
  });
  const saved = parsed.success && await saveFeedback(getContainer(), token, parsed.data);
  redirect(`/feedback/${encodeURIComponent(token)}?state=${saved ? "sent" : "invalid"}`);
}

export async function optOutOfFeedback(token: string) {
  const saved = await unsubscribeFeedback(getContainer(), token);
  redirect(`/feedback/${encodeURIComponent(token)}?state=${saved ? "unsubscribed" : "invalid"}`);
}
