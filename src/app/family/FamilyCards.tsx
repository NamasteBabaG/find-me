import Link from "next/link";
import { tf, type Dictionary } from "@/i18n";
import type { FamilyAdventure, FamilyChild } from "@/services/family-adventures.service";
import { LinkButton } from "@/ui/Button";
import { ParentTools, type ParentToolsCopy } from "./ParentTools";
import { ToolIcon } from "@/game/components/ToolIcon";
import { Icon } from "@/ui/Icon";
import { WorldEmblem } from "@/ui/WorldEmblem";
import { currentWorld, MapGlimpse, PlaceRoute, StarTally, Sticker } from "./FamilyParts";

/** The share sheet's words, in the page's language. */
function parentToolsCopy(t: Dictionary, name: string): ParentToolsCopy {
  const s = t.family.share, l = t.library.share;
  return {
    list: tf(t.family.parentTools, { name }),
    share: l.title,
    sheetTitle: tf(s.title, { name }),
    game: { title: l.send, text: tf(s.game, { name }), preparing: s.preparing, shareTitle: tf(l.shareTitle, { name }), shareText: tf(l.shareText, { name }), copied: l.copied, copyFailed: l.copyFailed, linkAria: l.linkAria },
    friends: { title: t.friends.owner.share, text: s.friends },
    passport: { title: t.family.sharePassport, text: tf(s.passport, { name }) },
    settings: s.settings,
    manage: t.library.manage,
  };
}

/** `backgroundWork`: the scheduled tick is really running (jobs-heartbeat.service). Without it a world in preparation
 * moves only while its progress page is open, and the card says so instead of promising the server goes on alone. */
export function AdventureCard({ adventure, child, t, eager, friendIntent, backgroundWork = false }: { adventure: FamilyAdventure; child: FamilyChild; t: Dictionary; eager: boolean; friendIntent?: string | null; backgroundWork?: boolean }) {
  const f = t.family;
  const manage = <li><Link href={`/library/${adventure.gameId}`} className="parent-tool"><Icon name="pencil" /><span className="parent-tool__label">{t.library.manage}</span></Link></li>;
  if (!adventure.ready) {
    const state = adventure.preparation ?? "preparing";
    const copy = f.generationState[state];
    const hint = state === "preparing" && !backgroundWork ? f.generationState.preparing.hintOpenPage : copy.hint;
    return <article className="adventure adventure--preparing">
      <div className="adventure__wait" aria-hidden="true"><Sticker url={child.avatarUrl} name={child.name} /></div>
      <div className="adventure__body">
        <h2>{copy.title}</h2><p className="adventure__hint">{hint}</p>
        <div className="adventure__actions">{state === "attention" || state === "unavailable"
          ? <LinkButton href={`/support?order=${encodeURIComponent(adventure.gameId)}`} variant="secondary">{f.getHelp}</LinkButton>
          : <LinkButton href={`/creating/${adventure.gameId}`} variant="secondary">{t.library.viewProgress}</LinkButton>}</div>
        <ul className="parent-tools" aria-label={tf(f.parentTools, { name: child.name })}>{manage}</ul>
      </div>
    </article>;
  }
  const world = currentWorld(adventure);
  const friendWorlds = adventure.worlds.filter(world => adventure.shareableWorldSlugs.includes(world.slug));
  const play = `/family/${child.id}/play/${adventure.gameId}`;
  const finished = adventure.tracked && adventure.worlds.every(w => w.stamped === w.places);
  const started = adventure.tracked && adventure.worlds.some(w => w.stars > 0);
  const label = !adventure.tracked ? t.library.play : finished ? f.playAgain : started ? f.playContinue : f.playStart;
  return <article className="adventure">
    {/* The map opens the game too; the button below is its one announced way in. */}
    {world ? <Link href={play} className="adventure__map" tabIndex={-1} aria-hidden="true"><MapGlimpse world={world} avatarUrl={child.avatarUrl} name={child.name} eager={eager} /></Link> : null}
    <div className="adventure__body">
      <div className="adventure__title">
        <h2>{world?.name ?? adventure.title ?? f.untitledDraft}</h2>
        {world && adventure.tracked ? <StarTally found={world.stars} total={world.starsTotal} label={tf(f.stars, { n: world.stars, total: world.starsTotal })} /> : null}
      </div>
      {world && adventure.tracked ? <p className="adventure__progress"><PlaceRoute world={world} /><span>{tf(f.places, { n: world.stamped, total: world.places })}</span></p> : null}
      {world ? <p className="visually-hidden">{tf(f.currentPlace, { place: world.here.name })}</p> : null}
      {adventure.worlds.length > 1 ? <ul className="adventure__worlds">{adventure.worlds.map(w => <li key={w.slug} className={w === world ? "is-current" : adventure.tracked && w.stamped === w.places ? "is-done" : undefined}>{w.name}</li>)}</ul> : null}
      {/* The play button's hit area stretches over the whole card (fm-stretch): the card is the way in, and stays one link. */}
      <div className="adventure__actions"><LinkButton href={play} className="adventure__play fm-stretch">{label}</LinkButton></div>
      {/* The parent's controls: one share row that opens the sheet of everything a family can send, who found the
          child, then the game's own settings (UX audit, 2026-11-30; one share button, Guy 2026-12-01). */}
      <ParentTools gameId={adventure.gameId} childId={child.id} copy={parentToolsCopy(t, child.name)}
        friends={friendWorlds.length > 0 ? {
          worlds: friendWorlds.map(world => ({ slug: world.slug, name: world.name })),
          initialOpen: Boolean(friendIntent && friendWorlds.some(world => world.slug === friendIntent)),
          initialWorld: friendIntent ?? undefined,
        } : undefined} />
    </div>
  </article>;
}

/** A child's card: their map with them on it, their name, how far they've come. The whole card opens their page. */
export function ChildCard({ child, t, eager }: { child: FamilyChild; t: Dictionary; eager: boolean }) {
  const f = t.family;
  const playable = child.adventures.filter(a => a.ready && a.worlds.length > 0);
  // The adventure still under way, or the newest one once every place is stamped.
  const adventure = playable.find(a => a.tracked && a.worlds.some(w => w.stamped < w.places)) ?? playable[playable.length - 1];
  const world = adventure ? currentWorld(adventure) : undefined;
  const waiting = [...child.adventures].reverse().find(a => !a.ready);
  const line = world ? world.name : waiting ? f.generationState[waiting.preparation ?? "preparing"].title : f.noAdventures;
  return <Link href={`/family/${child.id}`} className="kid">
    {world ? <MapGlimpse world={world} avatarUrl={child.avatarUrl} name={child.name} eager={eager} /> : <span className="kid__wait" aria-hidden="true"><Sticker url={child.avatarUrl} name={child.name} /></span>}
    <div className="kid__body">
      <h2 className="kid__name">{child.name}</h2>
      <span className="kid__line">{line}</span>
      {world && adventure!.tracked ? <span className="kid__progress"><PlaceRoute world={world} />{tf(f.places, { n: world.stamped, total: world.places })}</span> : null}
      {world ? <span className="visually-hidden">{tf(f.currentPlace, { place: world.here.name })}</span> : null}
      <span className="kid__footer"><span>{tf(f.open, { name: child.name })}</span><span className="kid__go" aria-hidden="true"><span className="fm-btn__arrow">➜</span></span></span>
    </div>
  </Link>;
}

/** A world this child does not have yet, as a direct way to buy it (the same purchase page as the game's world selector). */
export type FamilyNewWorld = { slug: string; name: string; tagline: string; href: string };

/** The child's passport (and sharing it), and the entry to another adventure. */
export function FamilyCompanion({ child, t, returningPrice, stamps, newWorlds = [] }: { child: FamilyChild; t: Dictionary; returningPrice: string | null; stamps: { n: number; total: number }; newWorlds?: FamilyNewWorld[] }) {
  const f = t.family;
  return <aside className="family-desk__side">
    <div className="family-passport-stack">
      <Link href={`/family/${child.id}/passport`} className="family-passport">
        <span className="family-passport__crest" aria-hidden><Icon name="sparkle" /></span>
        <span className="family-passport__title">{tf(f.passport, { name: child.name })}</span>
        {stamps.total > 0 ? <span className="family-passport__count">{tf(f.stamps, stamps)}</span> : null}
        <span className="family-passport__open">{f.openPassport}</span>
      </Link>
      {/* Sharing the passport is one of the three choices behind the adventure's share row (?share=1 opens it). */}
    </div>
    <section className="family-more" aria-labelledby={`family-more-${child.id}`}>
      <span className="family-more__icon"><ToolIcon name="map" /></span>
      <h2 id={`family-more-${child.id}`}>{tf(f.more, { name: child.name })}</h2>
      <p>{f.moreLead}</p>
      {returningPrice !== null ? <p className="family-more__price">{tf(t.home.pricing.returning, { price: returningPrice })}</p> : null}
      {/* The worlds themselves, one tap from their purchase page, instead of a vague "explore" only. */}
      {newWorlds.length > 0 ? <ul className="family-more__worlds">{newWorlds.map(world => <li key={world.slug}>
        <Link href={world.href} className="family-more__world">
          <WorldEmblem slug={world.slug} className="family-more__emblem" />
          <span className="family-more__world-text"><strong>{world.name}</strong><span>{world.tagline}</span></span>
          <span className="fm-btn__arrow" aria-hidden>➜</span>
        </Link>
      </li>)}</ul> : null}
      <LinkButton href={`/create?child=${child.id}`} variant={newWorlds.length > 0 ? "ghost" : "secondary"}>{f.exploreMore}<span className="fm-btn__arrow" aria-hidden>➜</span></LinkButton>
    </section>
  </aside>;
}
