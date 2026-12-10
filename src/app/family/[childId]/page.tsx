import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import { requireQaAccess } from "@/lib/server/qa-access";
import { familySignInHref } from "@/lib/safe-redirect";
import { getI18n, getCurrency } from "@/i18n/server";
import { tf, formatMoney } from "@/i18n";
import { currentPrices } from "@/lib/pricing";
import { childHasPaidWorld } from "@/services/child-pricing.service";
import { getContainer } from "@/services/container";
import { familyAdventures } from "@/services/family-adventures.service";
import { backgroundWorkRunning } from "@/services/jobs-heartbeat.service";
import { SiteHeader, SiteFooter, Notice } from "@/ui/Shell";
import { removeFamilyChildAction } from "../actions";
import { DeleteControl } from "../DeleteControl";
import { Sticker } from "../FamilyParts";
import { AdventureCard, FamilyCompanion } from "../FamilyCards";
import "../family.css";

export const metadata = { robots: { index: false, follow: false } };

/**
 * One child's place in the family area (Guy, 2026-10-01: the area felt odd and unfinished). Each adventure is its
 * map with the child standing where they are, and one way in; the passport is the small book beside it.
 */
export default async function ChildPage({ params, searchParams }: { params: Promise<{ childId: string }>; searchParams: Promise<{ friends?: string; world?: string; deleted?: string }> }) {
  await requireQaAccess();
  const [user, { t, locale }, { childId }, currency, query] = await Promise.all([currentUser(), getI18n(), params, getCurrency(), searchParams]);
  if (!user) {
    const context = new URLSearchParams();
    if (typeof query.friends === "string") context.set("friends", query.friends);
    if (typeof query.world === "string") context.set("world", query.world);
    redirect(familySignInHref(`/family/${encodeURIComponent(childId)}${context.size ? `?${context}` : ""}`));
  }
  const c = getContainer();
  const child = (await familyAdventures(c, user.id, childId))[0];
  if (!child) notFound();
  const [continuation, backgroundWork] = await Promise.all([childHasPaidWorld(c.db, { ownerId: user.id, familyChildId: child.id }),
    child.adventures.some(a => !a.ready) ? backgroundWorkRunning(c.db) : Promise.resolve(false)]);
  const f = t.family;
  const stamps = child.adventures.filter(a => a.tracked).flatMap(a => a.worlds).reduce((sum, w) => ({ n: sum.n + w.stamped, total: sum.total + w.places }), { n: 0, total: 0 });
  return <><SiteHeader user={user} isAdmin={isAdminEmail(user.email)} />
    <main className="fm-container family">
      <Link href="/family" className="family-back"><span className="fm-btn__arrow fm-btn__arrow--back" aria-hidden>➜</span>{f.back}</Link>
      <header className="family-hero">
        <Sticker url={child.avatarUrl} name={child.name} className="family-hero__sticker" />
        <div className="family-hero__copy"><h1>{child.name}</h1><p>{child.adventures.length === 1 ? f.countOne : tf(f.count, { n: child.adventures.length })}</p></div>
      </header>
      <div className="family-desk">
        <section className="family-desk__main" aria-label={tf(f.open, { name: child.name })}>
          {query.deleted === "adventure" ? <Notice kind="success">{f.deletion.adventureDone}</Notice> : null}
          {query.deleted === "failed" ? <Notice kind="warn">{f.deletion.failed}</Notice> : null}
          {child.adventures.length === 0 ? <p className="fm-lead">{f.noAdventures}</p> : null}
          {child.adventures.map((adventure, i) => <AdventureCard key={adventure.gameId} adventure={adventure} child={child} t={t} eager={i === 0} friendIntent={query.friends === adventure.gameId ? query.world ?? null : null} backgroundWork={backgroundWork} />)}
          {/* A card with nothing left on it can go too. A child with any adventure keeps the card. */}
          {child.adventures.length === 0 ? <DeleteControl action={removeFamilyChildAction} fields={{ childId: child.id }} label={tf(f.deletion.childButton, { name: child.name })}
            title={tf(f.deletion.childTitle, { name: child.name })} lead={tf(f.deletion.childLead, { name: child.name })}
            confirm={f.deletion.confirm} cancel={f.deletion.cancel} close={f.deletion.close} className="family-delete family-delete--child" /> : null}
        </section>
        <FamilyCompanion child={child} t={t} returningPrice={continuation ? formatMoney(currentPrices().table[currency].additional, currency, locale) : null} stamps={stamps} />
      </div>
    </main><SiteFooter /></>;
}
