"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PAIR_COUNT, memoryPairs, shuffledDeck } from "@/domain/game/afterplay-rounds";
import { startMemory, revealCard, settleCards, type Player } from "@/domain/game/memory-play";
import type { RoomProps } from "./PlayRoom";
import { makeCards, type CardFace } from "./pictures";

function Pair({ face }: { face: CardFace }) {
  return (
    <span className="ap-stack" title={face.label}>
      <img alt="" src={face.url} />
      <img alt={face.label} src={face.url} />
    </span>
  );
}

function Deck({
  faces,
  two,
  copy: t,
  onSound,
  again,
  busy,
}: Pick<RoomProps, "copy" | "onSound"> & {
  faces: CardFace[];
  two: boolean;
  again: () => void;
  busy: boolean;
}) {
  const [deck] = useState(() => shuffledDeck(faces));
  const order = useMemo(() => deck.map((c) => c.id), [deck]);
  const [state, setState] = useState(startMemory);
  const [view, setView] = useState<Player | null>(null);
  const [confirm, setConfirm] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const flight = useRef<{ from: DOMRect[]; side: Player; focus: boolean } | null>(null);
  const { picks, won, player } = state;
  const total = won[0].length + won[1].length;
  const complete = total === PAIR_COUNT;
  const match = picks.length === 2 && order[picks[0]!] === order[picks[1]!];
  const sides: Player[] = two ? [0, 1] : [0];
  const outcome = !two
    ? t.allDone
    : won[0].length === won[1].length
      ? t.tie
      : t.wins[won[0].length > won[1].length ? 0 : 1]!;
  const byId = useMemo(() => new Map(faces.map((f) => [f.id, f])), [faces]);

  useEffect(() => {
    if (picks.length !== 2) return;
    const timeout = setTimeout(
      () => {
        if (match) {
          const els = Array.from(root.current?.querySelectorAll<HTMLButtonElement>(".ap-turn") ?? []);
          flight.current = {
            from: els.map((el) => el.getBoundingClientRect()),
            side: player,
            focus: els.some((el) => el === document.activeElement),
          };
          onSound?.(total + 1 === PAIR_COUNT ? "fanfare" : "success");
        }
        setState((previous) => settleCards(previous, order, two));
      },
      match ? 680 : 1200,
    );
    return () => clearTimeout(timeout);
  }, [picks, order, player, two, total, onSound, match]);

  useLayoutEffect(() => {
    const node = root.current,
      trip = flight.current;
    if (!node || !trip) return;
    flight.current = null;
    if (trip.focus)
      node.querySelector<HTMLButtonElement>(".ap-card,.ap-finished button")?.focus({ preventScroll: true });
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const dest = node.querySelectorAll<HTMLImageElement>('[data-side="' + trip.side + '"] .ap-stack img');
    trip.from.forEach((from, i) => {
      const el = dest[i];
      if (!el?.animate) return;
      const to = el.getBoundingClientRect();
      if (!to.width || !to.height) return;
      const dx = from.left + from.width / 2 - to.left - to.width / 2,
        dy = from.top + from.height / 2 - to.top - to.height / 2;
      el.animate(
        [
          { transform: "translate(" + dx + "px," + dy + "px) scale(" + from.width / to.width + ")" },
          { transform: getComputedStyle(el).transform },
        ],
        { duration: 400, easing: "cubic-bezier(.2,.75,.3,1)" },
      );
    });
  }, [total]);
  useEffect(() => {
    const box = root.current;
    if (box && box.getBoundingClientRect().bottom > window.innerHeight) box.scrollIntoView({ block: "start" });
  }, []);
  const flip = (i: number) => {
    if (busy || confirm || view !== null || picks.length === 2 || picks.includes(i)) return;
    onSound?.("tap");
    setState((previous) => revealCard(previous, order, i));
  };
  const label = (side: Player) => (two ? t.players[side]! : t.myPairs);
  return (
    <div className={"ap-match" + (two ? " ap-versus" : "")} ref={root}>
      <div className="ap-table">
        <div className="ap-collections">
          {sides.map((side) => {
            const cards = won[side],
              current = side === player && !complete;
            return (
              <div className="ap-side" key={side} data-side={side} data-active={current}>
                <button
                  type="button"
                  className="fm-btn fm-btn--kid fm-btn--secondary ap-tally"
                  aria-label={label(side) + ", " + cards.length + ", " + t.seePairs}
                  aria-expanded={view === side}
                  aria-disabled={!cards.length || picks.length === 2}
                  onClick={() => {
                    if (cards.length && picks.length < 2) {
                      setConfirm(false);
                      setView(view === side ? null : side);
                    }
                  }}
                >
                  <span className="ap-who">
                    {label(side)}
                    <small>{two ? (current ? (match ? t.moreTurn : t.active) : t.matches) : t.collected}</small>
                  </span>
                  <strong>{cards.length}</strong>
                  {cards[0] ? (
                    <Pair face={byId.get(cards[0])!} />
                  ) : (
                    <span className="ap-stack ap-outline" aria-hidden />
                  )}
                </button>
                <div className="ap-shelf" aria-hidden>
                  {cards.slice(1).map((id) => (
                    <Pair key={id} face={byId.get(id)!} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <div className="ap-center">
          <div className="ap-deck" inert={view !== null || confirm}>
            {deck.map((f, i) => {
              const gone = won.some((ids) => ids.includes(f.id));
              if (gone) return <span key={i} data-slot={i} aria-hidden className="ap-empty" />;
              const open = picks.includes(i);
              return (
                <button
                  type="button"
                  key={i}
                  data-slot={i}
                  aria-disabled={busy || open || picks.length === 2}
                  className={"ap-card" + (open ? " ap-turn" : "") + (open && match ? " ap-good" : "")}
                  aria-label={t.card + " " + (i + 1) + ", " + (open ? f.label : t.flip)}
                  onClick={() => flip(i)}
                >
                  {open ? <img alt="" src={f.url} /> : <img className="ap-eyes" alt="" src="/og/logo.png" />}
                </button>
              );
            })}
          </div>
          {complete && !confirm && view === null && (
            <div className="ap-finished">
              <h2>{outcome}</h2>
              {two && (
                <p>
                  {t.players[0]} · {won[0].length}　{t.players[1]} · {won[1].length}
                </p>
              )}
              <button className="fm-btn fm-btn--kid ap-main" disabled={busy} onClick={again}>
                {t.again}
              </button>
            </div>
          )}
          {view !== null && (
            <section className="ap-album">
              <button className="fm-btn fm-btn--kid fm-btn--secondary" autoFocus onClick={() => setView(null)}>
                {t.closePairs}
              </button>
              <h3>
                {label(view)} · {won[view].length}
              </h3>
              <div>
                {won[view].map((id) => (
                  <Pair key={id} face={byId.get(id)!} />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
      <div className={complete ? "ap-sr" : "ap-score"}>
        <strong aria-live="polite" aria-atomic="true">
          {match ? t.pairFound : complete ? outcome : total + " " + t.of + " " + PAIR_COUNT + " " + t.matches}
          {two && !complete && (
            <span className="ap-sr">
              {" "}
              {t.active} {t.players[player]}
            </span>
          )}
        </strong>
        {confirm ? (
          <div className="ap-actions">
            <span>{t.shuffle}</span>
            <button className="fm-btn fm-btn--kid fm-btn--secondary" autoFocus onClick={() => setConfirm(false)}>
              {t.keep}
            </button>
            <button className="fm-btn fm-btn--kid fm-btn--secondary" disabled={busy} onClick={again}>
              {t.reset}
            </button>
          </div>
        ) : (
          !complete && (
            <button
              className="fm-btn fm-btn--kid fm-btn--secondary"
              disabled={busy || picks.length === 2}
              onClick={() => {
                setView(null);
                if (total || picks.length) setConfirm(true);
                else again();
              }}
            >
              {t.reset}
            </button>
          )
        )}
      </div>
    </div>
  );
}

export function MemoryGame({ shelves, copy: t, onSound, onPaper, allowPrint }: RoomProps) {
  const [scope, setScope] = useState(shelves[0]!.id);
  const [two, setTwo] = useState(false);
  const [turn, setTurn] = useState(0),
    [faces, setFaces] = useState<CardFace[] | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const [generation, setGeneration] = useState(0);
  const selected = scope === "*" ? shelves : shelves.filter((s) => s.id === scope);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function start(next: number) {
    if (busy) return;
    setBusy(true);
    setError(false);
    const ctrl = new AbortController();
    request.current = ctrl;
    try {
      const cards = await makeCards(memoryPairs(selected, next), ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (cards.length !== PAIR_COUNT || new Set(cards.map((c) => c.id)).size !== PAIR_COUNT) throw Error();
      setTurn(next);
      setFaces(cards);
      setGeneration((n) => n + 1);
    } catch {
      if (!ctrl.signal.aborted) setError(true);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  const choices = shelves.map((s) => ({ id: s.id, title: s.title, thumb: s.boards[0]!.thumb }));
  if (shelves.length > 1) choices.push({ id: "*", title: t.mix, thumb: "/og/logo.png" });
  return (
    <section className="ap-memory-view">
      <h2>{t.memory}</h2>
      {!faces && (
        <>
          <p>{t.deckSize}</p>
          {choices.length === 1 ? (
            <div className="ap-current">
              <img alt="" src={choices[0]!.thumb} />
              {choices[0]!.title}
            </div>
          ) : (
            <fieldset className="ap-set">
              <legend>{t.pickWorld}</legend>
              <div>
                {choices.map((option) => (
                  <button
                    className="fm-btn fm-btn--kid fm-btn--secondary"
                    key={option.id}
                    aria-pressed={scope === option.id}
                    disabled={busy}
                    onClick={() => {
                      setScope(option.id);
                      setTurn(0);
                      onSound?.("tap");
                    }}
                  >
                    <img alt="" src={option.thumb} />
                    <span>{option.title}</span>
                    {scope === option.id && <b aria-hidden>✓</b>}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          <div className="ap-actions ap-people" role="group" aria-label={t.people}>
            {[false, true].map((v) => (
              <button
                className="fm-btn fm-btn--kid fm-btn--secondary"
                key={String(v)}
                aria-pressed={two === v}
                onClick={() => {
                  setTwo(v);
                  onSound?.("tap");
                }}
                disabled={busy}
              >
                {v ? t.two : t.solo}
              </button>
            ))}
          </div>
          <p>{two ? t.twoRule : t.oneRule}</p>
          <div className="ap-actions">
            <button className="fm-btn fm-btn--kid ap-main" disabled={busy} onClick={() => start(turn)}>
              {t.play}
            </button>
            {allowPrint && (
              <button
                className="fm-btn fm-btn--kid fm-btn--secondary"
                disabled={busy}
                onClick={() => onPaper("memory", selected, turn)}
              >
                {t.papers}
              </button>
            )}
          </div>
        </>
      )}
      {busy && <p role="status">{t.busy}</p>}
      {error && <p role="alert">{t.fail}</p>}
      {faces && (
        <>
          <Deck
            key={generation}
            faces={faces}
            two={two}
            copy={t}
            onSound={onSound}
            busy={busy}
            again={() => void start(turn + 1)}
          />
          <div className="ap-actions">
            <button className="fm-btn fm-btn--kid fm-btn--secondary" onClick={() => setFaces(null)} disabled={busy}>
              {choices.length > 1 ? t.pickAgain : t.back}
            </button>
            {allowPrint && (
              <button
                className="fm-btn fm-btn--kid fm-btn--secondary"
                onClick={() => onPaper("memory", selected, turn)}
                disabled={busy}
              >
                {t.papers}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
