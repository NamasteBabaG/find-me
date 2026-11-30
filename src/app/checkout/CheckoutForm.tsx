"use client";

import { useActionState, useState } from "react";
import { Button } from "@/ui/Button";
import { Notice } from "@/ui/primitives";
import { useI18n } from "@/i18n/client";
import { errorText } from "@/i18n/errors";
import { checkoutAction, type ActionResult } from "../create/actions";
import Link from "next/link";
import { LEGAL_VERSION, serviceCopy } from "@/domain/legal";
import { Icon } from "@/ui/Icon";

/**
 * The pay half of the summary: the address the game goes to, the one tick the
 * law asks for with its terms beside it, and the button. Nothing else.
 */
export function CheckoutForm({ defaultEmail, priceLabel, outcome, gameId, draftGameId, lockedEmail = false }: { defaultEmail: string; priceLabel: string; outcome: "declined" | "cancelled" | null; gameId?: string; draftGameId?: string; lockedEmail?: boolean }) {
  const { t, tf, locale } = useI18n();
  const legal = serviceCopy[locale];
  const ck = t.create.checkout;
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(checkoutAction, null);
  // Held in state: React resets an uncontrolled form after its action returns, so a missing tick used to come
  // back with the typed address wiped (UX audit, 2026-11-30). The tick is held the same way.
  const [email, setEmail] = useState(defaultEmail);
  const [accepted, setAccepted] = useState(false);
  // The browser's own bubbles speak the browser's language (pilot QA: English on a Hebrew page), so the form
  // asks the server, which answers in the page's language, beside the field it is about.
  const failed = state && !state.ok ? state : null;
  const termsError = failed?.code === "TERMS_REQUIRED" ? errorText(t, failed) : null;
  const emailError = failed && !termsError ? errorText(t, failed) : null;
  return (
    <form action={action} noValidate className="fm-card summary__card summary__pay-card">
      {draftGameId ? <input type="hidden" name="draftGameId" value={draftGameId} /> : null}
      {gameId ? <input type="hidden" name="gameId" value={gameId} /> : null}
      {outcome === "declined" ? <Notice kind="warn">{ck.declined}</Notice> : outcome === "cancelled" ? <Notice kind="warn">{ck.cancelled}</Notice> : null}
      <div className="fm-field">
        <label htmlFor="email" className="fm-label">
          {ck.emailLabel}
        </label>
        <input id="email" name="email" type="email" className="fm-input" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required autoComplete="email" dir="ltr" readOnly={lockedEmail}
          aria-describedby={emailError ? "email-hint email-error" : "email-hint"} aria-invalid={emailError ? true : undefined} />
        <p id="email-hint" className="fm-hint">{ck.emailHint}</p>
        {emailError ? <p id="email-error" className="fm-error" role="alert">{emailError}</p> : null}
      </div>
      <input type="hidden" name="legalVersion" value={LEGAL_VERSION} />
      {/* The same tick as the photo consent: the product's sun box, not the browser's blue square. */}
      <label className="uploader__consent service-acceptance">
        <input type="checkbox" name="legalAccepted" value="1" required checked={accepted} onChange={(event) => setAccepted(event.target.checked)} aria-invalid={termsError ? true : undefined} aria-describedby={termsError ? "terms-error" : undefined} />
        <span className="uploader__tick" aria-hidden><Icon name="check" strokeWidth={3} /></span>
        <span>{legal.acceptance}</span>
      </label>
      {termsError ? <p id="terms-error" className="fm-error" role="alert">{termsError}</p> : null}
      <p className="summary__legal">{legal.checkoutNotice}</p>
      <ul className="summary__docs">
        <li><Link href="/cancellation">{legal.cancellation}</Link></li>
        <li><Link href="/terms">{legal.terms}</Link></li>
        <li><Link href="/privacy">{legal.privacy}</Link></li>
        <li><Link href="/support">{legal.support}</Link></li>
      </ul>
      <Button type="submit" size="lg" block loading={pending} className="summary__pay">
        {pending ? ck.openingPayment : tf(ck.pay, { price: priceLabel })}
      </Button>
    </form>
  );
}
