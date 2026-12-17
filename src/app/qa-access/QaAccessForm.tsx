"use client";

import type { ReactNode } from "react";

/** The QA redirect keeps the invitation fragment in the browser. Native form
 * navigation normally loses it. Carry it through the 303 as a fragment only,
 * never as a form field, query, server redirect value or stored credential. */
export function QaAccessForm({ next, children }: { next: string; children: ReactNode }) {
  return (
    <form action="/qa-access/login" method="post" className="qa-access-form"
      onSubmit={event => {
        const hash = window.location.hash;
        const invitation = next === "/friends" && /^#gsr_[a-f0-9]{20}\.[A-Za-z0-9_-]{43}$/.test(hash);
        const games = ["/", "/he", "/en"].includes(next) && hash === "#extra-games";
        event.currentTarget.action = "/qa-access/login" + (invitation || games ? hash : "");
      }}>
      <input type="hidden" name="next" value={next} />
      {children}
    </form>
  );
}
