"use client";

import { Icon } from "@/ui/Icon";
import { MapButton } from "./MapButton";
import { BoardPicker } from "./BoardPicker";
import type { Activity } from "@/domain/game/afterplay";
import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/config";
import { afterCopy, type AfterCopy } from "@/i18n/dictionaries/afterplay";
import { hasOriginalHides, type Picture, type Shelf } from "@/domain/game/afterplay";
import { frame } from "@/domain/game/afterplay-rounds";
import { Photo, PlayRoom } from "./PlayRoom";
import type { PrintOrder, Scope } from "./printFile";
import { sounds } from "../audio/sounds";
import "./afterplay.css";

const cue = (key: "tap" | "success" | "fanfare" | "twinkle") => sounds().play(key);

function SearchBoard({ board, t }: { board: Picture; t: AfterCopy }) {
  const [zoom, setZoom] = useState(false);
  const [reveal, setReveal] = useState(false);
  const drag = useRef<{ x: number; y: number } | null>(null);

  return (
    <>
      <div className="ap-actions ap-board-tools">
        <button
          className="fm-btn fm-btn--kid fm-btn--secondary"
          type="button"
          aria-pressed={zoom}
          onClick={() => setZoom(!zoom)}
        >
          <Icon name="search" />
          {zoom ? t.fitBoard : t.enlarge}
        </button>
        <button
          className="fm-btn fm-btn--kid fm-btn--secondary"
          type="button"
          aria-pressed={reveal}
          onClick={() => setReveal(!reveal)}
        >
          {reveal ? t.hide : t.show}
        </button>
      </div>
      <div className="ap-plate ap-board-frame">
        <div
          className="ap-pan"
          dir="ltr"
          role="region"
          aria-label={board.title}
          tabIndex={zoom ? 0 : undefined}
          data-zoom={zoom}
          onPointerDown={(e) => {
            if (!zoom || e.pointerType !== "mouse" || e.button !== 0) return;
            const el = e.currentTarget;
            el.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX + el.scrollLeft, y: e.clientY + el.scrollTop };
          }}
          onPointerMove={(e) => {
            if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            e.currentTarget.scrollLeft = drag.current.x - e.clientX;
            e.currentTarget.scrollTop = drag.current.y - e.clientY;
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <Photo board={board} alt={t.fail} loadingText={t.busy} retryText={t.retry}>
            {reveal &&
              board.spots.map(({ id, area: a }) => (
                <i
                  key={id}
                  className="ap-pin ap-hit"
                  style={{
                    left: (a.x + a.w / 2) * 100 + "%",
                    top: (a.y + a.h / 2) * 100 + "%",
                    width: Math.max(a.w, (a.h * board.height) / board.width) * 130 + "%",
                  }}
                />
              ))}
          </Photo>
        </div>
      </div>
      {reveal && (
        <div className="ap-solutions">
          {board.spots.map((spot) => (
            <Photo
              key={spot.id}
              board={board}
              crop={frame(board, spot, 1.45, 1)}
              alt={t.fail}
              loadingText={t.busy}
              retryText={t.retry}
            />
          ))}
        </div>
      )}
      <p className="ap-board-tip" aria-live="polite">
        {zoom ? t.explore : t.boardsText}
      </p>
    </>
  );
}

export function PrintDesk({
  order,
  close,
  lang,
  back,
  allowPrint,
  samplePrint,
}: {
  order: PrintOrder;
  close?: () => void;
  lang: Locale;
  back: () => void;
  allowPrint: boolean;
  samplePrint?: boolean;
}) {
  const t = afterCopy[lang],
    { kind, shelves } = order;
  const [scope, setScope] = useState<Scope>("one"),
    [index, setIndex] = useState(0);
  const [backs, setBacks] = useState(true);
  const [url, setUrl] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [done, setDone] = useState(0);
  const running = useRef<AbortController | null>(null);
  const b = shelves[0]!.boards[index]!;
  useEffect(
    () => () => {
      running.current?.abort();
    },
    [],
  );
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  const create = async () => {
    if (!allowPrint || busy) return;
    const ctrl = new AbortController();
    running.current = ctrl;
    setBusy(true);
    setDone(0);
    setError(false);
    try {
      const api = await import("./printFile");
      const file = await api.printFile(order, t, lang, { index, scope, backs, signal: ctrl.signal, onPage: setDone });
      if (!ctrl.signal.aborted) setUrl(URL.createObjectURL(file));
    } catch {
      if (!ctrl.signal.aborted) setError(true);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  };
  const [step, setStep] = useState(0);
  const count =
    scope === "one"
      ? 1
      : scope === "world"
        ? shelves[0]!.boards.length
        : shelves.reduce((n, w) => n + w.boards.length, 0);
  const [printing, setPrinting] = useState(false);
  const nav = close && (
    <div className="ap-inner-bar">
      <MapButton text={t.map} close={close} />
      <button className="fm-btn fm-btn--kid fm-btn--secondary" type="button" onClick={back}>
        {kind === "memory" ? t.back : t.menu}
      </button>
    </div>
  );
  const download = allowPrint && (
    <>
      <p>{t.private}</p>
      {error && <p role="alert">{t.fail}</p>}
      {url ? (
        <div className="ap-actions">
          <a href={url} download={"FindMe-" + kind + ".pdf"}>
            {t.pdf}
          </a>
          <a href={url} target="_blank" rel="noopener noreferrer">
            {t.open}
          </a>
        </div>
      ) : (
        <button type="button" className="fm-btn fm-btn--kid ap-main" disabled={busy} onClick={create}>
          {busy ? t.making : error ? t.retry : kind === "boards" ? t.boardCreate : t.create}
          {kind === "boards" ? " · " + (busy ? done + "/" + count : count) : ""}
        </button>
      )}
    </>
  );
  if (kind === "boards") {
    if (!hasOriginalHides(b)) {
      return (
        <div className="ap-room">
          {nav}
          <section className="ap-print">
            {!close && (
              <button className="fm-btn fm-btn--kid fm-btn--secondary" type="button" onClick={back}>
                {t.back}
              </button>
            )}
            <h2>{t.boards}</h2>
            <p role="status">{t.missingLayers}</p>
            {samplePrint && (
              <div className="ap-actions">
                <a href="/qa/afterplay?view=board">{t.checkBoard}</a>
              </div>
            )}
          </section>
        </div>
      );
    }
    const single = shelves.length === 1 && shelves[0]!.boards.length === 1;
    return (
      <div className="ap-room ap-board-room">
        {nav}
        <section className="ap-print ap-search">
          <div className="ap-board-bar">
            {!close && (
              <button className="fm-btn fm-btn--kid fm-btn--secondary" type="button" onClick={back}>
                {t.back}
              </button>
            )}
            <h2>{t.boards}</h2>
            {allowPrint && (
              <button
                type="button"
                className="fm-btn fm-btn--kid ap-main"
                aria-expanded={printing}
                onClick={() => setPrinting(!printing)}
              >
                {t.boardPrint}
              </button>
            )}
          </div>
          {single ? (
            <strong>{b.title}</strong>
          ) : (
            <BoardPicker
              boards={shelves[0]!.boards}
              index={index}
              label={t.board}
              disabled={busy}
              onChange={(next) => {
                setUrl("");
                setError(false);
                setIndex(next);
              }}
            />
          )}
          {allowPrint && printing && (
            <section className="ap-pdf" aria-label={t.printScope}>
              {!single && (
                <>
                  <strong>{t.printScope}</strong>
                  <div className="ap-actions">
                    {(["one", "world", "all"] as const).map((s) =>
                      s === "all" && shelves.length === 1 ? null : (
                        <button
                          className="fm-btn fm-btn--kid fm-btn--secondary"
                          key={s}
                          disabled={busy}
                          aria-pressed={scope === s}
                          onClick={() => {
                            setUrl("");
                            setError(false);
                            setScope(s);
                          }}
                        >
                          {s === "one" ? t.sheet : s === "world" ? t.world : t.bundle}
                          {s !== "one" && (
                            <small>
                              {s === "world" ? shelves[0]!.boards.length : shelves.reduce((n, w) => n + w.boards.length, 0)}{" "}
                              {t.pages}
                            </small>
                          )}
                        </button>
                      ),
                    )}
                  </div>
                </>
              )}
              <p>{t.allHint}</p>
              {download}
            </section>
          )}
          <SearchBoard key={b.id} board={b} t={t} />
          {!allowPrint && <p className="ap-screen-only">{t.sharedBoards}</p>}
        </section>
      </div>
    );
  }
  return (
    <div className="ap-room">
      {nav}
      <section className="ap-print">
        {!close && (
          <button className="fm-btn fm-btn--kid fm-btn--secondary" type="button" onClick={back}>
            {t.back}
          </button>
        )}
        <h2>{t[kind]}</h2>
        <p>{kind === "memory" ? t.memoryShort : allowPrint ? t.huntGuide : t.sharedGuide}</p>
        {kind === "hunt" && (
          <div className="ap-at-home">
            <strong>
              {step + 1} {t.of} {t.riddles.length}
            </strong>
            <Photo
              key={step}
              board={shelves[0]!.boards[step * 2]!}
              alt={t.fail}
              loadingText={t.busy}
              retryText={t.retry}
            />
            <p aria-live="polite">{t.riddles[step]}</p>
            <button className="fm-btn fm-btn--kid ap-main" onClick={() => setStep((step + 1) % t.riddles.length)}>
              {step + 1 === t.riddles.length ? t.again : t.nextRiddle}
            </button>
          </div>
        )}
        {kind === "memory" && (
          <>
            <div className="ap-actions">
              {[true, false].map((v) => (
                <button
                  className="fm-btn fm-btn--kid fm-btn--secondary"
                  key={String(v)}
                  aria-pressed={v === backs}
                  disabled={busy}
                  onClick={() => {
                    setBacks(v);
                    setUrl("");
                  }}
                >
                  {v ? t.backs : t.fronts}
                </button>
              ))}
            </div>
            {backs && <p>{t.duplex}</p>}
          </>
        )}
        {download}
      </section>
    </div>
  );
}

export default function ActivityDialog({
  current,
  start,
  local,
  ownerGameId,
  samplePrint = false,
  locale,
  close,
}: {
  current: Shelf;
  start?: Activity;
  local: Shelf[];
  ownerGameId?: string;
  samplePrint?: boolean;
  locale: Locale;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = afterCopy[locale];
  const [extra, setExtra] = useState<Shelf[]>([]),
    [error, setError] = useState(false);
  const [paper, setPaper] = useState<PrintOrder | null>(() =>
    start === "boards" || start === "hunt" ? { kind: start, shelves: [current], turn: 0 } : null,
  );
  const [initial, setInitial] = useState<"quiz" | "pair" | "memory" | undefined>(
    start === "boards" || start === "hunt" ? undefined : start,
  );
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Native modal autofocus can scroll the first control past the safe-area
    // padding. Restore the inset after focus, only when opening the room.
    dialog.scrollTop = 0;
    const finish = () => close();
    const ctrl = new AbortController();
    const token = "findMeExtra";
    // Defer history and network effects until a confirmed mount, including in StrictMode.
    let pushed = false;
    queueMicrotask(() => {
      if (ctrl.signal.aborted) return;
      window.history.pushState({ ...window.history.state, [token]: true }, "");
      pushed = true;
      window.addEventListener("popstate", finish, { once: true });
      // Recipient sessions never request the family data or create a downloadable artifact.
      if (!ownerGameId) return;
      fetch("/api/family/afterplay?gameId=" + encodeURIComponent(ownerGameId), {
        cache: "no-store",
        signal: ctrl.signal,
      })
        .then(async (res) => {
          if (!res.ok) throw Error();
          const data = (await res.json()) as { shelves: Shelf[] };
          if (!Array.isArray(data.shelves)) throw Error();
          if (!ctrl.signal.aborted) setExtra(data.shelves);
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setError(true);
        });
    });
    return () => {
      ctrl.abort();
      dialog.close();
      window.removeEventListener("popstate", finish);
      if (pushed && window.history.state?.[token]) window.history.back();
    };
  }, [ownerGameId, close]);
  const unique = [current, ...(ownerGameId ? local : []), ...(ownerGameId ? extra : [])].filter(
    (s, i, a) => a.findIndex((row) => row.id === s.id) === i,
  );
  return (
    <dialog
      className="ap-dialog"
      ref={ref}
      aria-label={t.extra}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      {paper ? (
        <PrintDesk
          samplePrint={samplePrint}
          allowPrint={!!ownerGameId || samplePrint}
          lang={locale}
          order={paper.kind === "memory" ? paper : { ...paper, shelves: unique }}
          close={close}
          back={() => {
            setInitial(paper.kind === "memory" ? "memory" : undefined);
            setPaper(null);
          }}
        />
      ) : (
        <PlayRoom
          allowPrint={!!ownerGameId || samplePrint}
          shelves={unique}
          copy={t}
          initial={initial}
          onSound={cue}
          onExit={close}
          onPaper={(kind, shelves, turn) => {
            if (kind === "memory" && !ownerGameId && !samplePrint) return;
            setPaper({ kind, shelves, turn });
            ref.current?.scrollTo(0, 0);
          }}
        />
      )}
      {error && <p aria-live="polite">{t.partial}</p>}
    </dialog>
  );
}
