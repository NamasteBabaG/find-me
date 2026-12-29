import { Joy } from "./HomeArt";
import Link from "next/link";
import type { CSSProperties } from "react";
import type { SceneDefinition } from "@/domain/scene/schema";
import { PACKAGES, PACKAGE_ORDER, WORLD_PRICES, boardsFor, priceFor, type PackageTier, type PriceTable } from "@/domain/package";
import { formatMoney, pick, tf, type Currency, type Dictionary, type Locale } from "@/i18n";
import { Reveal } from "./Reveal";
import { WorldsCarousel, type CarouselWorld } from "./WorldsCarousel";
import { Icon, type IconName } from "@/ui/Icon";
import { StepArt } from "./StepArt";
import { SearchLevelArt } from "../create/SearchLevelChoice";
import { SEARCH_LEVELS } from "@/domain/search-level";

/** The colour grammar's chip run: one fixed order of the four gouache tints, for every row of icon chips on paper. */
const TINTS = ["sun", "aqua", "lavender", "coral"] as const;
const tint = (i: number) => `tint--${TINTS[i % TINTS.length]}`;
/** Birthday, a trip, grandparents, a holiday: drawn in the site's own icon family, never emoji (Guy, 2026-11-16). */
const OCCASION_ICONS: readonly IconName[] = ["cake", "plane", "heart", "candle"];
const TRUST_ICONS: readonly IconName[] = ["camera", "link", "search", "book"];

interface SectionProps {
  t: Dictionary;
  locale: Locale;
}

/* ─── Marquee: world chips ─── */
export function Marquee({ scenes, locale }: { scenes: SceneDefinition[]; locale: Locale }) {
  const items = scenes.map((s) => ({ key: s.slug, name: pick(s.name, locale), soon: !s.active }));
  const all = [...items, ...items];
  return (
    <div className="marquee" aria-hidden>
      <div className="marquee__track">
        {all.map((it, i) => (
          <span key={`${it.key}-${i}`} className={`chip${it.soon ? " chip--soon" : ""}`}>
            {it.name}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ─── What people wrote ─── */
export function Voices({ t, names }: { t: Dictionary; names: readonly string[] }) {
  const v = t.home.voices;
  if (!v.items.length) return null;
  return (
    <section id="voices" data-header-tone="lilac" className="voices band band--lilac" aria-labelledby="voices-title">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2 id="voices-title">{v.title}</h2>
        </Reveal>
        <ul className="voices__list" aria-labelledby="voices-title">
          {v.items.map((item, i) => (
            <li key={item.text} className="voice">
              <blockquote><span>{item.text}</span></blockquote>
              {names[i] ? <span className="voice__from">{names[i]}</span> : null}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ─── How it works ─── */
export function HowItWorks({ t }: SectionProps) {
  const h = t.home.how;
  return (
    <section id="how" data-header-tone="white" className="how band band--white">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{h.title}</h2>
        </Reveal>
        {/* One road, four stops: the list arrives as a group, its stops in order, and the road between them draws itself. */}
        <Reveal as="ol" className="steps">
          {h.steps.map((s, i) => (
            <li key={s.title} className="step" style={{ ["--i" as string]: i } as CSSProperties}>
              <span className="step__stop">
                <StepArt step={i} />
                <span className="step__num" aria-hidden>
                  {i + 1}
                </span>
              </span>
              <h3>{s.title}</h3>
              <p>{s.text}</p>
            </li>
          ))}
        </Reveal>
      </div>
      <Joy which="shore" />
    </section>
  );
}

/* ─── Explorers or Detectives: the wizard's two paths, shown before the parent meets them ─── */
export function Levels({ t }: { t: Dictionary }) {
  const l = t.create.level;
  return (
    <section id="levels" data-header-tone="mint" className="levels-sec band band--mint">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{l.title}</h2>
        </Reveal>
        <ul className="lv">
          {SEARCH_LEVELS.map((level, i) => (
            <Reveal as="li" key={level} className={`lv__card lv__card--${level}`} delay={i * 90}>
              <span className="lv__art" aria-hidden><SearchLevelArt level={level} /></span>
              <h3 className="lv__name">{l[level].name}</h3>
              <p className="lv__line">{l[level].line}</p>
              {/* How busy the search is, drawn, never a number: one step for Explorers, three for Detectives. */}
              <span className="lv__meter" aria-hidden>{[0, 1, 2].map(n => <i key={n} className={n === 0 || level === "detectives" ? "is-on" : undefined} />)}</span>
            </Reveal>
          ))}
        </ul>
        <p className="lv__same"><Icon name="check" strokeWidth={2.6} />{l.same}</p>
      </div>
    </section>
  );
}

/* ─── What's inside: six promises as one ruled table, each chip in the next tint of the run ─── */
const INSIDE_ORDER = ["three", "hints", "noFail", "replay", "bag", "link"] as const;
/** One picture per promise (a check on every card said nothing). */
const INSIDE_ICONS: readonly IconName[] = ["search", "bulb", "heart", "replay", "book", "family"];

export function Inside({ t }: SectionProps) {
  const s = t.home.inside;
  return (
    <section id="inside" data-header-tone="sea" className="fm-section band band--sea">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{s.title}</h2>
        </Reveal>
        <div className="features">
          {INSIDE_ORDER.map((key, i) => {
            const tile = s.tiles[key];
            return (
              <Reveal key={key} className="feature" delay={(i % 3) * 90}>
                <span className={`feature__icon ${tint(i)}`} aria-hidden>
                  <Icon name={INSIDE_ICONS[i] ?? "sparkle"} />
                </span>
                <h3>{tile.title}</h3>
                <p>{tile.text}</p>
              </Reveal>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/* ─── Gift ─── */
export function GiftSection({ t }: SectionProps) {
  const g = t.home.gift;
  return (
    <section id="gift" data-header-tone="lilac" className="gift-sec band band--lilac">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{g.title}</h2>
          <p className="fm-lead">{g.lead}</p>
        </Reveal>
        <div className="gift-grid">
          <Reveal className="gift-visual" delay={80}>
            <Joy which="present" />
            <div className="gift-box" aria-hidden>
              <span className="gift-box__ribbon" />
              <span className="gift-box__ribbon gift-box__ribbon--h" />
              <div className="gift-tag">
                <span className="fm-eyebrow">{g.tagEyebrow}</span>
                <strong>{g.tagName}</strong>
                <span className="fm-small">{g.tagFrom}</span>
              </div>
            </div>
            <ul className="gift-features">
              {g.features.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </Reveal>
          <ul className="occasions">
            {g.occasions.map((o, i) => (
              <Reveal as="li" key={o.title} className="occasion" delay={i * 90}>
                <span className="occasion__icon" aria-hidden>
                  <Icon name={OCCASION_ICONS[i] ?? "gift"} />
                </span>
                <h3>{o.title}</h3>
                <p>{o.text}</p>
              </Reveal>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

/* ─── Worlds ─── */
export function Worlds({ t, carousel }: { t: Dictionary; carousel: CarouselWorld[] }) {
  const w = t.home.worlds;
  return (
    <section id="worlds" data-header-tone="white" className="worlds-sec band band--white">
      {/* The night this section opens with, for the header above it (HeaderTone); the rest is light. */}
      <span className="worlds-sec__night" data-header-tone="night" aria-hidden />
      <Joy which="night" />
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{w.title}</h2>
          <p className="fm-lead">{w.lead}</p>
        </Reveal>
        <WorldsCarousel
          worlds={carousel}
          copy={{
            prev: w.prev,
            next: w.next,
            owned: w.owned,
            inTheMaking: w.inTheMaking,
          }}
        />
        <p className="wc__more fm-small">{w.moreSoon}</p>
      </div>
    </section>
  );
}

/* ─── Pricing ─── */
/**
 * One price per world (Guy, 2026-11-26): the first world and every world added later cost the same, so the offer is
 * one card, not a first-plus-each-additional pair. During the launch month the launch price is shown with the list
 * price struck beside it (src/lib/pricing.ts). Two or three worlds cost exactly that sum, so they appear only as
 * small links, and only when the purchase policy allows buying them together.
 */
export function Pricing({ t, locale, allowedTiers, currency, prices }: SectionProps & { allowedTiers: readonly PackageTier[]; currency: Currency;
  prices: { table: PriceTable; launch: boolean; launchUntilMs: number | null } }) {
  const p = t.home.pricing;
  const money = (amount: number) => formatMoney(amount, currency, locale);
  const bundles = PACKAGE_ORDER.filter(tier => tier !== "ONE_WORLD" && allowedTiers.includes(tier));
  return (
    <section id="pricing" data-header-tone="sea" className="pricing-sec band band--sea">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{p.title}</h2>
          <p className="fm-lead">{p.lead}</p>
        </Reveal>
        <Reveal className="offer offer--single">
          <div className="offer__first">
            <div className="offer__head">
              <h3>{p.perWorld}</h3>
              <span className="offer__prices">
                {prices.launch ? <span className="price-launch"><span className="price-launch__badge">{p.launchBadge}</span><s>{money(WORLD_PRICES[currency].first)}</s></span> : null}
                <span className="offer__price">{money(prices.table[currency].first)}</span>
              </span>
            </div>
            {prices.launch ? <p className="offer__launch">{tf(p.launchNote, { price: money(WORLD_PRICES[currency].first) })}</p> : null}
            <ul className="offer__feats">
              <li>{tf(p.feats.boards, { boards: boardsFor("ONE_WORLD") })}</li>
              <li>{p.passport}</li>
              <li>{p.feats.time}</li>
              <li>{p.feats.link}</li>
              <li>{p.feats.wrap}</li>
            </ul>
            <p className="offer__more-line">{p.sameForMore}</p>
            {allowedTiers.includes("ONE_WORLD") ? <Link href="/create" className="fm-btn fm-btn--lg">{p.start}</Link> : null}
            {bundles.length ? <div className="offer__bundles">{bundles.map(tier => <Link key={tier} href="/create" className="fm-btn fm-btn--secondary">
              {tf(p.bundle, { count: PACKAGES[tier].worldCount, price: money(priceFor(tier, currency, false, prices.table)) })}</Link>)}</div> : null}
          </div>
        </Reveal>
        <p className="fm-small fm-center" style={{ marginTop: "var(--space-3)" }}>
          {p.note}
        </p>
      </div>
    </section>
  );
}

/* ─── Trust ─── */
export function Trust({ t }: SectionProps) {
  const tr = t.home.trust;
  return (
    <section id="trust" data-header-tone="mint" className="trust-sec band band--mint">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{tr.title}</h2>
        </Reveal>
        <div className="trust">
          {tr.items.map((item, i) => (
            <Reveal key={item.title} className="trust__item" delay={i * 90}>
              <span className="trust__icon" aria-hidden>
                <Icon name={TRUST_ICONS[i] ?? "sparkle"} />
              </span>
              <h3>{item.title}</h3>
              <p>{item.text}</p>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ─── FAQ ─── */
export function Faq({ t }: SectionProps) {
  const f = t.home.faq;
  return (
    <section id="faq" data-header-tone="white" className="faq-sec band band--white">
      <div className="fm-container">
        <Reveal className="sec-head">
          <h2>{f.title}</h2>
        </Reveal>
        <Joy which="ask" />
        <Reveal className="faq">
          {f.items.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </Reveal>
      </div>
    </section>
  );
}
