import type { timeTravelPin, timeTravelPlacements } from "../../src/services/generation/time-travel-placement";

// A closed server catalog for a local build. No routing, request-supplied
// paths, enabled storefront world or additions to old purchase manifests.
type Family = ReturnType<typeof timeTravelPlacements>;
type Entry = { pin: ReturnType<typeof timeTravelPin>; family: Family; base: ReturnType<Family["project"]> };
let registered: readonly Entry[] = [];
export function registerLocalTimeline(entries: readonly Entry[]) {
  if (
    registered.length ||
    !localTimelineEnabled() ||
    entries.length !== 2 ||
    entries[0]?.pin.sceneVersion !== 12 ||
    entries[1]?.pin.sceneVersion !== 13
  )
    throw Error("TIMELINE: disabled or duplicate registration");
  registered = Object.freeze([...entries]);
}
function localTimelineEnabled() {
  return (
    typeof window === "undefined" &&
    (process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test") &&
    !process.env.VERCEL &&
    process.env.LOCAL_TIME_TRAVEL === "local-v1"
  );
}
export function timeEntry(version: number, board?: string) {
  if (!registered.length || !localTimelineEnabled()) return undefined;
  return registered.find(
    (entry) =>
      entry.pin.sceneVersion === version && (board === undefined || entry.family.boards.some((b) => b.board === board)),
  );
}
export const timeWorld = (slug: unknown): slug is "time-travel" =>
  slug === "time-travel" && !!timeEntry(12) && !!timeEntry(13);
export function timeSet(boards: readonly string[]) {
  const entry = timeEntry(12);
  return entry && boards.length === 9 && entry.family.boards.every((b) => boards.includes(b.board))
    ? entry.family.world
    : undefined;
}
