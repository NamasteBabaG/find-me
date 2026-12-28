"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { hasOriginalHides, type Picture } from "@/domain/game/afterplay";
import {
  cutPuzzle,
  mixPieces,
  PUZZLE_SIZES,
  SHEETS_PER_PUZZLE,
  type Puzzle,
  type PuzzlePiece,
  type PuzzleSize,
} from "@/domain/game/puzzle";
import { Icon } from "@/ui/Icon";
import { BoardPicker } from "./BoardPicker";
import { canvas, composePicture } from "./pictures";
import type { RoomProps } from "./PlayRoom";
import "./puzzle.css";

interface Table {
  board: Picture;
  puzzle: Puzzle;
  tray: PuzzlePiece[];
  picture: string;
  faces: Map<number, string>;
}
const part = (n: number, whole: number) => (100 * n) / whole + "%";

/** The pictures of the pieces are made once, so that dragging moves a small image only. */
async function setTable(board: Picture, size: PuzzleSize, round: number, signal: AbortSignal): Promise<Table> {
  const puzzle = cutPuzzle(board, size);
  const art = await composePicture(board, 1600, signal);
  const scale = art.width / board.width;
  const faces = new Map<number, string>();
  for (const piece of puzzle.pieces) {
    const { box, path } = piece;
    const ctx = canvas(box.w * scale, box.h * scale),
      shape = new Path2D(path);
    ctx.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
    ctx.save();
    ctx.clip(shape);
    ctx.drawImage(art, 0, 0, board.width, board.height);
    ctx.restore();
    ctx.strokeStyle = "rgba(23, 40, 72, .55)";
    ctx.lineWidth = 2 / scale;
    ctx.stroke(shape);
    faces.set(piece.id, ctx.canvas.toDataURL("image/png"));
    ctx.canvas.width = 0;
  }
  const picture = art.toDataURL("image/jpeg", 0.88);
  art.width = 0;
  return { board, puzzle, faces, picture, tray: mixPieces(puzzle, board.id + round) };
}

function PuzzleTable({
  table,
  copy: t,
  onSound,
  again,
}: Pick<RoomProps, "copy" | "onSound"> & { table: Table; again: () => void }) {
  const { puzzle, faces, tray, picture, board } = table;
  const [placed, setPlaced] = useState<number[]>([]);
  const [held, setHeld] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ id: number; x: number; y: number; width: number } | null>(null);
  const press = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const plate = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const done = placed.length === puzzle.pieces.length;
  const left = tray.filter((p) => !placed.includes(p.id));

  function place(id: number) {
    const last = placed.length + 1 === puzzle.pieces.length;
    onSound?.(last ? "fanfare" : "success");
    setPlaced([...placed, id]);
    setHeld(null);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const start = press.current;
    if (!start || !plate.current) return;
    if (!start.moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 8) return;
    start.moved = true;
    setHeld(null);
    setDrag({ id: start.id, x: e.clientX, y: e.clientY, width: plate.current.clientWidth });
  }
  function drop(e: PointerEvent<HTMLButtonElement>) {
    const start = press.current;
    setDrag(null);
    if (!start?.moved || !plate.current) return;
    const area = plate.current.getBoundingClientRect(),
      { cell, box } = puzzle.pieces[start.id]!;
    const scale = area.width / puzzle.width;
    // The finger holds the middle of the piece, tabs included.
    const dx = (e.clientX - area.left) / scale - (box.x + box.w / 2),
      dy = (e.clientY - area.top) / scale - (box.y + box.h / 2);
    if (Math.hypot(dx, dy) < Math.min(cell.w, cell.h) * 0.55) {
      // Placing unmounts the source button before its click can clear the press.
      press.current = null;
      place(start.id);
    } else onSound?.("tap");
  }
  useEffect(() => {
    if (done) root.current?.querySelector<HTMLButtonElement>(".ap-main")?.focus({ preventScroll: true });
  }, [done]);
  const dragged = drag && puzzle.pieces[drag.id]!;

  return (
    <div className="ap-puzzle" ref={root} data-size={puzzle.pieces.length}>
      <div className="ap-plate ap-puzzle__frame" dir="ltr">
        <div
          className="ap-puzzle__plate"
          ref={plate}
          data-done={done}
          style={{ aspectRatio: `${puzzle.width} / ${puzzle.height}` }}
        >
          <img className="ap-puzzle__guide" src={picture} alt={board.title} draggable={false} />
          {!done && (
            <svg viewBox={`0 0 ${puzzle.width} ${puzzle.height}`} aria-hidden="true">
              {puzzle.pieces.map((p) => (
                <path key={p.id} d={p.path} />
              ))}
            </svg>
          )}
          {!done &&
            placed.map((id) => {
              const { box } = puzzle.pieces[id]!;
              return (
                <img
                  key={id}
                  className="ap-puzzle__set"
                  src={faces.get(id)}
                  alt=""
                  draggable={false}
                  style={{
                    left: part(box.x, puzzle.width),
                    top: part(box.y, puzzle.height),
                    width: part(box.w, puzzle.width),
                    height: part(box.h, puzzle.height),
                  }}
                />
              );
            })}
        </div>
        <div className="ap-puzzle__targets">
          {held !== null &&
            puzzle.pieces.map(({ id, cell }) =>
              placed.includes(id) ? null : (
                <button
                  key={id}
                  type="button"
                  className="ap-puzzle__spot"
                  aria-label={`${t.puzzlePlace} ${id + 1}`}
                  onClick={() => (id === held ? place(id) : onSound?.("twinkle"))}
                  style={{
                    left: part(cell.x, puzzle.width),
                    top: part(cell.y, puzzle.height),
                    width: part(cell.w, puzzle.width),
                    height: part(cell.h, puzzle.height),
                  }}
                />
              ),
            )}
        </div>
      </div>
      <strong aria-live="polite">
        {done ? t.finish : `${placed.length} ${t.of} ${puzzle.pieces.length}`}
      </strong>
      {done ? (
        <button type="button" className="fm-btn fm-btn--kid ap-main" onClick={again}>
          {t.again}
        </button>
      ) : (
        <div className="ap-puzzle__tray" role="group" aria-label={t.puzzleDrag} dir="ltr">
          {left.map((piece) => (
            <button
              key={piece.id}
              type="button"
              className="ap-puzzle__piece"
              aria-label={`${t.puzzlePiece} ${tray.indexOf(piece) + 1}`}
              aria-pressed={held === piece.id}
              data-piece={piece.id}
              data-away={drag?.id === piece.id}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                press.current = { id: piece.id, x: e.clientX, y: e.clientY, moved: false };
                e.currentTarget.setPointerCapture?.(e.pointerId);
              }}
              onPointerMove={move}
              onPointerUp={drop}
              onPointerCancel={() => {
                press.current = null;
                setDrag(null);
              }}
              onClick={() => {
                const moved = press.current?.moved;
                press.current = null;
                if (moved) return;
                onSound?.("tap");
                setHeld(held === piece.id ? null : piece.id);
              }}
            >
              <img
                src={faces.get(piece.id)}
                alt=""
                draggable={false}
                style={
                  {
                    "--part": piece.box.w / puzzle.width,
                    aspectRatio: `${piece.box.w} / ${piece.box.h}`,
                  } as CSSProperties
                }
              />
            </button>
          ))}
        </div>
      )}
      {drag && dragged && (
        <img
          className="ap-puzzle__drag"
          src={faces.get(drag.id)}
          alt=""
          style={{ left: drag.x, top: drag.y, width: (drag.width * dragged.box.w) / puzzle.width }}
        />
      )}
    </div>
  );
}

function PuzzlePrint({
  boards,
  size,
  copy: t,
  lang,
}: Pick<RoomProps, "copy" | "lang"> & { boards: Picture[]; size: PuzzleSize }) {
  const [world, setWorld] = useState(true);
  const [index, setIndex] = useState(0);
  const [pieces, setPieces] = useState(size);
  const [url, setUrl] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const [done, setDone] = useState(0);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  const reset = () => {
    setUrl("");
    setError(false);
  };
  const chosen = world ? boards : [boards[index]!],
    pages = chosen.length * SHEETS_PER_PUZZLE;
  async function create() {
    if (busy) return;
    const ctrl = new AbortController();
    running.current = ctrl;
    setBusy(true);
    setError(false);
    setDone(0);
    try {
      const { puzzleFile } = await import("./puzzleFile");
      const file = await puzzleFile(chosen, pieces, t, lang, ctrl.signal, setDone);
      if (!ctrl.signal.aborted) setUrl(URL.createObjectURL(file));
    } catch {
      if (!ctrl.signal.aborted) setError(true);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  return (
    <section className="ap-pdf" aria-label={t.printScope}>
      <strong>{t.printScope}</strong>
      <div className="ap-actions">
        {[true, false].map((all) => (
          <button
            key={String(all)}
            type="button"
            className="fm-btn fm-btn--kid fm-btn--secondary"
            aria-pressed={world === all}
            disabled={busy}
            onClick={() => {
              reset();
              setWorld(all);
            }}
          >
            {all ? t.puzzleWorld : t.puzzleOne}
          </button>
        ))}
      </div>
      {!world && (
        <BoardPicker
          boards={boards}
          index={index}
          label={t.board}
          disabled={busy}
          onChange={(i) => {
            reset();
            setIndex(i);
          }}
        />
      )}
      <Sizes
        size={pieces}
        copy={t}
        disabled={busy}
        choose={(n) => {
          reset();
          setPieces(n);
        }}
      />
      <p>{t.puzzlePaper}</p>
      <p>{t.private}</p>
      {error && <p role="alert">{t.fail}</p>}
      {url ? (
        <div className="ap-actions">
          <a href={url} download="FindMe-puzzle.pdf">
            {t.pdf}
          </a>
          <a href={url} target="_blank" rel="noopener noreferrer">
            {t.open}
          </a>
        </div>
      ) : (
        <button type="button" className="fm-btn fm-btn--kid ap-main" disabled={busy} onClick={create}>
          {busy
            ? `${t.making} ${done}/${pages}`
            : error
              ? t.retry
              : `${t.boardCreate} · ${t.puzzlePages.replace("{count}", String(pages))}`}
        </button>
      )}
    </section>
  );
}

function Sizes({
  size,
  choose,
  copy: t,
  disabled,
}: Pick<RoomProps, "copy"> & { size: PuzzleSize; choose: (n: PuzzleSize) => void; disabled?: boolean }) {
  return (
    <div className="ap-actions ap-people" role="group" aria-label={t.puzzleSize}>
      {PUZZLE_SIZES.map((n) => (
        <button
          key={n}
          type="button"
          className="fm-btn fm-btn--kid fm-btn--secondary"
          aria-pressed={size === n}
          disabled={disabled}
          onClick={() => choose(n)}
        >
          {t.puzzlePieces.replace("{count}", String(n))}
        </button>
      ))}
    </div>
  );
}

// On a phone 24 pieces are smaller than a child's finger needs. Paper always offers both.
const ROOMY = "(min-width: 700px) and (min-height: 600px)";

export function PuzzleGame({ shelves, copy: t, lang, onSound, allowPrint }: RoomProps) {
  const boards = shelves[0]!.boards;
  const [size, setSize] = useState<PuzzleSize>(12);
  const [table, setTableState] = useState<Table | null>(null);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [printing, setPrinting] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const roomy = useMemo(() => typeof window !== "undefined" && !!window.matchMedia?.(ROOMY).matches, []);
  const ready = boards.every(hasOriginalHides);

  async function start(board: Picture) {
    if (busy) return;
    onSound?.("tap");
    setBusy(true);
    setError(false);
    const ctrl = new AbortController();
    request.current = ctrl;
    try {
      const next = await setTable(board, size, round, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setTableState(next);
      setRound(round + 1);
    } catch {
      if (!ctrl.signal.aborted) setError(true);
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  if (table)
    return (
      <section className="ap-puzzle-view">
        <h2>{table.board.title}</h2>
        <PuzzleTable key={round} table={table} copy={t} onSound={onSound} again={() => void start(table.board)} />
        <div className="ap-actions">
          <button
            type="button"
            className="fm-btn fm-btn--kid fm-btn--secondary"
            disabled={busy}
            onClick={() => setTableState(null)}
          >
            {t.places}
          </button>
        </div>
      </section>
    );
  return (
    <section className="ap-picker ap-puzzle-view">
      <h2>{t.puzzle}</h2>
      {allowPrint && ready && (
        <button
          type="button"
          className="fm-btn fm-btn--kid ap-main"
          aria-expanded={printing}
          onClick={() => setPrinting(!printing)}
        >
          <Icon name="print" />
          {t.boardPrint}
        </button>
      )}
      {printing ? (
        <PuzzlePrint boards={boards} size={size} copy={t} lang={lang} />
      ) : (
        <>
          <p>{t.puzzlePick}</p>
          {roomy && <Sizes size={size} choose={setSize} copy={t} disabled={busy} />}
          {busy && <p role="status">{t.busy}</p>}
          {error && <p role="alert">{t.fail}</p>}
          <div className="ap-grid">
            {boards.map((b, i) => (
              <button
                type="button"
                className="fm-btn fm-btn--kid fm-btn--secondary"
                key={b.id}
                data-board={b.id}
                disabled={busy}
                onClick={() => void start(b)}
              >
                <img src={b.thumb} alt="" />
                <strong>{b.title}</strong>
                <small>{i + 1}</small>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
