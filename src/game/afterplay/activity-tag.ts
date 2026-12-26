import type { Activity } from "@/domain/game/afterplay";

export function activityTag(activity: Activity, screenOnly = false) {
  if (activity === "pair") return "duo";
  if (activity === "hunt") return screenOnly ? "duo" : "paper";
  return screenOnly || activity === "quiz" ? "solo" : "both";
}
