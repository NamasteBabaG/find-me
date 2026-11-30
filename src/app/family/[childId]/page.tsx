import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import { requireQaAccess } from "@/lib/server/qa-access";
import { familySignInHref } from "@/lib/safe-redirect";
import { getI18n, getCurrency } from "@/i18n/server";
import { tf, formatMoney } from "@/i18n";
import { WORLD_PRICES } from "@/domain/package";
import { childHasPaidWorld } from "@/services/child-pricing.service";
import { getContainer } from "@/services/container";
import { familyAdventures } from "@/services/family-adventures.service";
import { backgroundWorkRunning } from "@/services/jobs-heartbeat.service";
import { SiteHeader, SiteFooter } from "@/ui/Shell";
import { Sticker } from "../FamilyParts";
import { AdventureCard, FamilyCompanion, type FamilyNewWorld } from "../FamilyCards";
import { FamilyWorldAccessError, ownerFamilyWorlds } from "@/services/family-worlds.service";
import { purchasingEnabled } from "@/lib/purchasing";
import { allWorlds } from "../../../../content/worlds";
import { pick } from "@/i18n";
import "../family.css";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.family.title, robots: { index: false, follow: false } };
}

/**
 * One child's place in the family area (Guy, 2026-10-01: the area felt odd and unfinished). Each adventure is its
 * map with the child standing where they are, and one way in; the passport is the small book beside it.
 */
export default async function ChildPage({ params, searchParams }: { params: Promise<{ childId: string }>; searchParams: Promise<{ friends?: string; world?: string }> }) {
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
  // The worlds this child can add, read the way the game's own world selector reads them (owner-fenced, from a paid
  // game). Named in the page's language. Only while purchasing is open; otherwise "explore" leads to the notice.
  const entry = child.adventures.find(a => a.ready);
  const newWorlds: FamilyNewWorld[] = entry && purchasingEnabled()
    ? await ownerFamilyWorlds(c, user.id, entry.gameId).then(result => result.worlds.filter(world => world.status === "available" && world.purchaseHref).map(world => {
      const definition = allWorlds().find(row => row.slug === world.worldSlug);
      return { slug: world.worldSlug, name: definition ? pick(definition.name, locale) : world.name, tagline: definition ? pick(definition.tagline, locale) : world.tagline, href: world.purchaseHref! };
    })).catch(error => {
      // The list is a shortcut, never the page: on any failure the child page still opens with "explore" alone.
      if (!(error instanceof FamilyWorldAccessError)) console.error("[family] new-world list unavailable", error instanceof Error ? error.message : error);
      return [];
    })
    : [];
  return <><SiteHeader user={user} isAdmin={isAdminEmail(user.email)} />
    <main className="fm-container family">
      <Link href="/family" className="family-back"><span className="fm-btn__arrow fm-btn__arrow--back" aria-hidden>➜</span>{f.back}</Link>
      <header className="family-hero">
        <Sticker url={child.avatarUrl} name={child.name} className="family-hero__sticker" />
        <div className="family-hero__copy"><h1>{child.name}</h1><p>{child.adventures.length === 1 ? f.countOne : tf(f.count, { n: child.adventures.length })}</p></div>
      </header>
      <div className="family-desk">
        <section className="family-desk__main" aria-label={tf(f.open, { name: child.name })}>
          {child.adventures.length === 0 ? <p className="fm-lead">{f.noAdventures}</p> : null}
          {child.adventures.map((adventure, i) => <AdventureCard key={adventure.gameId} adventure={adventure} child={child} t={t} eager={i === 0} friendIntent={query.friends === adventure.gameId ? query.world ?? null : null} backgroundWork={backgroundWork} />)}
        </section>
        <FamilyCompanion child={child} t={t} returningPrice={continuation ? formatMoney(WORLD_PRICES[currency].additional, currency, locale) : null} stamps={stamps} newWorlds={newWorlds} />
      </div>
    </main><SiteFooter /></>;
}
