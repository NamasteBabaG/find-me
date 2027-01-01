"use client";

import { useActionState, useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/ui/Button";
import { Notice } from "@/ui/primitives";
import { useI18n } from "@/i18n/client";
import { errorText } from "@/i18n/errors";
import { checkoutAction, type CheckoutActionResult } from "../create/actions";
import Link from "next/link";
import { LEGAL_VERSION, serviceCopy } from "@/domain/legal";
import { Icon } from "@/ui/Icon";

/** True the first time this tab reaches the step for this draft. The mark stays in the tab and is never sent. */
function firstInTab(step: string, draft: string | undefined): boolean {
  try {
    const key = `findme_checkout_${step}_${draft ?? ""}`;
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, "1");
  } catch { /* storage is blocked: counted again on a reload */ }
  return true;
}

/**
 * The pay half of the summary: the address the game goes to, the one tick the
 * law asks for with its terms beside it, and the button. Nothing else.
 */
export function CheckoutForm({ defaultEmail, priceLabel, outcome, gameId, draftGameId, lockedEmail = false, counted = false }: { defaultEmail: string; priceLabel: string; outcome: "declined" | "cancelled" | null; gameId?: string; draftGameId?: string; lockedEmail?: boolean; counted?: boolean }) {
  const { t, tf, locale } = useI18n();
  const legal = serviceCopy[locale];
  const ck = t.create.checkout;
  const [state, action, pending] = useActionState<CheckoutActionResult | null, FormData>(checkoutAction, null);
  const [leaving, setLeaving] = useState(false);
  const openingPayment = pending || leaving;
  useEffect(() => {
    // The iframe policy belongs to the next document, so a soft navigation would keep the old frame-src.
    if (!state?.ok) return;
    setLeaving(true);
    window.location.assign(state.checkoutPage);
  }, [state]);
  useEffect(() => {
    // Back from the payment page can restore this one exactly as it was left: the button must work again.
    const restored = (event: PageTransitionEvent) => { if (event.persisted) setLeaving(false); };
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);
  // React resets a <form action={…}> once its action returns. A missing terms tick came back with the typed
  // address wiped, and the next press said the email was missing (two parents, 2026-12-14; first seen in the
  // UX audit of 2026-11-30). Submitting through onSubmit skips that reset, and the address and tick are held in
  // state so nothing the parent entered is lost after any error.
  const [email, setEmail] = useState(defaultEmail);
  const [accepted, setAccepted] = useState(false);
  const [, startTransition] = useTransition();
  // The address each press sent, and one the parent confirmed as typed after the typo check doubted it.
  const [submitted, setSubmitted] = useState<{ email: string; accepted: boolean } | null>(null);
  const [kept, setKept] = useState<string | null>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const termsInput = useRef<HTMLInputElement>(null);
  const keptNow = kept !== null && kept.trim().toLowerCase() === email.trim().toLowerCase() ? kept : null;
  // Anonymous counting, only where the server allows it: this screen was seen, or seen again after the payment page.
  const draft = gameId ?? draftGameId;
  useEffect(() => {
    const step = outcome ?? "opened";
    if (counted && firstInTab(step, draft)) fetch("/api/checkout/seen", { method: "POST", body: step, keepalive: true }).catch(() => {});
  }, [counted, outcome, draft]);
  const send = (data: FormData) => {
    if (counted && firstInTab("pressed", draft)) data.set("firstPress", "1");
    setSubmitted({ email: String(data.get("email") ?? ""), accepted: data.get("legalAccepted") === "1" });
    startTransition(() => action(data));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!openingPayment) send(new FormData(event.currentTarget));
  };
  // The browser's own bubbles speak the browser's language (pilot QA: English on a Hebrew page), so the form
  // asks the server, which answers in the page's language, beside the field it is about.
  const failed = !pending && state && !state.ok ? state : null;
  const termsError = failed?.code === "TERMS_REQUIRED" && accepted === submitted?.accepted ? errorText(t, failed) : null;
  const emailError = failed?.code === "INVALID_EMAIL" && email === submitted?.email ? errorText(t, failed) : null;
  const emailTypo = failed?.code === "EMAIL_TYPO" && email === submitted?.email ? errorText(t, failed) : null;
  const formError = failed && failed.code !== "TERMS_REQUIRED" && failed.code !== "INVALID_EMAIL" && failed.code !== "EMAIL_TYPO" ? failed : null;
  const inProgress = formError?.code === "CHECKOUT_IN_PROGRESS";
  useEffect(() => {
    if (emailError) emailInput.current?.focus();
    if (termsError) termsInput.current?.focus();
  }, [state, emailError, termsError]);
  // A plainly mistyped provider ("gmail.comb") is stopped before payment with the address we think was meant.
  // Shown only while the field still holds the address that was refused; one tap puts the suggestion in.
  const suggestion = emailTypo && typeof failed?.params?.suggestion === "string" && failed.params.suggestion !== email ? failed.params.suggestion : null;
  // The check is only a guess (a real xmail.com address was taken for gmail.com, 2026-12-15), so it never blocks:
  // beside the offer, the parent can keep the refused address. That exact address then goes back with every press
  // until the field changes, and the server skips the guess for it alone.
  const keep = (form: HTMLFormElement | null) => {
    if (!form) return;
    const data = new FormData(form);
    data.set("keptEmail", email);
    setKept(email);
    send(data);
  };
  return (
    <form onSubmit={submit} noValidate className="fm-card summary__card summary__pay-card">
      {draftGameId ? <input type="hidden" name="draftGameId" value={draftGameId} /> : null}
      {gameId ? <input type="hidden" name="gameId" value={gameId} /> : null}
      {outcome === "declined" ? <Notice kind="warn">{ck.declined}</Notice> : outcome === "cancelled" ? <Notice kind="warn">{ck.cancelled}</Notice> : null}
      <div className="fm-field">
        <label htmlFor="email" className="fm-label">
          {ck.emailLabel}
        </label>
        <input id="email" name="email" type="email" className="fm-input" ref={emailInput} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required autoComplete="email" dir="ltr" readOnly={lockedEmail}
          aria-describedby={emailError ? "email-hint email-error" : emailTypo ? "email-hint email-typo" : "email-hint"} aria-invalid={emailError ? true : undefined} />
        <p id="email-hint" className="fm-hint">{ck.emailHint}</p>
        {emailError ? <p id="email-error" className="fm-error" role="alert">{emailError}</p> : null}
        {emailTypo ? <p id="email-typo" className="fm-hint" role="alert">{emailTypo}</p> : null}
        {suggestion && !lockedEmail ? (
          <div className="fm-row">
            <Button type="button" variant="secondary" onClick={() => setEmail(suggestion)}>
              <bdi dir="ltr">{tf(ck.useSuggestion, { suggestion })}</bdi>
            </Button>
            <Button type="button" variant="ghost" disabled={pending} onClick={(event) => keep(event.currentTarget.form)}>
              {ck.keepTyped}
            </Button>
          </div>
        ) : null}
        {keptNow ? <input type="hidden" name="keptEmail" value={keptNow} /> : null}
      </div>
      <input type="hidden" name="legalVersion" value={LEGAL_VERSION} />
      {/* The same tick as the photo consent: the product's sun box, not the browser's blue square. */}
      <label className="uploader__consent service-acceptance">
        <input type="checkbox" name="legalAccepted" value="1" ref={termsInput} required checked={accepted} onChange={(event) => setAccepted(event.target.checked)} aria-invalid={termsError ? true : undefined} aria-describedby={termsError ? "terms-error" : undefined} />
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
      <div role="status" className={inProgress ? "fm-notice fm-notice--info" : "visually-hidden"}>
        {inProgress ? ck.paymentInProgress : null}
      </div>
      {formError && !inProgress ? <Notice kind="danger">{errorText(t, formError)}</Notice> : null}
      <Button type="submit" size="lg" block loading={openingPayment} className="summary__pay">
        {openingPayment ? ck.openingPayment : tf(ck.pay, { price: priceLabel })}
      </Button>
      <p className="summary__secure"><Icon name="lock" />{ck.secure}</p>
    </form>
  );
}
