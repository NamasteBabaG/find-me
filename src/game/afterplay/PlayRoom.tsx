"use client";
import { MapButton } from "./MapButton";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  layerInset,
  pictureLayers,
  type Activity,
  type Picture,
  type Shelf,
} from "@/domain/game/afterplay";
import { ActivityTiles } from "./ActivityTiles";
import type { AfterCopy } from "@/i18n/dictionaries/afterplay";
import type { ArtRect } from "@/domain/game/config";
import type { Locale } from "@/i18n/config";
import { MemoryGame } from "./MemoryGame";
import { PuzzleGame } from "./PuzzleGame";

export interface RoomProps {
  shelves: Shelf[];
  copy: AfterCopy;
  lang: Locale;
  onExit: () => void;
  onSound?: (cue: "tap" | "success" | "fanfare" | "twinkle") => void;
  onPaper: (kind: "boards" | "memory", shelves: Shelf[], turn: number) => void;
  allowPrint: boolean;
  initial?: "puzzle" | "memory";
}

export function Photo({
  board,
  crop,
  children,
  alt,
  loadingText,
  retryText,
}: {
  board: Picture;
  crop?: ArtRect;
  children?: ReactNode;
  alt: string;
  loadingText?: string;
  retryText?: string;
}) {
  const [broken, setBroken] = useState(false),
    [attempt, setAttempt] = useState(0);
  const cut = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(!loadingText);
  useEffect(() => {
    if (!loadingText || !cut.current) return;
    // The server-rendered board can already be in the browser cache at hydration.
    const images = Array.from(cut.current.querySelectorAll("img"));
    const loaded = new Set<HTMLImageElement>();
    const check = (img: HTMLImageElement) => {
      loaded.add(img);
      if (loaded.size === images.length) setReady(true);
    };
    const onLoad = (e: Event) => check(e.target as HTMLImageElement);
    for (const img of images) {
      if (!img.complete) img.addEventListener("load", onLoad);
      else if (img.naturalWidth) check(img);
      else setBroken(true);
    }
    return () => images.forEach((img) => img.removeEventListener("load", onLoad));
  }, [loadingText, board, attempt]);
  const rect = crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const layer = (behind: boolean) =>
    pictureLayers(board, behind).map((item) => (
      <img
        key={item.z + "-" + item.rect.x + "-" + item.rect.y}
        src={item.url}
        draggable={false}
        onError={() => setBroken(true)}
        alt=""
        style={{
          position: "absolute",
          clipPath: layerInset(item),
          left: item.rect.x * 100 + "%",
          top: item.rect.y * 100 + "%",
          width: item.rect.w * 100 + "%",
          height: item.rect.h * 100 + "%",
        }}
      />
    ));
  return (
    <div className="ap-picture" style={{ aspectRatio: String((board.width * rect.w) / (board.height * rect.h)) }}>
      {broken ? (
        <span role="alert">
          {alt}
          {retryText && (
            <button
              className="fm-btn fm-btn--kid fm-btn--secondary"
              type="button"
              onClick={() => {
                setReady(!loadingText);
                setBroken(false);
                setAttempt(attempt + 1);
              }}
            >
              {retryText}
            </button>
          )}
        </span>
      ) : (
        <>
          <div
            ref={cut}
            className="ap-cut"
            style={{
              visibility: ready ? "visible" : "hidden",
              width: 100 / rect.w + "%",
              height: 100 / rect.h + "%",
              left: (-100 * rect.x) / rect.w + "%",
              top: (-100 * rect.y) / rect.h + "%",
            }}
          >
            <img src={board.base} draggable={false} alt={board.title} onError={() => setBroken(true)} />
            {layer(true)}
            {board.front && <img src={board.front} alt="" onError={() => setBroken(true)} />}
            {layer(false)}
          </div>
          {ready ? children : <span role="status">{loadingText}</span>}
        </>
      )}
    </div>
  );
}

export function PlayRoom(props: RoomProps) {
  const { shelves, copy: t, onExit, onPaper, onSound: cue } = props;
  const [mode, setMode] = useState<"puzzle" | "memory" | "hub">(props.initial ?? "hub");
  const host = useRef<HTMLDivElement>(null);
  const world = shelves[0]!;
  function launch(which: Activity) {
    cue?.("tap");
    if (which === "boards") onPaper(which, shelves, 0);
    else setMode(which);
  }
  useEffect(() => {
    const node = host.current;
    if (node) {
      node.closest("dialog")?.scrollTo(0, 0);
      if (mode !== "hub") node.focus({ preventScroll: true });
    }
  }, [mode]);
  const images = [0, 4, 5].map((i) => world.boards[i]!.thumb);
  return (
    <div className="ap-room" ref={host} tabIndex={-1} data-activity-screen={mode}>
      {mode === "hub" ? (
        <div className="ap-home">
          <div className="ap-hub-title">
            <MapButton text={t.map} close={onExit} />
            <h1>{t.hub}</h1>
          </div>
          <ActivityTiles copy={t} pictures={images} screenOnly={!props.allowPrint} choose={launch} />
        </div>
      ) : (
        <>
          <div className="ap-inner-bar">
            <MapButton text={t.map} close={onExit} />
            <button className="fm-btn fm-btn--kid fm-btn--secondary" onClick={() => setMode("hub")}>
              {t.menu}
            </button>
          </div>
          {mode === "memory" ? <MemoryGame {...props} /> : <PuzzleGame {...props} />}
        </>
      )}
    </div>
  );
}
