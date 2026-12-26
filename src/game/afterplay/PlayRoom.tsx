"use client";
import { MapButton } from "./MapButton";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  layerInset,
  pictureLayers,
  type Activity,
  type Picture,
  type PictureSpot,
  type Shelf,
} from "@/domain/game/afterplay";
import { ActivityTiles } from "./ActivityTiles";
import { frame, questions, shuffleItems, type Question } from "@/domain/game/afterplay-rounds";
import type { AfterCopy } from "@/i18n/dictionaries/afterplay";
import type { ArtRect } from "@/domain/game/config";
import { MemoryGame } from "./MemoryGame";

export interface RoomProps {
  shelves: Shelf[];
  copy: AfterCopy;
  onExit: () => void;
  onSound?: (cue: "tap" | "success" | "fanfare" | "twinkle") => void;
  onPaper: (kind: "boards" | "hunt" | "memory", shelves: Shelf[], turn: number) => void;
  allowPrint: boolean;
  initial?: "quiz" | "pair" | "memory";
}

function Marker({ n, spot, active }: { n: number; spot: PictureSpot; active: boolean }) {
  const a = spot.area;
  return (
    <b
      className={active ? "ap-pin ap-hit" : "ap-pin"}
      style={{ left: (a.x + a.w / 2) * 100 + "%", top: (a.y + a.h / 2) * 100 + "%" }}
    >
      {n}
    </b>
  );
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
  const [mode, setMode] = useState<Activity | "hub">(props.initial ?? "hub");
  const [run, setRun] = useState<Question[]>([]),
    [index, setIndex] = useState(0);
  const [solo, setSolo] = useState<Picture | null>(null);
  const [passed, setPassed] = useState<"pick" | "pass" | "play">("pick");
  const [hints, setHints] = useState(0),
    [win, setWin] = useState(false),
    [easy, setEasy] = useState(false);
  const [miss, setMiss] = useState(-1),
    [over, setOver] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const lastSolved = useRef<{ number: number; at: number } | null>(null);
  const world = shelves[0]!,
    current = run[index],
    pair = mode === "pair";
  function clear() {
    setHints(0);
    setWin(false);
    setMiss(-1);
  }
  function menu(next: Activity | "hub") {
    clear();
    setRun([]);
    setIndex(0);
    setPassed("pick");
    setSolo(null);
    setOver(false);
    setMode(next);
  }
  function launch(which: Activity) {
    cue?.("tap");
    if (which === "boards" || which === "hunt") {
      onPaper(which, shelves, 0);
      return;
    }
    menu(which);
  }
  function select(b: Picture | null) {
    cue?.("tap");
    lastSolved.current = null;
    setSolo(b);
    setRun(questions(world.boards, b));
    setIndex(0);
    setOver(false);
    clear();
  }
  function secret(s: PictureSpot) {
    if (!solo) return;
    setRun([{ spot: s, board: solo, choices: shuffleItems(solo.spots) }]);
    setPassed("pass");
    cue?.("tap");
  }
  useEffect(() => {
    const node = host.current;
    if (node) {
      node.closest("dialog")?.scrollTo(0, 0);
      if (mode !== "hub") node.focus({ preventScroll: true });
    }
  }, [mode, index, passed, current, over]);
  const images = [0, 4, 2, 7, 5].map((i) => world.boards[i]!.thumb);
  function header() {
    if (mode === "hub") return null;
    return (
      <div className="ap-inner-bar">
        <MapButton text={t.map} close={onExit} />
        <button className="fm-btn fm-btn--kid fm-btn--secondary" onClick={() => menu("hub")}>
          {t.menu}
        </button>
        {current && (
          <button className="fm-btn fm-btn--kid fm-btn--secondary" onClick={() => menu(pair ? "pair" : "quiz")}>
            {t.places}
          </button>
        )}
      </div>
    );
  }
  function render() {
    if (mode === "hub")
      return (
        <div className="ap-home">
          <div className="ap-hub-title">
            <MapButton text={t.map} close={onExit} />
            <h1>{t.hub}</h1>
          </div>
          <ActivityTiles copy={t} pictures={images} screenOnly={!props.allowPrint} choose={launch} />
        </div>
      );
    if (mode === "memory") return <MemoryGame {...props} />;
    if (!current)
      return (
        <div className="ap-picker">
          <h2>{t.pick}</h2>
          <p>{pair ? t.pickTwo : t.pickText}</p>
          {!pair && (
            <button className="fm-btn fm-btn--kid ap-main ap-mix" onClick={() => select(null)}>
              {t.mixed}
            </button>
          )}
          <div className="ap-grid">
            {world.boards.map((b, i) => (
              <button
                className="fm-btn fm-btn--kid fm-btn--secondary"
                key={b.id}
                data-board={b.id}
                onClick={() => select(b)}
              >
                <img src={b.thumb} alt="" />
                <strong>{b.title}</strong>
                <small>{i + 1}</small>
              </button>
            ))}
          </div>
        </div>
      );
    const { board, spot } = current;
    if (pair && passed === "pick")
      return (
        <div className="ap-picker">
          <h2>{t.pickSecret}</h2>
          <p>{t.whisper}</p>
          <div className="ap-select">
            {board.spots.map((s, i) => (
              <button
                className="fm-btn fm-btn--kid fm-btn--secondary"
                aria-label={t.area + " " + (i + 1)}
                key={s.id}
                onClick={() => secret(s)}
              >
                <Photo board={board} crop={frame(board, s, 1.7)} alt={t.fail} loadingText={t.busy} />
              </button>
            ))}
          </div>
        </div>
      );
    if (pair && passed === "pass")
      return (
        <div className="ap-handoff">
          <img alt="" width="96" src="/og/logo.png" />
          <h2>{t.pass}</h2>
          <p>{t.ask}</p>
          <button
            className="fm-btn fm-btn--kid ap-main"
            onClick={() => {
              setPassed("play");
              cue?.("tap");
            }}
          >
            {t.seek}
          </button>
        </div>
      );
    if (over)
      return (
        <section className="ap-end">
          <h2>{t.finish}</h2>
          <div className="ap-select">
            {run.map(({ board, spot }) => (
              <div key={board.id + "-" + spot.id}>
                <Photo
                  board={board}
                  crop={frame(board, spot, 1.75)}
                  alt={t.fail}
                  loadingText={t.busy}
                  retryText={t.retry}
                />
                <strong>{board.title}</strong>
              </div>
            ))}
          </div>
          <button className="fm-btn fm-btn--kid ap-main" onClick={() => select(solo)}>
            {t.again}
          </button>
        </section>
      );
    const choices = current.choices.filter((s) => pair || !easy || s !== current.choices.find((o) => o !== spot));
    function answer(s: PictureSpot, i: number) {
      if (win) return;
      // The next question reuses the number buttons. Ignore a second tap on the
      // same number without delaying the new question or blocking other answers.
      const last = lastSolved.current;
      if (!pair && last?.number === i && performance.now() - last.at < 320) return;
      lastSolved.current = null;
      if (s === spot) {
        cue?.(index + 1 === run.length ? "fanfare" : "success");
        if (pair) {
          setWin(true);
          return;
        }
        lastSolved.current = { number: i, at: performance.now() };
        clear();
        if (index + 1 === run.length) setOver(true);
        else setIndex(index + 1);
      } else {
        setMiss(i);
        setHints((n) => Math.min(n + 1, 2));
        cue?.("twinkle");
      }
    }
    const qTitle = pair ? t.find : t.where;
    return (
      <div className="ap-trial">
        <h2>{win ? t.nice : qTitle}</h2>
        <p aria-live="polite" aria-atomic="true">
          {board.title}
          {!pair && (
            <>
              {" "}
              · {t.q} {index + 1} {t.of} {run.length}
            </>
          )}
        </p>
        <div className={"ap-round" + (pair && !win ? " ap-secret" : "")}>
          {(!pair || win) && (
            <div className="ap-snap">
              <Photo
                key={board.id}
                loadingText={t.busy}
                retryText={t.retry}
                board={board}
                crop={frame(board, spot, win ? 2.15 : hints === 2 ? 3.7 : hints === 1 ? 2.45 : easy ? 2.1 : 1.46)}
                alt={t.fail}
              />
            </div>
          )}
          <div className="ap-plate">
            <Photo key={board.id} board={board} alt={t.fail} loadingText={t.busy} retryText={t.retry}>
              {choices.map((s, i) => (
                <Marker key={s.id} n={i + 1} spot={s} active={win && s === spot} />
              ))}
            </Photo>
          </div>
        </div>
        <p aria-live="polite" className="ap-prompt">
          {win ? t.nice : hints ? (hints === 2 && spot.clue ? spot.clue : pair ? t.warmer : t.wide) : t.help}
        </p>
        {win ? (
          <button
            className="fm-btn fm-btn--kid ap-main"
            onClick={() => {
              setPassed("pick");
              select(solo);
            }}
          >
            {t.switch}
          </button>
        ) : (
          <>
            <div className="ap-actions ap-answers">
              {choices.map((s, i) => (
                <button
                  key={s.id}
                  aria-label={t.area + " " + (i + 1)}
                  className={"fm-btn fm-btn--kid fm-btn--secondary " + (miss === i ? "ap-soft" : "")}
                  onClick={() => answer(s, i)}
                >
                  {i + 1}
                </button>
              ))}
            </div>
            <div className="ap-actions">
              <button
                className="fm-btn fm-btn--kid fm-btn--secondary"
                onClick={() => setHints((n) => Math.min(n + 1, 2))}
                disabled={hints === 2}
              >
                {t.hint}
              </button>
              {!pair && (
                <button
                  className="fm-btn fm-btn--kid fm-btn--secondary"
                  onClick={() => {
                    setEasy(!easy);
                    clear();
                  }}
                >
                  {easy ? t.hard : t.easy}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="ap-room" ref={host} tabIndex={-1} data-activity-screen={mode}>
      {header()}
      {render()}
    </div>
  );
}
