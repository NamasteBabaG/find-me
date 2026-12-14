import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { feedbackChoices, tappedFeedbackLink } from "@/domain/feedback";
import { isLocale } from "@/i18n/config";
import { feedbackCopy } from "@/i18n/feedback";
import { tf } from "@/i18n";
import { getContainer } from "@/services/container";
import { feedbackForToken, readFeedbackToken, saveFeedback, unsubscribeFeedback } from "@/services/first-play-feedback.service";
import { getLocale } from "@/i18n/server";
import { optOutOfFeedback, submitFeedback } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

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
    const copy = feedbackCopy[account && isLocale(account.locale) ? account.locale : await getLocale()];
    return <main className="fm-container fm-container--narrow fm-section">
      {!account ? <h1>{copy.invalid}</h1> : account.feedbackOptOutAt ? <h1>{copy.unsubscribed}</h1> : <form action={optOutOfFeedback.bind(null, token)}>
        <button className="fm-btn" type="submit">{copy.unsubscribe}</button>
      </form>}
    </main>;
  }
  const result = await feedbackForToken(c, token);
  const locale = result && isLocale(result.game.locale) ? result.game.locale : "he";
  const copy = feedbackCopy[locale];
  const screen = (title: string) =>
    <main className="fm-container fm-container--narrow fm-section"><h1>{title}</h1></main>;
  if (!result) return screen(copy.invalid);

  const capability = result.capability;
  // Email security previews also GET links. Only a browser navigation with
  // explicit user activation can record the vote or unsubscribe on arrival.
  if (state === "sent" && result.response.completedAt) return screen(copy.done);
  if (tapped && capability.choice) {
    if (await saveFeedback(c, token)) redirect(`/feedback/${token}?state=answered`);
    return screen(copy.invalid);
  }

  const name = { name: result.childName };
  const selected = state ? result.response.likeness ?? capability.choice : capability.choice ?? result.response.likeness;
  return <main className="fm-container fm-container--narrow fm-section fm-stack fm-stack--3">
    <h1>{selected ? copy.followup : copy.title}</h1>
    {state === "invalid" ? <p role="alert">{copy.saveError}</p> : null}
    <form action={submitFeedback.bind(null, token)} className="fm-stack fm-stack--3">
      {(Object.keys(feedbackChoices) as (keyof typeof feedbackChoices)[]).map(key => (
        <fieldset className="fm-card fm-card--pad-3" key={key}>
          <legend>{tf(copy[key], name)}</legend>
          {feedbackChoices[key].map(choice => {
            const labels: Record<string, string> = copy[`${key}Choices`];
            return <label key={choice} className="fm-btn fm-btn--secondary">
              <input name={key} value={choice} type="radio" defaultChecked={key === "likeness" && selected === choice} required={key === "likeness"} />
              {tf(labels[choice] ?? "", name)}
            </label>;
          })}
        </fieldset>
      ))}
      <label className="fm-stack">
        {copy.change}
        <textarea name="change" maxLength={1000} rows={4} className="fm-input" />
      </label>
      <label className="fm-btn fm-btn--secondary"><input type="checkbox" name="contact" />{copy.contact}</label>
      <button type="submit" className="fm-btn">{copy.submit}</button>
    </form>
  </main>;
}
