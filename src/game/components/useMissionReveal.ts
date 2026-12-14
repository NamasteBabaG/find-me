"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MISSION_PEEK_MS } from "../hud-timing";

/**
 * When the "who to find" card is on the board (Guy, 2026-12-14): it must not
 * stay there, because it sometimes hides part of the picture.
 *
 * While `pinned` - the clouds are shut, the child was just found and the star
 * is flying into the card, or keyboard focus is inside the card - it shows. The moment it is let go it lingers for
 * MISSION_PEEK_MS and then fades away, so every board (and every new hiding
 * spot behind the cloud turn) opens with the card for two seconds.
 *
 * `reveal(ms)` brings it back for a while: a tap on the face in the corner, a
 * hint that needs reading, or the hint pulse for a stuck player (after which
 * the face itself keeps pulsing).
 */
export function useMissionReveal(pinned: boolean): { shown: boolean; reveal: (ms: number) => void } {
  const [timed, setTimed] = useState(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const reveal = useCallback((ms: number) => {
    clear();
    setTimed(true);
    timer.current = setTimeout(() => { timer.current = null; setTimed(false); }, ms);
  }, []);
  useEffect(() => {
    if (pinned) { clear(); setTimed(true); return; }
    reveal(MISSION_PEEK_MS);
  }, [pinned, reveal]);
  useEffect(() => clear, []);
  return { shown: pinned || timed, reveal };
}
