import { adventureFixture } from "../../adventure/__tests__/fixture";
import { GameConfigSchema } from "../config";
import { adoptFinds, emptyProgress } from "../progress";

/** Only synthetic geometry, asset references and progress. No dependency on deployed games. */
export function afterplayFixture(id = "sample-game", slug = "synthetic", version = 12) {
  const { config: template } = adventureFixture(3);
  const board = template.scenes[0]!;
  const scenes = Array.from({ length: 9 }, (_, i) => ({
    ...board,
    slug: slug + "-" + i,
    worldSlug: slug,
    version,
    art: { ...board.art, thumbnail: "/scenes/test/thumb.webp" },
    targets: board.targets.map((target, j) => ({
      ...target,
      sprite: { ...target.sprite, url: "/api/assets/example-" + i + "-" + j },
    })),
  }));
  const world = {
    slug,
    version,
    name: slug,
    intro: "Example",
    tagline: "Sample",
    map: { ...board.art, art: board.art.base },
    collectible: { ...board.collectible, piece: "Example" },
    completion: { title: "Finished", text: "Finished", icon: "star" },
    nodes: scenes.map((s, i) => ({
      boardSlug: s.slug,
      routeIndex: i + 1,
      x: 0.5,
      y: 0.5,
      markerScale: 1,
      labelAnchor: "top",
      travelStyle: "hop",
    })),
  };
  const config = GameConfigSchema.parse({ ...template, gameId: id, scenes, worlds: [world] });
  const finds = scenes.flatMap((s) =>
    s.targets.map((t) => ({
      boardSlug: s.slug,
      targetId: t.id,
      variant: "A" as const,
    })),
  );
  const { progress } = adoptFinds(emptyProgress(id), config, finds);
  return { config, world: config.worlds![0]!, progress, finds };
}
