import Link from "next/link";
import type { Dictionary } from "@/i18n/dictionaries/en";
import { LanguageSwitcher } from "@/i18n/LanguageSwitcher";
import { HeaderTone } from "./HeaderTone";
import { LogoEyes } from "./Icon";

/** The account mark: a head and shoulders, in the toolbar's stroke language. */
function AccountMark() {
  return (
    <svg className="fm-header__account-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      <circle cx="12" cy="8.5" r="3.8" />
      <path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />
    </svg>
  );
}

/** Adult-facing page chrome. The game itself never shows this header. `clear`: the home page's, which starts with no
 *  ground of its own and takes the colour of the section behind it. `flow`: inside an order, where the only way on is
 *  the step itself: the logo, the language and the account, without the site's menu or a second "create a game". */
export function SiteHeaderContent({ t, user, isAdmin, clear = false, flow = false }: { t: Dictionary; user: { email: string } | null; isAdmin: boolean; clear?: boolean; flow?: boolean }) {
  const accountLabel = user ? t.common.myGames : t.common.signIn;
  return (
    <header className={`fm-header${clear ? " fm-header--clear" : ""}${flow ? " fm-header--flow" : ""}`}>
      <div className="fm-container fm-header__inner">
        <Link href="/" className="fm-logo" aria-label={t.common.brand} title={t.common.brand}>
          <span className="fm-logo__mark" aria-hidden>
            <LogoEyes />
          </span>
          <span className="fm-logo__word" aria-hidden>
            {t.common.brand}
          </span>
        </Link>
        {flow ? null : <nav className="fm-nav fm-nav--main" aria-label={t.nav.main}>
          <Link href="/#demo">{t.nav.demo}</Link>
          <Link href="/#how">{t.nav.how}</Link>
          <Link href="/#gift">{t.nav.gift}</Link>
          <Link href="/#pricing">{t.nav.pricing}</Link>
          {isAdmin ? <Link href="/admin/orders">{t.common.admin}</Link> : null}
        </nav>}
        <div className="fm-header__cta">
          <LanguageSwitcher />
          {/* The way back to a game already bought. It used to be hidden below
              860px, which left a parent on a phone with no route to their
              library except the foot of a very long page. It stays; on a
              narrow header it is the mark alone, with its name still read. */}
          <Link href="/family" className="fm-header__account" aria-label={accountLabel} title={accountLabel}>
            <AccountMark />
            <span className="fm-header__account-label">{accountLabel}</span>
          </Link>
          {flow ? null : <Link href="/create" className="fm-btn fm-btn--sm">
            {t.common.createGame}
          </Link>}
        </div>
      </div>
      {clear ? <HeaderTone /> : null}
    </header>
  );
}
