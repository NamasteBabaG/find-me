"use client";

import { useCallback, useState } from "react";
import type { Shelf } from "@/domain/game/afterplay";
import type { Locale } from "@/i18n/config";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import ActivityDialog from "@/game/afterplay/ActivityDialog";
import "@/game/afterplay/afterplay.css";
import { openPilot } from "./actions";

export function PilotRoom({ locale }: { locale: Locale }) {
  const t = afterCopy[locale];
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => setShelf(null), []);
  return (
    <main className="fm-container fm-container--narrow fm-section fm-stack fm-stack--4">
      <img width={64} height={64} alt="" src="/og/logo.png" />
      <h1>{t.pilotTitle}</h1>
      <p>{t.pilotNotice}</p>
      {shelf ? <ActivityDialog current={shelf} local={[]} samplePrint locale={locale} close={close} /> :
        <form className="fm-stack fm-stack--2" method="post" onSubmit={async e => {
          e.preventDefault();
          if (busy) return;
          const form = e.currentTarget;
          setBusy(true);
          setError(false);
          try {
            const data = await openPilot(String(new FormData(form).get("review") ?? ""));
            form.reset();
            setShelf(data);
            setError(!data);
          } catch {
            setError(true);
          } finally {
            setBusy(false);
          }
        }}>
          <label htmlFor="review">{t.pilotCode}</label>
          <input className="fm-input" id="review" name="review" type="password" autoComplete="off" dir="ltr" required maxLength={64} />
          {error && <p role="alert">{t.pilotError}</p>}
          <button className="fm-btn" type="submit" disabled={busy}>{busy ? t.loading : t.parentOpen}</button>
        </form>}
    </main>
  );
}
