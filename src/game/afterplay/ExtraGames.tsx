"use client";
import { lazy, Suspense, useCallback, useState } from "react";
import { afterplay } from "@/domain/game/afterplay";
import { gameWorlds, type GameConfig, type PlayWorld } from "@/domain/game/config";
import type { GameProgress } from "@/domain/game/progress";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import "./afterplay.css";

const ActivityDialog = lazy(() => import("./ActivityDialog"));

export function ExtraGames({
  config,
  world,
  progress,
  owner = false,
  samplePrint = false,
  openOnEntry = false,
}: {
  config: GameConfig;
  world: PlayWorld;
  progress: GameProgress;
  owner?: boolean;
  samplePrint?: boolean;
  openOnEntry?: boolean;
}) {
  const t = afterCopy[config.locale];
  const [open, setOpen] = useState(openOnEntry);
  const close = useCallback(() => setOpen(false), []);
  const state = afterplay(config, world, progress);
  if (!state) return null;
  const { shelf, completed } = state;
  const help = shelf ? t.ready : completed === world.nodes.length ? t.fail : t.gate;
  return (
    <section className="ap-gate" aria-label={t.extra}>
      <button type="button" disabled={!shelf} onClick={() => setOpen(true)} aria-describedby="ap-gate-info">
        <img width="36" height="36" src="/og/logo.png" alt="" />
        {t.extra}
      </button>
      <span id="ap-gate-info" role="status">
        <strong>
          {completed} {t.of} {world.nodes.length} {t.progress}
        </strong>{" "}
        {help}
      </span>
      {open && shelf && (
        <Suspense fallback={<span role="status">{t.busy}</span>}>
          <ActivityDialog
            current={shelf}
            samplePrint={samplePrint}
            ownerGameId={owner ? config.gameId : undefined}
            locale={config.locale}
            close={close}
            local={
              !owner
                ? []
                : gameWorlds(config).flatMap((w) => {
                    if (w.slug === world.slug) return [];
                    const local = afterplay(config, w, progress)?.shelf;
                    return local ? [local] : [];
                  })
            }
          />
        </Suspense>
      )}
    </section>
  );
}
