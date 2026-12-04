import { allWorlds } from "../../../content/worlds";
import { findScene } from "../../../content/scenes";
import { boardPresentation } from "../../../content/home/board-presentation";
import { isOfferedWorld } from "@/domain/offering";
import { boardSlugs } from "@/domain/world";
import { pick, type Locale } from "@/i18n/config";
import { getDict } from "@/i18n";
import type { CarouselWorld } from "./WorldsCarousel";

/** The homepage previews the approved offering. Buyability still comes from
 * the creation catalogue, and the client only receives destination names. */
export function carouselWorlds(locale: Locale, owned: readonly string[] = [], offer: { available: readonly string[] } = { available: [] }): CarouselWorld[] {
  const taglines = getDict(locale).home.worlds.taglines;
  return allWorlds().filter(world => isOfferedWorld(world.slug)).map(world => ({
    slug: world.slug,
    name: pick(world.name, locale),
    tagline: taglines[world.slug as keyof typeof taglines] ?? pick(world.tagline, locale),
    owned: owned.includes(world.slug),
    available: offer.available.includes(world.slug),
    palette: world.map.palette,
    tiles: boardSlugs(world).map((slug) => {
      const scene = findScene(slug);
      const presentation = boardPresentation(slug);
      return {
        key: slug,
        label: presentation ? pick(presentation.name, locale) : scene ? pick(scene.name, locale) : slug,
      };
    }),
  }));
}
