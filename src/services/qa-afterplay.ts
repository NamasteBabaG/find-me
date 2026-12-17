import { DETECTIVE_SCENES } from "../../content/scenes";
import { findWorld } from "../../content/worlds";
import { composeGame, composeScene, composeWorld } from "@/domain/game/compose";
import { GameConfigSchema } from "@/domain/game/config";
import { QA_WIZARD_MOCK_STYLE } from "@/domain/generation/qa-wizard-mock";
import { applyQaDetectiveArt } from "./generation/qa-detective-art";
import type { Locale } from "@/i18n/config";
import { afterCopy } from "@/i18n/dictionaries/afterplay";

/** Fixed public artwork only. No account, order, issued grant, provider, or saved progress. */
export function qaAfterplay(locale: Locale, lastMissing = false) {
  const child = {
    name: afterCopy[locale].sample,
    avatarUrl: "/demo/maya-face.svg",
  };
  const world = composeWorld(findWorld("journey")!, child, locale);
  const scenes = world.nodes.map((node) => {
    const scene = DETECTIVE_SCENES.find((s) => s.slug === node.boardSlug)!;
    return {
      ...composeScene(
        scene,
        child,
        scene.targets.map((target) => ({
          targetId: target.id,
          sprite: {
            kind: "composed",
            faceUrl: child.avatarUrl,
            bodyTemplate: target.bodyTemplate,
          },
        })),
        locale,
      ),
      worldSlug: world.slug,
      playMode: "find-any" as const,
      appearancesPerBoard: 3 as const,
      findsRequiredToAdvance: 3 as const,
    };
  });
  const config = GameConfigSchema.parse(
    applyQaDetectiveArt(
      composeGame({
        gameId: "qa-public-afterplay",
        child,
        packageTier: "ONE_WORLD",
        styleVersion: QA_WIZARD_MOCK_STYLE,
        locale,
        worlds: [world],
        scenes,
        now: new Date(0),
      }),
    ),
  );
  const finds = scenes.flatMap((s) =>
    s.targets.map((t) => ({
      boardSlug: s.slug,
      targetId: t.id,
      variant: "A" as const,
    })),
  );
  if (lastMissing) finds.pop();
  return { config, finds, world };
}
