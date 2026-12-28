/** A friend plays on the screen only. The family can also print every game. */
export function activityTag(screenOnly = false) {
  return screenOnly ? "solo" : "both";
}
