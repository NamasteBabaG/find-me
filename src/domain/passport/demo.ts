import { publicBeachDemo } from "../../../content/demo/beach-v1";
import assets from "../../../content/demo/passport-v1-assets.json";
import { emptyAdventureProgress, recordAdventureEvent } from "../adventure/progress";
import { projectPassport, type PassportPageView, type PassportView } from "./passport";
import type { Locale } from "@/i18n/config";
import { getDict } from "@/i18n";

/** Use the approved fictional beach adventure for the homepage passport. */
export function demoPassport(locale: Locale): PassportView {
  const config = publicBeachDemo(locale), book = config.adventure!, board = book.boards[0]!, copy = getDict(locale).travelPassport;
  const visits = [
    { title: config.scenes[0]!.name, photo: "shells", discoveries: ["blue-fish", "anchor-bucket", "star-mould", "paper-boat", "compass"] },
    { title: copy.demoPlaces.sandcastle, photo: "sandcastle", discoveries: ["anchor-bucket", "star-mould"] },
    { title: copy.demoPlaces.library, photo: "library", discoveries: ["blue-fish", "compass", "seahorse"] },
    { title: copy.demoPlaces.trail, photo: "sandcastle-wide", discoveries: ["anchor-bucket", "star-mould", "paper-boat", "seahorse"] },
    { title: copy.demoPlaces.promenade, photo: "library-wide", discoveries: ["blue-fish", "paper-boat", "compass"] },
  ] satisfies Array<{ title: string; photo: keyof typeof assets.photos; discoveries: Array<keyof typeof assets.discoveries> }>;

  const pages = visits.map((visit, index): PassportPageView => {
    let progress = emptyAdventureProgress(config.gameId, book);
    for (const targetId of board.targetIds) {
      progress = recordAdventureEvent(progress, config.gameId, book, { kind: "target-found", boardSlug: board.boardSlug, targetId, variant: "A" }).progress;
    }
    for (const discoveryId of visit.discoveries) {
      progress = recordAdventureEvent(progress, config.gameId, book, { kind: "discovery-found", boardSlug: board.boardSlug, discoveryId }).progress;
    }
    const [world] = projectPassport(config, progress, {}, (_, kind, id) =>
      kind === "photo" ? assets.photos[visit.photo] : assets.discoveries[id as keyof typeof assets.discoveries]);
    return { ...world!.pages[0]!, id: `example-visit-${index + 1}`, title: visit.title };
  });
  for (let i = pages.length; i < 9; i++) {
    pages.push({
      id: `example-future-${i}`, title: copy.demoFuture, state: "locked", finds: 0,
      total: board.targetIds.length, stampIcon: "",
      discoveries: board.discoveries.map(d => ({ id: d.id, collected: false, rarity: d.rarity ?? "common" })),
    });
  }
  return { name: config.child.name, avatarUrl: config.child.avatarUrl, preparing: 0, worlds: [{ id: "example-seaside", title: copy.demoWorld, pages }] };
}
