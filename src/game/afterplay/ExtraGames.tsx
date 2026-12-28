"use client";
import { lazy, Suspense, useCallback, useState } from "react";
import { GameMarks } from "./GameEmblem";
import { afterplay, type Access, type Activity } from "@/domain/game/afterplay";
import { gameWorlds, type GameConfig, type PlayWorld } from "@/domain/game/config";
import type { GameProgress } from "@/domain/game/progress";
import { afterGate } from "@/i18n/dictionaries/afterplay-gate";
import "./gate.css";

const GamesShelf = lazy(() => import("./GamesShelf"));
const ActivityDialog = lazy(() => import("./ActivityDialog"));

export function ExtraGames({
  config,
  world,
  progress,
  state,
  onPassport,
  onReplay,
  owner = false,
  samplePrint = false,
  openOnEntry = false,
}: {
  config: GameConfig;
  world: PlayWorld;
  progress: GameProgress;
  state: Access;
  onPassport: () => void;
  onReplay?: () => void;
  owner?: boolean;
  samplePrint?: boolean;
  openOnEntry?: boolean;
}) {
  const t = afterGate[config.locale];
  const [open, setOpen] = useState<Activity | "menu" | null>(openOnEntry ? "menu" : null);
  const close = useCallback(() => setOpen(null), []);
  const { shelf, completed } = state;
  const remaining = world.nodes.length - completed;
  return (
    <>
      {shelf ? (
        <Suspense fallback={<span role="status">{t.busy}</span>}>
          <GamesShelf
            locale={config.locale}
            choose={setOpen}
            onPassport={onPassport}
            onReplay={onReplay}
            screenOnly={!owner && !samplePrint}
            worldKey={config.gameId + ":" + world.slug}
          />
        </Suspense>
      ) : remaining > 0 ? (
        <div className="gstrip" role="status">
          <GameMarks />
          <span>
            <b>{t.waiting}</b>
            <small>{remaining === 1 ? t.lastBoard : t.leftBoards.replace("{count}", String(remaining))}</small>
          </span>
        </div>
      ) : (
        <p role="status">{t.fail}</p>
      )}
      {open && shelf && (
        <Suspense fallback={<span role="status">{t.busy}</span>}>
          <ActivityDialog
            start={open === "menu" ? undefined : open}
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
    </>
  );
}
