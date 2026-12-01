"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "@/ui/Icon";

export interface GiftStageCopy {
  tagEyebrow: string;
  tagName: string;
  tagFrom: string;
  open: string;
  hello: string;
  coverTitle: string;
  message: string;
  signed: string;
  again: string;
  tryIt: string;
}

/** The bow of the game's own gift wrap (GiftReveal.tsx), in the ribbon's gold. */
function Bow() {
  return (
    <svg className="gstage__bow-art" viewBox="0 0 64 48" aria-hidden="true" focusable="false">
      <path className="gstage__bow-loop" d="M32 22C24 6 6 4 6 16s16 12 26 6zM32 22C40 6 58 4 58 16s-16 12-26 6z" />
      <path className="gstage__bow-loop" d="M28 26 18 44l8-2 4 6 4-20zM36 26l10 18-8-2-4 6-4-20z" />
      <circle className="gstage__bow-knot" cx="32" cy="23" r="6" />
    </svg>
  );
}

/** Paper that flies when the gift opens: a fixed spread, so the burst is the same on every visit. */
const CONFETTI = [
  [-150, -120, -40, "sun"], [-90, -170, 30, "coral"], [-20, -190, -15, "aqua"], [60, -175, 50, "lavender"],
  [130, -130, -30, "sun"], [170, -60, 20, "coral"], [-180, -40, 60, "aqua"], [-120, 40, -50, "lavender"],
  [150, 30, 35, "aqua"], [90, -60, -20, "berry"], [-60, -90, 15, "berry"], [20, -120, 70, "sun"],
] as const;

/**
 * The home page's gift, wrapped exactly as the game wraps it, and openable: one tap tears the paper and shows what
 * Noa sees first — her sticker saying hello, the question the game asks, and the family's greeting. Tap again to
 * wrap it up. The parent learns what they are sending by opening it themselves (Guy, 2026-12-01: the gift section
 * was flat and needed a "wow").
 */
export function GiftStage({ copy, sticker }: { copy: GiftStageCopy; sticker: string }) {
  const [phase, setPhase] = useState<"wrapped" | "tearing" | "open">("wrapped");
  const cover = useRef<HTMLDivElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const returning = useRef(false);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  useEffect(() => {
    if (phase === "open") cover.current?.focus({ preventScroll: true });
    if (phase === "wrapped" && returning.current) { returning.current = false; openButton.current?.focus({ preventScroll: true }); }
  }, [phase]);

  const open = () => {
    if (phase !== "wrapped") return;
    const still = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    setPhase("tearing");
    timer.current = setTimeout(() => setPhase("open"), still ? 0 : 620);
  };
  const wrap = () => { returning.current = true; setPhase("wrapped"); };

  return (
    <figure className="gstage" data-phase={phase}>
      <div className="gstage__floor">
        <span className="gstage__glow" aria-hidden />
        {phase === "open" ? (
          <span className="gstage__confetti" aria-hidden>
            {CONFETTI.map(([x, y, r, tint], i) => (
              <i key={i} className={`gstage__bit gstage__bit--${tint}`} style={{ ["--x" as string]: `${x}px`, ["--y" as string]: `${y}px`, ["--r" as string]: `${r * 6}deg`, ["--d" as string]: `${(i % 4) * 40}ms` } as CSSProperties} />
            ))}
          </span>
        ) : null}

        {phase !== "open" ? (
          <div className="gstage__gift">
            <span className="gstage__paper gstage__paper--a" aria-hidden />
            <span className="gstage__paper gstage__paper--b" aria-hidden />
            <span className="gstage__ribbon gstage__ribbon--v" aria-hidden />
            <span className="gstage__ribbon gstage__ribbon--h" aria-hidden />
            <span className="gstage__bow" aria-hidden><Bow /></span>
            <div className="gstage__tag">
              <span className="gstage__waiting">{copy.tagEyebrow}</span>
              <strong className="gstage__name">{copy.tagName}</strong>
              <span className="gstage__from">{copy.tagFrom}</span>
              <button ref={openButton} type="button" className="fm-btn fm-btn--lg gstage__open" onClick={open} disabled={phase === "tearing"}>
                <Icon name="gift" />{copy.open}
              </button>
            </div>
          </div>
        ) : (
          <div ref={cover} className="gstage__cover" tabIndex={-1}>
            <span className="gstage__sticker">
              <Image src={sticker} alt="" width={128} height={128} sizes="128px" className="fm-sticker gstage__avatar" />
              <span className="gstage__hello">{copy.hello}</span>
            </span>
            <p className="gstage__title">{copy.coverTitle}</p>
            <blockquote className="gstage__message">
              <p>{copy.message}</p>
              <footer>{copy.signed}</footer>
            </blockquote>
            <button type="button" className="fm-btn fm-btn--white gstage__again" onClick={wrap}>
              <Icon name="replay" />{copy.again}
            </button>
          </div>
        )}
      </div>
      <figcaption className="gstage__caption">{copy.tryIt}</figcaption>
    </figure>
  );
}
