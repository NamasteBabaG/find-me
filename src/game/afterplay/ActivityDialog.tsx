"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/config";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import type { Shelf } from "@/domain/game/afterplay";
import { Photo, PlayRoom } from "./PlayRoom";
import type { PrintOrder, Scope } from "./printFile";
import { sounds } from "../audio/sounds";

const cue = (key: "tap" | "success" | "fanfare" | "twinkle") => sounds().play(key);

function PrintDesk({
  order,
  lang,
  back,
  allowPrint,
}: {
  order: PrintOrder;
  lang: Locale;
  back: () => void;
  allowPrint: boolean;
}) {
  const t = afterCopy[lang],
    { kind, shelves } = order;
  const [scope, setScope] = useState<Scope>("one"),
    [index, setIndex] = useState(0);
  const [backs, setBacks] = useState(true),
    [reveal, setReveal] = useState(false);
  const [url, setUrl] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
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
    setError(false);
    try {
      const api = await import("./printFile");
      const file = await api.printFile(order, t, lang, { index, scope, backs, signal: ctrl.signal });
      if (!ctrl.signal.aborted) setUrl(URL.createObjectURL(file));
    } catch {
      if (!ctrl.signal.aborted) setError(true);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  };
  const [step, setStep] = useState(0);
  const description =
    kind === "memory"
      ? t.memoryShort
      : kind === "hunt"
        ? allowPrint
          ? t.huntGuide
          : t.sharedGuide
        : allowPrint
          ? t.allHint
          : t.sharedBoards;
  const count =
    scope === "one"
      ? 1
      : scope === "world"
        ? shelves[0]!.boards.length
        : shelves.reduce((n, w) => n + w.boards.length, 0);
  return (
    <div className="ap-room">
      <section className="ap-print">
        <button type="button" onClick={back}>
          {t.back}
        </button>
        <h2>{t[kind]}</h2>
        <p>{description}</p>
        {kind === "boards" && (
          <>
            <select
              value={index}
              aria-label={t.board}
              disabled={busy}
              onChange={(e) => {
                setUrl("");
                setReveal(false);
                setIndex(Number(e.target.value));
              }}
            >
              {shelves[0]!.boards.map((board, i) => (
                <option value={i} key={board.id}>
                  {i + 1} · {board.title}
                </option>
              ))}
            </select>
            <div className="ap-plate">
              <Photo board={b} key={b.id} alt={t.fail}>
                {reveal &&
                  b.spots.map(({ id, area: a }) => (
                    <i
                      key={id}
                      className="ap-pin ap-hit"
                      style={{ left: (a.x + a.w / 2) * 100 + "%", top: (a.y + a.h / 2) * 100 + "%" }}
                    />
                  ))}
              </Photo>
            </div>
            <button type="button" onClick={() => setReveal(!reveal)}>
              {reveal ? t.hide : t.show}
            </button>
            {allowPrint && (
              <div className="ap-actions">
                {(["one", "world", "all"] as const).map((s) =>
                  s === "all" && shelves.length === 1 ? null : (
                    <button
                      key={s}
                      disabled={busy}
                      aria-pressed={scope === s}
                      onClick={() => {
                        setUrl("");
                        setScope(s);
                      }}
                    >
                      {s === "one" ? t.sheet : s === "world" ? t.world : t.bundle}
                    </button>
                  ),
                )}
              </div>
            )}
          </>
        )}
        {kind === "hunt" && (
          <div className="ap-at-home">
            <strong>
              {step + 1} {t.of} {t.riddles.length}
            </strong>
            <Photo key={step} board={shelves[0]!.boards[step * 2]!} alt={t.fail} />
            <p aria-live="polite">{t.riddles[step]}</p>
            <button className="ap-main" onClick={() => setStep((step + 1) % t.riddles.length)}>
              {step + 1 === t.riddles.length ? t.again : t.nextRiddle}
            </button>
          </div>
        )}
        {kind === "memory" && (
          <>
            <div className="ap-actions">
              {[true, false].map((v) => (
                <button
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
        {allowPrint && (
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
              <button type="button" className="ap-main" disabled={busy} onClick={create}>
                {busy ? t.making : error ? t.retry : t.create}
                {kind === "boards" ? " · " + count : ""}
              </button>
            )}
          </>
        )}
      </section>
    </div>
  );
}

export default function ActivityDialog({
  current,
  local,
  ownerGameId,
  samplePrint = false,
  locale,
  close,
}: {
  current: Shelf;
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
  const [paper, setPaper] = useState<PrintOrder | null>(null);
  const [initial, setInitial] = useState<"memory" | undefined>();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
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
          allowPrint={!!ownerGameId || samplePrint}
          lang={locale}
          order={paper}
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
