"use client";

import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import Image from "next/image";
import type { TargetConfig } from "@/domain/game/config";
import type { HintLevel } from "@/domain/game/hints";
import { useGameText } from "../i18n";
import { StarTray } from "./StarTray";
import { Icon } from "@/ui/Icon";

interface Props {
  index: number;
  total: number;
  target: TargetConfig | null;
  found: string[];
  order: string[];
  /**
   * Gold stars that have landed in the tray. Trails `found` by one while a
   * star is still in the air, so the slot lights when the star arrives.
   * Defaults to every found child, for a card with no flight in front of it.
   */
  stars?: number;
  /** The tray, so the player can aim a flying star at it. */
  trayRef?: RefObject<HTMLSpanElement | null>;
  hintLevel: HintLevel;
  hintPulse: boolean;
  hintText: string | null;
  /** Used for the mission line before any hint has been asked for. */
  childName: string;
  /**
   * The hint details folded away. The name, face, stars and hint button stay: a
   * phone screen is mostly board, and the child under the card is the one
   * being looked for. A tap on the folded card unfolds it.
   */
  quiet?: boolean;
  /** Temporarily out of the way during a physical phone-camera gesture. */
  obscured?: boolean;
  /**
   * Faded away so the whole board is visible (see `useMissionReveal`). The
   * child's face stays in the corner as a small handle that brings it back.
   */
  away?: boolean;
  /** The handle was tapped. `keyboard` is true for Enter/Space, so focus can follow into the card. */
  onReveal?: (keyboard: boolean) => void;
  /** Focus entered (true) or left (false) the card: a keyboard reader's card does not fade under them. */
  onHold?: (held: boolean) => void;
  onExpand?: () => void;
  onHint: () => void;
  /** Guided collection can move the camera away from the final child hint. */
  repeatLastHint?: boolean;
  /** The illustrated identity cue, never the upload or a costumed hiding spot. */
  avatarUrl?: string;
  /** Landing demo: the question and the face, nothing else. */
  minimal?: boolean;
  findAny?: boolean;
  /** Compatibility with callers; unlocking belongs to the domain, not HUD copy. */
  findsRequiredToAdvance?: number;
  /** The next place is open: the button that goes there. Never folded away. */
  onAdvance?: () => void;
  /** The real destination: next place, or the adventure bag on the last board. */
  advanceLabel?: string;
  replay?: boolean;
  /** Public demo has no saved progress to protect or explain. */
  showReplayNote?: boolean;
  onReplay?: () => void;
}

/**
 * Only a keyboard's focus holds the card. A finger on the hint button focuses it
 * too in some browsers, and the card would then never fade.
 */
function keyboardFocus(el: Element): boolean {
  try { return el.matches(":focus-visible"); } catch { return false; }
}

/**
 * The search HUD: who to look for, the board's gold stars, the hint.
 *
 * One row is always there - the child's face, name and one star slot per hiding
 * spot with the ones already found lit, and the hint button. Only requested
 * hint details sit below and fold away once read (see `quiet`); the stars never do, because they are the
 * score a child keeps glancing at. What the WORLD has collected is not shown
 * here at all - inside a board, only that board's stars matter (Guy).
 *
 * The whole card is glass and does not stay (Guy, 2026-12-14): it shows as a
 * board opens and fades away after two seconds, leaving only the child's face
 * in the corner to bring it back. ScenePlayer decides when (`away`).
 */
export function MissionCard({ index, total, target, found, order, stars, trayRef, hintLevel, hintPulse, hintText, onHint, repeatLastHint = false, avatarUrl, childName, quiet = false, obscured = false, away = false, onReveal, onHold, onExpand, minimal = false, findAny = false, onAdvance, advanceLabel, replay = false, showReplayNote = true, onReplay }: Props) {
  const { g, tf } = useGameText();
  const hintDetailsId = useId();
  const hintDetailsRef = useRef<HTMLDivElement>(null);
  const focusHintDetails = useRef(false);
  const cardRef = useRef<HTMLElement>(null);
  const focusCard = useRef(false);
  // The handle was pressed from the keyboard: the handle itself goes, so focus
  // moves to the card's first button instead of dropping to the page.
  useLayoutEffect(() => {
    if (away || !focusCard.current) return;
    focusCard.current = false;
    cardRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [away]);
  // A keyboard-opened disclosure hands focus to its revealed words before
  // the next paint. Automatic hint changes never move focus.
  useLayoutEffect(() => {
    if (!quiet && focusHintDetails.current) {
      focusHintDetails.current = false;
      hintDetailsRef.current?.focus({ preventScroll: true });
    }
  }, [quiet]);
  const foundCount = Math.min(found.length, total);
  const lit = Math.min(stars ?? found.length, total);
  const remainingToFinish = Math.max(0, total - foundCount);
  const findingAnother = findAny && foundCount > 0 && remainingToFinish > 0;
  const title = findAny && remainingToFinish === 0 ? g.scene.allHidesFound
    : findingAnother ? tf(g.scene.findChildAgain, { name: childName })
      : tf(g.scene.findChild, { name: childName });
  const prompt = target?.qaPortraitUrl && remainingToFinish > 0 ? g.scene.qaDetectiveFind : title;
  const hasHintDetails = !minimal && hintLevel >= 1 && (!!hintText || !!target?.mission);
  const expandable = quiet && hasHintDetails && !!onExpand;
  void order;
  const hidden = obscured || away;
  return (<>
    <section
      ref={cardRef}
      className={`mission${expandable ? " mission--quiet" : ""}${findAny ? " mission--free" : ""}${obscured ? " mission--obscured" : ""}${away ? " mission--away" : ""}`}
      inert={hidden ? true : undefined}
      aria-hidden={hidden ? true : undefined}
      onFocus={onHold ? (event) => { if (keyboardFocus(event.target)) onHold(true); } : undefined}
      onBlur={onHold ? (event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onHold(false); } : undefined}
    >
      <div className="mission__top">
        {/* A native disclosure over the identity cue. Hint and the way forward
            are siblings, so their pointer and keyboard actions stay independent. */}
        {expandable ? <button
          type="button"
          className="mission__expand"
          aria-expanded={false}
          aria-controls={hintDetailsId}
          aria-label={g.scene.expandMission}
          onClick={(event) => {
            focusHintDetails.current = event.detail === 0;
            onExpand?.();
          }}
        /> : null}
        <div className="mission__thumb mission__thumb--face" aria-hidden>
          {avatarUrl ? (
            <Image src={avatarUrl} alt="" width={64} height={64} unoptimized className="mission__sprite mission__face" draggable={false} />
          ) : null}
        </div>
        <div className="mission__progress">
          {/* Keep the name alongside the face even when requested hint details fold. */}
          <h2 className="mission__text">{prompt}</h2>
          {replay ? <span className="mission__replay-label" title={showReplayNote ? g.replay.note : undefined}>{g.replay.label}</span> : null}
          {total > 1 ? <>
            {/* One gold star per hiding spot. A star flies in from the found child, and only then does its slot light. */}
            <StarTray ref={trayRef} lit={lit} total={total} size="sm" className="mission__stars" label={tf(g.stars.tray, { earned: foundCount, total })} />
            {!findAny ? <span className="mission__count">{tf(g.scene.missionOf, { n: index, total })}</span> : null}
          </> : null}
        </div>
        {minimal || remainingToFinish === 0 ? null : (
          // A word, not a lightbulb: an icon needs decoding, and the child asks a
          // grown-up anyway — the word is the design language (Guy).
          <button type="button" className={`mission__hintbtn${hintPulse ? " mission__hintbtn--pulse" : ""}`} onClick={onHint} aria-label={hintLevel >= 3 && !repeatLastHint ? g.scene.hintLast : g.scene.hint} title={g.scene.hint} disabled={(hintLevel >= 3 && !repeatLastHint) || !target}>
            {g.scene.hint}
          </button>
        )}
      </div>
      {hasHintDetails ? <div id={hintDetailsId} ref={hintDetailsRef} className="mission__body" hidden={quiet} tabIndex={-1}>
        {/* The authored mission names the place — "hiding behind the fallen
            log" — which is the answer, printed above the picture. It is the
            first hint now; until then the game only says who to look for. */}
        {!minimal && hintLevel >= 1 && target?.mission ? <p className="mission__hint">{target.mission}</p> : null}
        {!minimal && hintLevel >= 1 && hintText ? <p className="mission__hint"><Icon name="bulb" /> {hintText}</p> : null}
      </div> : null}
      {/* The way forward stays the gold one; playing this place again is the quieter choice beside it. */}
      {onAdvance ? (
        <button type="button" className="mission__continue" onClick={onAdvance}>
          {advanceLabel ?? g.scene.canContinue}
          <span className="fm-btn__arrow" aria-hidden>
            ➜
          </span>
        </button>
      ) : null}
      {onReplay ? <button type="button" className={onAdvance ? "mission__continue mission__continue--secondary" : "mission__continue"} onClick={onReplay}>{g.complete.again}</button> : null}
    </section>
    {/* While the card is away: the child's face, small, in the same corner - the one way back to it.
        A gold ring says the card is holding a way forward. */}
    {away && onReveal ? (
      <button
        type="button"
        className={`mission-handle${onAdvance || onReplay ? " mission-handle--go" : ""}${hintPulse ? " mission-handle--hint" : ""}${obscured ? " mission-handle--obscured" : ""}`}
        aria-label={g.scene.showMissionCard}
        inert={obscured ? true : undefined}
        aria-hidden={obscured ? true : undefined}
        onClick={(event) => {
          focusCard.current = event.detail === 0;
          onReveal(event.detail === 0);
        }}
      >
        <span className="mission-handle__face" aria-hidden>
          {avatarUrl ? <Image src={avatarUrl} alt="" width={64} height={64} unoptimized className="mission__sprite mission__face" draggable={false} /> : null}
        </span>
      </button>
    ) : null}
  </>);
}
