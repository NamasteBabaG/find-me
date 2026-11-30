"use client";

import { useState } from "react";
import type { GameConfig } from "@/domain/game/config";
import { sounds } from "../audio/sounds";
import { CelebrationOverlay } from "./CelebrationOverlay";
import { useGameText } from "../i18n";
import { Icon } from "@/ui/Icon";

/** The bow on the wrapped gift, in the ribbon's gold: two loops, two tails and a knot (it was the 🎀 emoji). */
function GiftBow() {
  return (
    <svg className="gift__bow-art" viewBox="0 0 64 48" aria-hidden="true" focusable="false">
      <path className="gift__bow-loop" d="M32 22C24 6 6 4 6 16s16 12 26 6zM32 22C40 6 58 4 58 16s-16 12-26 6z" />
      <path className="gift__bow-tail" d="M28 26 18 44l8-2 4 6 4-20zM36 26l10 18-8-2-4 6-4-20z" />
      <circle className="gift__bow-knot" cx="32" cy="23" r="6" />
    </svg>
  );
}

/**
 * Digital gift wrap -> cover with the child's sticker. The tap here is also
 * the browser's "user gesture" that unlocks audio.
 *
 * The parcel floats a little, wears a ribbon and a bow, and the button nudges
 * now and then so a four-year-old knows what to press. Tearing it makes a
 * whoosh; the cover arrives under a small shower of paper.
 */
export function GiftReveal({ config, onOpen }: { config: GameConfig; onOpen: () => void }) {
  const { g, tf } = useGameText();
  const [phase, setPhase] = useState<"wrapped" | "tearing" | "cover">("wrapped");
  const from = config.gift?.fromName;
  const message = config.gift?.message;
  const name = config.child.name;
  const findAny = config.scenes.every(scene => scene.playMode === "find-any");
  // Every number comes from the game itself: a fixed "five" or "three" was wrong for any other board shape.
  const perPlace = config.scenes[0]?.targets.length ?? 0;
  const uniform = config.scenes.every(scene => scene.targets.length === perPlace);
  const required = config.scenes[0] ? config.scenes[0].findsRequiredToAdvance ?? config.scenes[0].targets.length : 0;
  const uniformAdvance = config.scenes.every(scene => (scene.findsRequiredToAdvance ?? scene.targets.length) === required);
  const giftLead = !uniformAdvance || !findAny && !uniform ? g.gift.instructionsMixed
    : !findAny ? g.gift.lead : uniform ? g.gift.findAnyLead : g.gift.findAnyVariableLead;

  const tear = () => {
    sounds().unlock();
    sounds().play("whoosh");
    setPhase("tearing");
    setTimeout(() => setPhase("cover"), 700);
  };

  return (
    <div className="gift">
      {phase !== "cover" ? (
        <div className={`gift__wrap${phase === "tearing" ? " gift__wrap--tearing" : ""}`}>
          <div className="gift__glow" aria-hidden />
          <div className="gift__paper gift__paper--l" aria-hidden />
          <div className="gift__paper gift__paper--r" aria-hidden />
          <div className="gift__ribbon gift__ribbon--v" aria-hidden />
          <div className="gift__ribbon gift__ribbon--h" aria-hidden />
          <span className="gift__bow" aria-hidden><GiftBow /></span>
          <span className="gift__spark gift__spark--1" aria-hidden>✦</span>
          <span className="gift__spark gift__spark--2" aria-hidden>✦</span>
          <span className="gift__spark gift__spark--3" aria-hidden>✦</span>
          <div className="gift__tag">
            <p className="fm-eyebrow">{g.gift.eyebrow}</p>
            <h1 className="gift__title">{tf(g.gift.forName, { name })}</h1>
            {from ? <p className="gift__from">{tf(g.gift.from, { from })}</p> : null}
            <button type="button" className="fm-btn fm-btn--lg gift__btn" onClick={tear} disabled={phase === "tearing"}>
              <Icon name="gift" /> {g.gift.open}
            </button>
          </div>
        </div>
      ) : (
        <>
          <CelebrationOverlay kind="stars" small seed={7} />
          <div className="gift__cover">
            {/* The child says hello from the sticker: the first bubble of the game, before any search. */}
            <span className="gift__sticker">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={config.child.avatarUrl} alt="" className="fm-sticker gift__avatar" width={160} height={160} />
              <span className="bubble gift__hello" aria-hidden>{g.gift.hello}</span>
            </span>
            {/* The heading speaks first; "made for {name}" follows it as a plain line, not a small label above it
                (PRODUCT.md: no eyebrow labels over headings). */}
            <h1 className="gift__title gift__title--big">{tf(g.gift.title, { name })}</h1>
            <p className="gift__made">{tf(g.gift.made, { name })}</p>
            <p className="gift__lead">{tf(giftLead, { name, count: config.scenes.length, spots: perPlace, required, stars: config.scenes.reduce((sum, scene) => sum + scene.targets.length, 0) })}</p>
            {message ? <p className="gift__message">“{message}”</p> : null}
            <button type="button" className="fm-btn fm-btn--lg gift__btn" onClick={onOpen} autoFocus>
              <Icon name="map" /> {g.gift.start}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
