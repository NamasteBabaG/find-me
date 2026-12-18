import { describe, expect, it } from "vitest";
import { qaAfterplay } from "../qa-afterplay";
import { afterplay } from "@/domain/game/afterplay";
import { adoptFinds, emptyProgress } from "@/domain/game/progress";
import { guestWorldConfig } from "@/domain/guest-sharing";

describe("public QA fixture", () => {
  it.each(["he", "en"] as const)(
    "plays the real nine-board route in %s without account data",
    (locale) => {
      for (const before of [true, false]) {
        const { config, finds, world } = qaAfterplay(locale, before);
        expect(JSON.stringify(config)).not.toContain("/api/");
        expect(finds).toHaveLength(before ? 26 : 27);
        const progress = adoptFinds(
          emptyProgress(config.gameId),
          config,
          finds,
        ).progress;
        for (const play of [config, guestWorldConfig(config, world.slug)]) {
          const access = afterplay(play, world, progress);
          expect(access?.completed).toBe(before ? 8 : 9);
          if (before) expect(access?.shelf).toBeNull();
          else
            expect(
              access?.shelf?.boards
                .flatMap((b) => b.spots)
                .filter((s) =>
                  s.layer?.url.startsWith("/demo/qa-detectives-v1/"),
                ),
            ).toHaveLength(27);
        }
      }
    },
  );
});
