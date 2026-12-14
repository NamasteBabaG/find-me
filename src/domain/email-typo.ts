/**
 * Catch an email domain that is plainly mistyped before money is taken.
 *
 * A paying parent typed "gmail.comb" (2026-12-14): the order went through and the game's mail could never
 * arrive. This only answers for domains that cannot be what the parent meant: a big mail provider with a
 * slip in its name or ending, or an ending that does not exist ("con", "comb"). Any other domain, a
 * company's own included, is left alone. Pure: no I/O.
 *
 * The parent cannot pay past an offer, and taking a wrong one sends the game to a stranger's mailbox
 * (yahoo.co.jp was offered yahoo.com, 2026-12-14). So a slipped name is only ever corrected to a domain
 * in KNOWN, and a provider's exact name with a real country ending is the parent's own.
 */

/** Real, common mail domains. Anything here is accepted as typed. */
const KNOWN = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.co.il", "hotmail.co.uk", "hotmail.fr", "outlook.com", "outlook.co.il",
  "live.com", "live.co.uk", "msn.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "rocketmail.com", "icloud.com", "me.com", "mac.com",
  "walla.co.il", "walla.com", "aol.com", "protonmail.com", "proton.me", "email.com", "mail.com", "gmx.com", "gmx.net",
  "bezeqint.net", "netvision.net.il", "012.net.il", "zahav.net.il", "cloud.com",
]);

/** Providers whose name is long enough that one slip still points at them unambiguously. */
const PROVIDERS = ["gmail", "hotmail", "outlook", "yahoo", "icloud"] as const;

/** Providers with a single mail domain: their exact name with any other ending cannot be real. */
const SINGLE_DOMAIN: Record<string, string> = { gmail: "gmail.com", icloud: "icloud.com" };

/** Endings that are not real top-level domains but are one key away from one. */
const ENDINGS: Record<string, string> = {
  con: "com", cmo: "com", comb: "com", comm: "com", coom: "com", cpm: "com", ocm: "com", vom: "com", xom: "com", cim: "com", comn: "com",
  "co.i": "co.il", "co.ill": "co.il", "co.li": "co.il", "co.ik": "co.il",
};

/** Optimal string alignment distance: insertions, deletions, substitutions and one swap of neighbours. */
function distance(a: string, b: string): number {
  const w = b.length + 1;
  const d = new Array<number>((a.length + 1) * w).fill(0);
  const at = (i: number, j: number) => d[i * w + j] ?? 0;
  for (let i = 0; i <= a.length; i++) d[i * w] = i;
  for (let j = 0; j <= b.length; j++) d[j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, at(i - 2, j - 2) + 1);
      d[i * w + j] = best;
    }
  }
  return at(a.length, b.length);
}

/** The address the parent most likely meant, or null when the domain is fine or not ours to judge. */
export function emailTypoSuggestion(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).trim().toLowerCase();
  if (!domain || KNOWN.has(domain)) return null;
  const dot = domain.indexOf(".");
  const label = dot === -1 ? domain : domain.slice(0, dot);
  const ending = dot === -1 ? "" : domain.slice(dot + 1);

  const fixed = ENDINGS[ending];

  for (const name of PROVIDERS) {
    // A single-domain provider's exact name with an ending that is not its own ("gmail.co.il").
    // hotmail.de and yahoo.co.jp are real, so a many-country provider's exact name falls through.
    const home = SINGLE_DOMAIN[name];
    if (label === name && home) return `${local}@${home}`;
    // A slip in the name, corrected only to a real domain with the parent's own ending
    // ("hotmial.co.il", "gmial.con"). mail.ru and email.cz are one slip from gmail and stay theirs.
    if (label !== name && label.length >= 4 && distance(label, name) === 1) {
      const meant = `${name}.${fixed ?? ending}`;
      if (KNOWN.has(meant)) return `${local}@${meant}`;
    }
  }
  // An ending that does not exist, on any domain.
  if (fixed) return `${local}@${label}.${fixed}`;
  return null;
}
