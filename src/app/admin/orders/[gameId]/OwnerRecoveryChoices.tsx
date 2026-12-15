"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { parseOneHideCap } from "@/domain/generation/one-hide-owner-recovery";
import type { Dictionary } from "@/i18n";
import { fillTemplate } from "@/lib/copy";
import { authorizeOneHideOwnerRecovery } from "../../one-hide-owner-action";

type HideOptions = { hideId: string; candidates: string[]; canRepair: boolean };
type Choice = { mode: "" | "saved" | "repair"; assetId: string; reason: string; cap: string };
type RecoveryCopy = Dictionary["adminOneHideRecovery"];

const emptyChoice: Choice = { mode: "", assetId: "", reason: "", cap: "" };
const adultTouch = { minBlockSize: "var(--touch-min)" };

export function OwnerRecoveryChoices({ gameId, hides, copy }: { gameId: string; hides: HideOptions[]; copy: RecoveryCopy }) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [confirmed, setConfirmed] = useState(false);
  function updateChoice(hideId: string, update: Partial<Choice>) {
    setChoices(current => ({ ...current, [hideId]: { ...(current[hideId] ?? emptyChoice), ...update } }));
    setConfirmed(false);
  }

  const complete = hides.length > 0 && hides.every(({ hideId, candidates, canRepair }) => {
    const choice = choices[hideId];
    if (choice?.mode === "saved") {
      const length = choice.reason.trim().length;
      return candidates.includes(choice.assetId) && length >= 10 && length <= 500;
    }
    return choice?.mode === "repair" && canRepair && parseOneHideCap(choice.cap) !== null;
  });
  const hasSaved = hides.some(hide => choices[hide.hideId]?.mode === "saved");
  const hasRepair = hides.some(hide => choices[hide.hideId]?.mode === "repair");

  return (
    <section className="fm-card fm-stack fm-stack--2">
      <h2>{copy.title}</h2>
      <p>{copy.scope}</p>
      <form action={authorizeOneHideOwnerRecovery} className="fm-stack fm-stack--2">
        <input type="hidden" name="gameId" value={gameId} />
        {hides.map(({ hideId, candidates, canRepair }, index) => {
          const choice = choices[hideId] ?? emptyChoice;
          return (
            <fieldset key={hideId} className="fm-stack fm-stack--1">
              <legend><bdi>{hideId}</bdi></legend>
              <input type="hidden" name="hideId" value={hideId} />
              {candidates.length ? (
                <label className="fm-row" style={adultTouch}>
                  <input type="radio" name={`mode.${index}`} value="saved" checked={choice.mode === "saved"}
                    onChange={() => updateChoice(hideId, { mode: "saved" })} required />{copy.choose}
                </label>
              ) : null}
              {canRepair ? (
                <label className="fm-row" style={adultTouch}>
                  <input type="radio" name={`mode.${index}`} value="repair" checked={choice.mode === "repair"}
                    onChange={() => updateChoice(hideId, { mode: "repair" })} required />{copy.repair}
                </label>
              ) : null}
              {candidates.map((id, i) => (
                <div className="fm-row" key={id}>
                  {choice.mode === "saved" ? (
                    <label className="fm-row" style={adultTouch}>
                      <input type="radio" name={`assetId.${index}`} value={id} checked={choice.assetId === id}
                        onChange={() => updateChoice(hideId, { assetId: id })} required />
                      {fillTemplate(copy.candidate, { number: String(i + 1) })}
                    </label>
                  ) : null}
                  <a href={`/api/assets/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer"
                    style={{ ...adultTouch, display: "inline-flex", alignItems: "center" }}>
                    {fillTemplate(copy.preview, { number: String(i + 1) })}
                  </a>
                </div>
              ))}
              {choice.mode === "saved" ? (
                <label>{copy.reason}
                  <textarea className="fm-input" name={`reason.${index}`} minLength={10} maxLength={500} value={choice.reason}
                    onChange={event => updateChoice(hideId, { reason: event.target.value })} required />
                </label>
              ) : null}
              {choice.mode === "repair" ? (
                <>
                  <p>{copy.paidScope}</p>
                  <label>{copy.cap}
                    <input className="fm-input" name={`cap.${index}`} type="text" inputMode="decimal" dir="ltr" value={choice.cap}
                      onChange={event => updateChoice(hideId, { cap: event.target.value })} required />
                  </label>
                </>
              ) : null}
            </fieldset>
          );
        })}
        {complete ? (
          <label className="fm-row" style={adultTouch}>
            <input type="checkbox" name="confirm" value="yes" checked={confirmed}
              onChange={event => setConfirmed(event.target.checked)} required />
            <span>{[hasSaved ? copy.confirmSaved : null, hasRepair ? copy.confirmRepair : null].filter(Boolean).join(" ")}</span>
          </label>
        ) : null}
        <QueueRecovery disabled={!complete || !confirmed} copy={copy} />
      </form>
    </section>
  );
}

function QueueRecovery({ disabled, copy }: { disabled: boolean; copy: RecoveryCopy }) {
  const { pending } = useFormStatus();
  return <button className="fm-btn fm-btn--sea" type="submit" disabled={disabled || pending}>{pending ? copy.queueing : copy.authorize}</button>;
}
