import type { ReactNode } from "react";
import { getI18n } from "@/i18n/server";
import { tf } from "@/i18n";
import { SiteHeader, SiteFooter, Stepper } from "@/ui/Shell";
import { ScrollToTop } from "./ScrollToTop";
import { LinkButton } from "@/ui/Button";
import { purchaseAllowedFor, purchasingEnabled } from "@/lib/purchasing";
import { env } from "@/lib/env";
import type { Dictionary } from "@/i18n/dictionaries/en";
import { QaWizardSimulationNotice } from "./QaWizardSimulationNotice";
import { PrelaunchArt } from "./PrelaunchArt";
import Link from "next/link";
import { Icon } from "@/ui/Icon";

/** Before ordering opens: what is coming, and two real ways to see it now. A disabled button that does nothing read
 * as a broken site (2026-11-26); the demo is the honest next step. */
export function CreationPrelaunchNotice({ t, heading = "h1" }: { t: Dictionary; heading?: "h1" | "h2" }) {
  const Heading = heading;
  return <div className="prelaunch fm-stack fm-stack--3 fm-center">
    <PrelaunchArt />
    <Heading className="create__title">{t.create.prelaunch.title}</Heading>
    <p className="fm-lead">{t.create.prelaunch.lead}</p>
    <div className="prelaunch__actions">
      <LinkButton href="/#demo" size="lg">{t.nav.demo}</LinkButton>
      <LinkButton href="/#how" variant="secondary" size="lg">{t.nav.how}</LinkButton>
    </div>
  </div>;
}

export async function CreationPrelaunch({ user = null, isAdmin = false }: { user?: { email: string } | null; isAdmin?: boolean }) {
  const { t } = await getI18n();
  return <><SiteHeader user={user} isAdmin={isAdmin} />
    {/* A sky band that fills the screen down to the footer: a short page is not a stripe of paper above it. */}
    <main className="prelaunch-page band band--sky"><div className="fm-container fm-container--narrow"><CreationPrelaunchNotice t={t} /></div></main>
    <SiteFooter />
  </>;
}

/**
 * A step that shows a form is read at a form's width; a step that shows three
 * cards side by side is not. At 880px the world cards were 270px wide with a
 * 3:2 painting squeezed into each, and the checkout summary and its pay card
 * fought over the same 880. `width="mid"` gives those steps 1120px; the title
 * and lead stay a paragraph wide inside it.
 */
export async function CreateFrame({ step, title, lead, user, isAdmin, width = "narrow", children }: { step: number; title: string; lead?: ReactNode; user: { email: string } | null; isAdmin: boolean; width?: "narrow" | "mid"; children: ReactNode }) {
  if (!purchasingEnabled() || !purchaseAllowedFor(user?.email)) return <CreationPrelaunch user={user} isAdmin={isAdmin} />;
  const { t } = await getI18n();
  return (
    <>
      <ScrollToTop />
      <SiteHeader user={user} isAdmin={isAdmin} flow />
      <div className="create-page">
        <CreateBackdrop />
        <main className={`fm-container fm-container--${width} fm-section create create--${width}`}>
          {env().QA_WIZARD_MOCK === "on" ? <QaWizardSimulationNotice t={t} /> : null}
          <Stepper steps={t.create.steps} current={step} count={tf(t.common.stepOf, { n: step + 1, total: t.create.steps.length })} />
          <div className="create__head">
            <h1 className="create__title">{title}</h1>
            {lead ? <p className="fm-lead">{lead}</p> : null}
          </div>
          {children}
          <CreateAssurance t={t} photo={step !== 1} pay={step !== 3} />
        </main>
      </div>
      <SiteFooter compact />
    </>
  );
}

/** Facts under every step: what happens to the photo, who sees the card and how to cancel, where to ask (Guy, 2026-12-08).
 *  One note with three lines, not three cards. A step that already says one of them in place leaves it out here: the
 *  photo beside the upload, the card and the refund beside the pay button. */
function CreateAssurance({ t, photo, pay }: { t: Dictionary; photo: boolean; pay: boolean }) {
  const a = t.create.assurance;
  return (
    <aside className={photo && pay ? "create__assure" : "create__assure create__assure--two"} aria-label={a.label}>
      {/* The photo step says this in full beside the upload. */}
      {photo ? <div className="create__assure-item"><span className="create__assure-icon" aria-hidden><Icon name="lock" /></span>
        <p><strong>{a.photoTitle}</strong> {a.photoText}</p></div> : null}
      {pay ? <div className="create__assure-item"><span className="create__assure-icon" aria-hidden><Icon name="payment" /></span>
        <p><strong>{a.payTitle}</strong> {a.payText} <Link href="/cancellation">{a.refundLink}</Link></p></div> : null}
      <div className="create__assure-item"><span className="create__assure-icon" aria-hidden><Icon name="letter" /></span>
        <p><strong>{a.helpTitle}</strong> {a.helpText} <Link href="/support">{a.helpLink}</Link></p></div>
    </aside>
  );
}

/**
 * Desktop only: soft hills along the bottom of the step and the brand's eyes peeking from behind one, so a short step
 * sits in a small world instead of floating above the footer. Decoration, hidden from assistive technology.
 */
function CreateBackdrop() {
  return (
    <svg className="create-page__backdrop" viewBox="0 0 1440 200" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
      <path className="create-page__hill create-page__hill--far" d="M0 120Q240 40 480 96T960 80T1440 96V200H0z" />
      <g className="create-page__peek">
        <g transform="translate(1176 98) scale(1.6)">
          <ellipse className="create-page__eye" cx="10.5" cy="16" rx="6" ry="7.5" />
          <ellipse className="create-page__eye" cx="21.5" cy="16" rx="6" ry="7.5" />
          <circle className="create-page__pupil" cx="12.4" cy="17.4" r="2.9" />
          <circle className="create-page__pupil" cx="23.4" cy="17.4" r="2.9" />
        </g>
      </g>
      <path className="create-page__hill create-page__hill--near" d="M0 160Q300 104 640 144T1240 120Q1360 112 1440 128V200H0z" />
    </svg>
  );
}
