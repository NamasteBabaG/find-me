/**
 * Catch an email domain that is plainly mistyped before money is taken.
 *
 * A paying parent typed "gmail.comb" (2026-12-14): the order went through and the game's mail could never
 * arrive. This only answers for domains that cannot be what the parent meant: a big mail provider with a
 * slip in its name or ending, or an ending that does not exist ("con", "comb"). Any other domain, a
 * company's own included, is left alone. Pure: no I/O.
 */

/** Real, common mail domains. Anything here is accepted as typed. */
const KNOWN = new Set([
  "gmail.com", "googlemail.com", "hotmail.com", "hotmail.co.il", "hotmail.co.uk", "hotmail.fr", "outlook.com", "outlook.co.il",
  "live.com", "live.co.uk", "msn.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "rocketmail.com", "icloud.com", "me.com", "mac.com",
  "walla.co.il", "walla.com", "aol.com", "protonmail.com", "proton.me", "email.com", "mail.com", "gmx.com", "gmx.net",
  "bezeqint.net", "netvision.net.il", "012.net.il", "zahav.net.il",
]);

/** Providers whose name is long enough that one slip still points at them unambiguously. */
const PROVIDERS: Record<string, string> = {
  gmail: "gmail.com", hotmail: "hotmail.com", outlook: "outlook.com", yahoo: "yahoo.com", icloud: "icloud.com",
};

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

  // A provider's name, exact or one slip away, with any ending that is not its own.
  for (const [name, home] of Object.entries(PROVIDERS)) {
    if (label === name || (label.length >= 4 && distance(label, name) === 1)) return `${local}@${home}`;
  }
  // An ending that does not exist, on any domain.
  const fixed = ENDINGS[ending];
  if (fixed) {
    const suggestion = `${label}.${fixed}`;
    return `${local}@${suggestion}`;
  }
  return null;
}
