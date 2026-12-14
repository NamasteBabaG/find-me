import { z } from "zod";

export const feedbackChoices = {
  likeness: ["very", "somewhat", "no"],
  creation: ["easy", "ok", "hard"],
  difficulty: ["too_easy", "just_right", "too_hard"],
  extras: ["found", "skipped", "missed"],
  more: ["yes", "some", "no"],
} as const;

export const likenessInput = z.enum(feedbackChoices.likeness);
export const feedbackInput = z.object({
  likeness: likenessInput,
  creation: z.enum(feedbackChoices.creation).optional(),
  difficulty: z.enum(feedbackChoices.difficulty).optional(),
  extras: z.enum(feedbackChoices.extras).optional(),
  more: z.enum(feedbackChoices.more).optional(),
  change: z.string().trim().max(1000),
  contact: z.boolean(),
});

export type Likeness = z.infer<typeof likenessInput>;
export type FeedbackAnswers = z.infer<typeof feedbackInput>;

const israelClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Jerusalem", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});

export function firstPlayFeedbackWindow(now: Date): boolean {
  const [hour, minute] = israelClock.format(now).split(":").map(Number);
  const minuteOfDay = (hour ?? 0) * 60 + (minute ?? 0);
  return minuteOfDay >= 9 * 60 && minuteOfDay <= 20 * 60 + 30;
}

/** Link previews and scanners have no browser user-activation metadata. */
export function tappedFeedbackLink(request: Pick<Headers, "get">): boolean {
  return request.get("sec-fetch-user") === "?1" && request.get("sec-fetch-mode") === "navigate";
}
