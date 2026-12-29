"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n/client";
import { Button } from "./Button";
import { Icon } from "./Icon";

/**
 * Sharing a finished game in one tap, wherever a parent meets it: the phone's own share sheet, or the link copied
 * where there is none. Only ever drawn for the game's owner. Replacing the link stays on the game's page.
 */
export function ShareGame({ playUrl, childName, hint = true }: { playUrl: string; childName: string; hint?: boolean }) {
  const { t, tf } = useI18n(), l = t.library.share;
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; if (timer.current) clearTimeout(timer.current); };
  }, []);
  async function share() {
    if (timer.current) clearTimeout(timer.current);
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: tf(l.shareTitle, { name: childName }), text: tf(l.shareText, { name: childName }), url: playUrl });
        return;
      } catch (error) {
        // The parent closed the sheet. Anything else falls through to copying the link.
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(playUrl);
      if (!mounted.current) return;
      setState("copied");
      timer.current = setTimeout(() => setState("idle"), 3000);
    } catch {
      if (mounted.current) setState("failed");
    }
  }
  return (
    <div className="share-game">
      <Button type="button" variant="secondary" block onClick={() => void share()}>
        <Icon name={state === "copied" ? "check" : "share"} />
        {state === "copied" ? l.copied : l.send}
      </Button>
      {hint ? <p className="share-game__hint">{l.hint}</p> : null}
      <span className="visually-hidden" role="status">{state === "copied" ? l.copied : ""}</span>
      {state === "failed" ? (
        <>
          <p className="fm-small" role="alert">{l.copyFailed}</p>
          <input className="fm-input" dir="ltr" value={playUrl} readOnly autoFocus onFocus={(event) => event.currentTarget.select()} aria-label={l.linkAria} />
        </>
      ) : null}
    </div>
  );
}
