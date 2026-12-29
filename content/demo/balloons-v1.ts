import templates from "./balloons-v1-game.json";
import { GameConfigSchema, type GameConfig } from "../../src/domain/game/config";
import type { Locale } from "../../src/i18n/config";

/** The home page's one reviewed public example, built by scripts/build-balloon-demo.ts.
 * Parsed per call: naming the child for one visitor cannot change the next one's game. */
export function publicBalloonDemo(locale: Locale, name?: string): GameConfig {
  const config = GameConfigSchema.parse(templates[locale]);
  if (name) {
    config.child.name = name;
    for (const target of config.scenes[0]!.targets) target.mission = locale === "he" ? `מצאו את ${name}` : `Find ${name}`;
  }
  return config;
}
