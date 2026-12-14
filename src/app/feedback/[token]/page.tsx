import type { ReactNode } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { feedbackChoices, tappedFeedbackLink, type Likeness } from "@/domain/feedback";
import { isLocale } from "@/i18n/config";
import { feedbackCopy } from "@/i18n/feedback";
import { dirOf, getDict, tf, type Locale } from "@/i18n";
import { getContainer } from "@/services/container";
import { feedbackForToken, readFeedbackToken, saveFeedback, unsubscribeFeedback } from "@/services/first-play-feedback.service";
import { getLocale } from "@/i18n/server";
import { Icon, LogoEyes, type IconName } from "@/ui/Icon";
import { optOutOfFeedback, submitFeedback } from "./actions";
import "./feedback.css";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

type Question = keyof typeof feedbackChoices;
/** The likeness answer as a three-dot scale, the same one the email draws. */
const LIKENESS_LEVEL: Record<Likeness, number> = { very: 3, somewhat: 2, no: 1 };

/** The page wears the game's language and direction, whatever the visitor's own cookie says. */
function Shell({ locale, children }: { locale: Locale; children: ReactNode }) {
  const brand = getDict(locale).common.brand;
  return <main className="feedback" dir={dirOf(locale)} lang={locale}>
    <div className="feedback__inner">
      <Link href="/" className="fm-logo feedback__brand" aria-label={brand}>
        <span className="fm-logo__mark" aria-hidden><LogoEyes /></span>
        <span aria-hidden>{brand}</span>
      </Link>
      {children}
    </div>
  </main>;
}

/** A short message in place of the form: thanks, a link that has expired, the unsubscribe. */
function Message({ locale, icon, tone, title, text, children }: {
  locale: Locale; icon: IconName; tone: "done" | "quiet"; title: string; text?: string; children?: ReactNode;
}) {
  return <Shell locale={locale}>
    <section className="fm-card feedback__card feedback__message" aria-labelledby="feedback-title">
      <span className={`feedback__mark feedback__mark--${tone}`} aria-hidden><Icon name={icon} /></span>
      <h1 id="feedback-title">{title}</h1>
      {text ? <p className="fm-lead">{text}</p> : null}
      {children}
    </section>
  </Shell>;
}

export default async function FeedbackPage({ params, searchParams }: {
  params: Promise<{ token: string }>; searchParams: Promise<{ state?: string }>;
}) {
  const [{ token }, { state }, request] = await Promise.all([params, searchParams, headers()]);
  const c = getContainer();
  const tokenData = readFeedbackToken(c.secret, token);
  const tapped = !state && tappedFeedbackLink(request);
  if (tokenData?.kind === "optout") {
    if (tapped && await unsubscribeFeedback(c, token)) redirect(`/feedback/${token}?state=unsubscribed`);
    const account = await c.db.user.findUnique({ where: { id: tokenData.ownerId }, select: { feedbackOptOutAt: true, locale: true } });
    const locale = account && isLocale(account.locale) ? account.locale : await getLocale();
    const copy = feedbackCopy[locale];
    if (!account) return <Message locale={locale} icon="link" tone="quiet" title={copy.invalid} />;
    if (account.feedbackOptOutAt) return <Message locale={locale} icon="check" tone="done" title={copy.unsubscribed} />;
    return <Message locale={locale} icon="letter" tone="quiet" title={copy.unsubscribeTitle} text={copy.unsubscribeLead}>
      <form action={optOutOfFeedback.bind(null, token)}>
        <button className="fm-btn fm-btn--night feedback__action" type="submit">{copy.unsubscribe}</button>
      </form>
    </Message>;
  }
  const result = await feedbackForToken(c, token);
  const locale: Locale = result && isLocale(result.game.locale) ? result.game.locale : "he";
  const copy = feedbackCopy[locale];
  if (!result) return <Message locale={locale} icon="link" tone="quiet" title={copy.invalid} />;

  const capability = result.capability;
  // Email security previews also GET links. Only a browser navigation with
  // explicit user activation can record the vote or unsubscribe on arrival.
  if (state === "sent" && result.response.completedAt) {
    return <Message locale={locale} icon="check" tone="done" title={copy.doneTitle} text={copy.done} />;
  }
  if (tapped && capability.choice) {
    if (await saveFeedback(c, token)) redirect(`/feedback/${token}?state=answered`);
    return <Message locale={locale} icon="link" tone="quiet" title={copy.invalid} />;
  }

  const name = { name: result.childName };
  const selected = state ? result.response.likeness ?? capability.choice : capability.choice ?? result.response.likeness;
  // The answer from the email is already in: it is ticked, and the four that follow are numbered from one.
  const number = (index: number) => selected ? index : index + 1;
  return <Shell locale={locale}>
    <section className="fm-card feedback__card" aria-labelledby="feedback-title">
      <header className="feedback__head">
        <h1 id="feedback-title">{selected ? copy.followup : copy.title}</h1>
        <p className="fm-lead">{selected ? copy.followupLead : copy.titleLead}</p>
      </header>
      {state === "invalid" ? <p role="alert" className="fm-notice fm-notice--danger">{copy.saveError}</p> : null}
      <form action={submitFeedback.bind(null, token)} className="feedback__form">
        {(Object.keys(feedbackChoices) as Question[]).map((key, index) => {
          const labels: Record<string, string> = copy[`${key}Choices`];
          const answered = key === "likeness" && selected;
          return <fieldset className="feedback__q" key={key}>
            <legend className="feedback__legend">
              <span className={`feedback__num${answered ? " feedback__num--done" : ""}`} aria-hidden>
                {answered ? <Icon name="check" strokeWidth={3} /> : number(index)}
              </span>
              <span className="feedback__ask">{tf(copy[key], name)}</span>
              {key === "likeness" ? null : <span className="feedback__optional">{copy.optional}</span>}
            </legend>
            <div className="feedback__choices">
              {feedbackChoices[key].map(choice => (
                <label key={choice} className="feedback__choice">
                  <input name={key} value={choice} type="radio" defaultChecked={key === "likeness" && selected === choice} required={key === "likeness"} />
                  {key === "likeness"
                    ? <span className="feedback__meter" data-level={LIKENESS_LEVEL[choice as Likeness]} aria-hidden><i /><i /><i /></span>
                    : null}
                  <span>{tf(labels[choice] ?? "", name)}</span>
                </label>
              ))}
            </div>
          </fieldset>;
        })}
        <label className="feedback__q feedback__open">
          <span className="feedback__legend">
            <span className="feedback__num" aria-hidden><Icon name="pencil" /></span>
            <span className="feedback__ask">{copy.change}</span>
            <span className="feedback__optional">{copy.optional}</span>
          </span>
          <textarea name="change" maxLength={1000} rows={4} className="fm-input fm-textarea" />
        </label>
        <label className="feedback__contact">
          <input type="checkbox" name="contact" />
          <span className="feedback__tick" aria-hidden><Icon name="check" strokeWidth={3} /></span>
          <span>{copy.contact}</span>
        </label>
        <button type="submit" className="fm-btn fm-btn--lg feedback__action">{copy.submit}</button>
      </form>
    </section>
  </Shell>;
}
