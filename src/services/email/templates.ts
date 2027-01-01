import type { EmailMessage } from "@/infra/email/types";
import { dirOf, getDict, tf, type Locale } from "@/i18n";
import { escapeHtml } from "./html";
import { feedbackCopy } from "@/i18n/feedback";
import { feedbackChoices, type Likeness } from "@/domain/feedback";
import type { ReadyMailHero } from "./ready-hero";
import { MINIMAL_NOTICE_KINDS, type TeamNoticeKind } from "@/domain/team-notices";

/**
 * Transactional emails in the recipient's language. Warm, one big button,
 * no marketing. Inline styles and tables only (email clients, Outlook too).
 * The only picture is the ready mail's cloud illustration (`ready-hero.ts`);
 * every message reads and works with pictures blocked.
 */
export const EMAIL_PALETTE = {
  page: "#FBF6EC",
  card: "#FFFFFF",
  ink: "#17162B",
  text: "#4D4B63",
  muted: "#8C89A3",
  sun: "#FFC53D",
  sunGlow: "rgba(245,178,27,0.32)",
  sunSoft: "#FFF2CC",
  panel: "#FFF8E8",
  /** The rim of a white answer card, and the empty dots of a scale. */
  /** Quiet words that must still be read (the unsubscribe, the forward note): --ink-3, AA on white and page. */
  quiet: "#6E6C81",
  rim: "#CBC9D8",
  line: "#D9D6E2",
};
const P = EMAIL_PALETTE;
export const EMAIL_FONT = "Rubik,'Segoe UI',Helvetica,Arial,sans-serif";
const FONT = EMAIL_FONT;

interface LayoutOptions {
  /** Static, public brand image, never a game or customer asset. */
  brandMark?: string;
  /** Inbox preview line, shown in the list and hidden in the message. */
  preheader?: string;
  /** Short messages read best centred; lists (the admin mail) keep the reading edge. */
  align?: "center" | "start";
  /** The mascot across the top of the card, and the world's name above the title. */
  hero?: ReadyMailHero;
  /** A short hello on a soft sun pill above the title, so the title can be the one thing that is asked. */
  kicker?: string;
  /** The title and `capLead` sit in a warm sun-soft cap across the top of the card (the gift mail). */
  cap?: boolean;
  /** One line under the title inside the cap. */
  capLead?: string;
  /** A quiet link under the footer line (the feedback mails' unsubscribe), in the footer's own ink. */
  footerLink?: { href: string; label: string };
}

/** The picture is decorative. Its world label stays readable when images are blocked. */
function heroRow(hero: ReadyMailHero): string {
  const tint = tintOf(hero);
  return `<tr><td bgcolor="${tint}" style="background:${tint};border-radius:28px 28px 0 0;padding:0;">
          <img src="${escapeHtml(hero.src)}" width="520" alt="" role="presentation" style="display:block;width:100%;max-width:520px;height:auto;border:0;outline:none;text-decoration:none;border-radius:28px 28px 0 0;font-family:${FONT};font-size:16px;line-height:24px;font-weight:700;color:${P.ink};">
        </td></tr>`;
}

/** A colour reaches a style attribute only as a plain hex value. */
const tintOf = (hero: ReadyMailHero) => /^#[0-9A-Fa-f]{6}$/.test(hero.tint) ? hero.tint : P.panel;

/** Which world this is, on a soft pill of the world's own colour. */
const worldPill = (hero: ReadyMailHero) =>
  `<p style="margin:0 0 14px;"><span style="display:inline-block;padding:6px 16px;border-radius:999px;background:${tintOf(hero)};font-family:${FONT};font-size:14px;line-height:20px;font-weight:700;color:${P.ink};">${escapeHtml(hero.worldTitle)}</span></p>`;

export function layout(locale: Locale, title: string, bodyHtml: string, options: LayoutOptions = {}): string {
  const t = getDict(locale);
  const dir = dirOf(locale);
  const start = dir === "rtl" ? "right" : "left";
  const align = options.align === "center" ? "center" : start;
  const preheader = options.preheader
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(options.preheader)}</div>`
    : "";
  const kicker = options.kicker
    ? `<p style="margin:0 0 14px;"><span style="display:inline-block;padding:6px 14px;border-radius:999px;background:${P.sunSoft};font-family:${FONT};font-size:14px;line-height:20px;font-weight:700;color:${P.ink};">${escapeHtml(options.kicker)}</span></p>`
    : "";
  const heading = `<h1 style="margin:0 0 12px;font-family:${FONT};font-size:28px;line-height:36px;font-weight:700;color:${P.ink};">${escapeHtml(title)}</h1>`;
  const cap = options.cap
    ? `<tr><td bgcolor="${P.sunSoft}" style="background:${P.sunSoft};border-radius:28px 28px 0 0;border-bottom:2px dashed ${P.sun};padding:32px 30px 26px;text-align:${align};">
          ${kicker}${heading.replace("margin:0 0 12px", "margin:0")}
          ${options.capLead ? `<p style="margin:10px auto 0;max-width:430px;font-family:${FONT};font-size:18px;line-height:28px;font-weight:700;color:${P.ink};">${escapeHtml(options.capLead)}</p>` : ""}
        </td></tr>`
    : "";
  const footerLink = options.footerLink
    ? `<br><a href="${escapeHtml(options.footerLink.href)}" style="display:inline-block;margin-top:6px;padding:6px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${P.quiet};text-decoration:underline;">${escapeHtml(options.footerLink.label)}</a>`
    : "";
  return `<!doctype html><html dir="${dir}" lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${P.page};">${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${P.page}" style="background:${P.page};"><tr><td align="center" style="padding:32px 14px 40px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="max-width:520px;font-family:${FONT};color:${P.ink};">
    <tr><td style="padding:0 6px 18px;text-align:${start};">
      ${options.brandMark ? `<img src="${escapeHtml(options.brandMark)}" width="40" height="40" alt="" role="presentation" style="border:0;vertical-align:middle;margin:0 6px;" /> ` : ""}<span style="display:inline-block;vertical-align:middle;font-size:17px;font-weight:700;color:${P.ink};">${t.common.brand}</span>
    </td></tr>
    <tr><td bgcolor="${P.card}" style="background:${P.card};border-radius:28px;box-shadow:0 14px 34px rgba(23,22,43,0.07);">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        ${options.hero ? heroRow(options.hero) : ""}${cap}
        <tr><td style="padding:${options.hero || options.cap ? "24px" : "28px"} 30px 32px;text-align:${align};">
          ${options.hero ? worldPill(options.hero) : ""}
          ${options.cap ? "" : kicker + heading}
          ${bodyHtml}
        </td></tr>
      </table>
    </td></tr>
    <tr><td style="padding:22px 12px 0;text-align:center;font-family:${FONT};font-size:12px;line-height:18px;color:${P.muted};">${t.email.footer}${footerLink}</td></tr>
  </table>
</td></tr></table>
</body></html>`;
}

/** A pill that stays a pill where it can, and a clear block everywhere else. Sun is the action; ink is the
 * gift mail's one call, which sits under a sun-soft cap where another sun would disappear. */
export function button(href: string, label: string, align: "center" | "start" = "center", tone: "sun" | "ink" = "sun"): string {
  const fill = tone === "ink" ? P.ink : P.sun;
  const glow = tone === "ink" ? "rgba(23,22,43,0.18)" : P.sunGlow;
  const color = tone === "ink" ? P.card : P.ink;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"${align === "center" ? ' align="center"' : ""} style="margin:24px ${align === "center" ? "auto" : "0"} 6px;"><tr><td bgcolor="${fill}" style="background:${fill};border-radius:999px;box-shadow:0 8px 18px ${glow};">
    <a href="${escapeHtml(href)}" style="display:inline-block;padding:16px 36px;font-family:${FONT};font-size:18px;line-height:22px;font-weight:700;color:${color};text-decoration:none;border-radius:999px;">${escapeHtml(label)}</a>
  </td></tr></table>`;
}

export const paragraph = (text: string, size = 17) =>
  `<p style="margin:0 auto;max-width:430px;font-family:${FONT};font-size:${size}px;line-height:${size + 10}px;color:${P.text};">${escapeHtml(text)}</p>`;

/** How much the character looked like the child, as a three-dot scale: drawn with a plain text glyph, never an
 * emoji (every phone draws those differently) and never a picture (the answers must read with images off). */
const LIKENESS_DOTS: Record<Likeness, number> = { very: 3, somewhat: 2, no: 1 };
const likenessMeter = (filled: number, end: "left" | "right", chip: string) =>
  `<span aria-hidden="true" style="display:inline-block;margin-${end}:12px;padding:0 6px 0 9px;border-radius:999px;background:${chip};font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:24px;letter-spacing:3px;color:${P.ink};vertical-align:1px;">${"●".repeat(filled)}<span style="color:${P.line};">${"●".repeat(3 - filled)}</span></span>`;

/**
 * One question, three answers: equal full-width rows, each one link (a single tap records the answer).
 * Only the warm answer is sun; the others are white cards with a quiet rim. The whole row is the link where a
 * client honours a block link; in Outlook the words are the link. Every row is at least 56px tall.
 */
function likenessChoices(choices: Array<{ href: string; label: string; choice: Likeness }>, start: "left" | "right"): string {
  const end = start === "right" ? "left" : "right";
  const rows = choices.map(({ href, label, choice }) => {
    const warm = choice === "very";
    const fill = warm ? P.sun : P.card;
    const rim = warm ? P.sun : P.rim;
    return `<tr><td style="padding:0 0 8px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${fill}" style="background:${fill};border:2px solid ${rim};border-radius:16px;${warm ? `box-shadow:0 8px 18px ${P.sunGlow};` : ""}">
        <a href="${escapeHtml(href)}" style="display:block;padding:14px 20px;font-family:${FONT};font-size:17px;line-height:24px;font-weight:700;color:${P.ink};text-decoration:none;text-align:${start};">${likenessMeter(LIKENESS_DOTS[choice], end, warm ? P.sunSoft : P.page)}${escapeHtml(label)}</a>
      </td></tr></table>
    </td></tr>`;
  }).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 12px;">${rows}</table>`;
}

const signature = (text: string, align: "center" | "start" = "start") =>
  `<p style="margin:16px 0 0;font-family:${FONT};font-size:15px;line-height:24px;font-weight:700;color:${P.ink};${align === "center" ? "text-align:center;" : ""}">${escapeHtml(text)}</p>`;

export function firstPlayFeedbackEmail(input: {
  to: string;
  locale: Locale;
  childName: string;
  links: { gift: string } | { choices: Record<Likeness, string> };
  unsubscribe: string;
}): EmailMessage {
  const text = feedbackCopy[input.locale];
  const vars = { name: input.childName };
  const links = input.links;
  const start = dirOf(input.locale) === "rtl" ? "right" : "left";
  const footerLink = { href: input.unsubscribe, label: text.unsubscribe };
  const unsubscribe = `${text.unsubscribe}\n${input.unsubscribe}`;
  const base = { to: input.to, tag: "first-play-feedback", headers: { "List-Unsubscribe": `<${input.unsubscribe}>` } } as const;

  if ("gift" in links) {
    const intro = tf(text.giftIntro, vars);
    const forward = `<p style="margin:18px auto 0;max-width:400px;font-family:${FONT};font-size:14px;line-height:22px;color:${P.quiet};">${escapeHtml(text.giftForward)}</p>`;
    return {
      ...base, subject: text.giftSubject,
      html: layout(input.locale, text.giftTitle,
        paragraph(text.giftAsk) + button(links.gift, text.open, "center", "ink") + forward + signature(text.signature, "center"),
        { align: "center", cap: true, capLead: intro, preheader: `${intro} ${text.giftAsk}`, footerLink }),
      text: [text.giftTitle, intro, text.giftAsk, `${text.open}\n${links.gift}`, text.giftForward, text.signature, unsubscribe].join("\n\n"),
    };
  }

  const question = tf(text.likeness, vars);
  const choices = feedbackChoices.likeness.map(choice => ({ choice, href: links.choices[choice], label: tf(text.likenessChoices[choice], vars) }));
  return {
    ...base, subject: tf(text.subject, vars),
    html: layout(input.locale, question,
      `<p style="margin:0;max-width:430px;font-family:${FONT};font-size:16px;line-height:24px;color:${P.text};">${escapeHtml(text.intro)}</p>` +
        likenessChoices(choices, start) + signature(text.signature),
      { align: "start", kicker: text.greeting, preheader: text.intro, footerLink }),
    text: [text.greeting, question, text.intro, ...choices.map(link => `${link.label}\n${link.href}`), text.signature, unsubscribe].join("\n\n"),
  };
}

/** No name, payment detail or capability. A reply reaches the usual support inbox. */
export function gameDelayedEmail(to: string, locale: Locale): EmailMessage {
  const m = getDict(locale).email.delayed;
  return { to, tag: "game-delayed", subject: m.subject,
    html: layout(locale, m.title, paragraph(m.body, 16) + `<div style="margin-top:16px;">${paragraph(m.next, 16)}</div>`, { preheader: m.body, align: "start" }),
    text: [m.title, m.body, m.next].join("\n\n") };
}

export function magicLinkEmail(input: { to: string; link: string; locale: Locale }): EmailMessage {
  const m = getDict(input.locale).email.magic;
  return {
    to: input.to,
    tag: "magic-link",
    subject: m.subject,
    html: layout(
      input.locale,
      m.title,
      `${paragraph(m.body, 16)}${button(input.link, m.button)}<p style="margin:14px auto 0;max-width:430px;font-family:${FONT};font-size:13px;line-height:20px;color:${P.muted};">${m.ignore}</p>`,
      { preheader: m.title, align: "center" },
    ),
    text: tf(m.text, { link: input.link }),
  };
}

/** `libraryLink` is absent when the game has no owner account to open a library for.
 * `helpLink` is the game's own help page (pilot QA, 2026-11-23: the mail named no way to help).
 * `hero` is the brand illustration and the game's world label (`readyMailHero`); without one the mail is text only. */
export function gameReadyEmail(input: { to: string; childName: string; playLink: string; libraryLink?: string; helpLink?: string; sceneCount: number; locale: Locale; playMode?: "find-any"; targetCount?: number; hero?: ReadyMailHero | null }): EmailMessage {
  const r = getDict(input.locale).email.ready;
  const vars = { name: input.childName, count: input.sceneCount, stars: input.targetCount ?? input.sceneCount * 5, play: input.playLink, library: input.libraryLink ?? "", help: input.helpLink ?? "" };
  const variableWorld = input.targetCount !== undefined && input.targetCount !== input.sceneCount * 5;
  const body = tf(input.playMode === "find-any" ? (variableWorld ? r.bodyVariable : r.bodyFive) : r.body, vars);
  const start = dirOf(input.locale) === "rtl" ? "right" : "left";
  // The game is the one call; managing it and getting help are named under it, in a quiet panel, each its own link.
  const link = (href: string, label: string) =>
    `<a href="${escapeHtml(href)}" style="display:inline-block;margin-${start === "right" ? "left" : "right"}:18px;padding:6px 0;font-family:${FONT};font-size:15px;line-height:24px;font-weight:700;color:${P.ink};text-decoration:underline;">${label}</a>`;
  const manage = input.libraryLink || input.helpLink
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;"><tr><td bgcolor="${P.panel}" style="background:${P.panel};border-radius:18px;padding:16px 18px;text-align:${start};">
        ${input.libraryLink ? `<p style="margin:0 0 6px;font-family:${FONT};font-size:14px;line-height:22px;color:${P.text};">${r.manageLead}</p>` : ""}
        ${input.libraryLink ? link(input.libraryLink, r.manage) : ""}${input.helpLink ? link(input.helpLink, r.help) : ""}
      </td></tr></table>`
    : "";
  return {
    to: input.to,
    tag: "game-ready",
    subject: tf(r.subject, vars),
    html: layout(input.locale, tf(r.title, vars), `${paragraph(body)}${button(input.playLink, r.button)}${manage}`, {
      preheader: body,
      align: "center",
      ...(input.hero ? { hero: input.hero } : {}),
    }),
    text: (input.playMode === "find-any" ? `${body}\n${r.text}` : r.text)
      .split("\n")
      .filter((line) => (input.libraryLink || !line.includes("{library}")) && (input.helpLink || !line.includes("{help}")))
      .map((line) => tf(line, vars))
      .join("\n"),
  };
}

/** kingdom-generation/v6: the world reached its hard ceiling and the order was refunded. */
export function gameRefundedEmail(input: { to: string; childName: string; locale: Locale }): EmailMessage {
  const r = getDict(input.locale).email.refunded;
  const vars = { name: input.childName };
  return {
    to: input.to,
    tag: "game-refunded",
    subject: tf(r.subject, vars),
    html: layout(input.locale, tf(r.title, vars), paragraph(r.body), { preheader: r.body, align: "center" }),
    text: tf(r.text, vars),
  };
}

/** Every notice the team receives (team-notices/v1, src/domain/team-notices.ts says who gets which). */
export type AdminAlertKind = TeamNoticeKind;

const ALERT_HEAD: Record<AdminAlertKind, { subject: string; lead: string }> = {
  // team-notices/v1 (Guy, 2026-11-26): every real order, and every movement of its money, to the team's inboxes.
  "order-paid": { subject: "🧾 הזמנה חדשה: העולם של {name}", lead: "התקבל תשלום על עולם חדש. ספק הסליקה אישר את התשלום, והעולם נכנס להכנה." },
  "order-duplicate-paid": { subject: "⚠️ תשלום כפול על העולם של {name}", lead: "התקבל תשלום נוסף על עולם שכבר שולם. שני התשלומים נשמרו, אבל המשחק לא ייווצר פעמיים. צריך להחזיר את התשלום הכפול מספק הסליקה או מהאדמין." },
  "order-refunded": { subject: "↩️ הוחזר כסף: העולם של {name}", lead: "ההזמנה של העולם הזה הוחזרה, והעולם נסגר. הפרטים למטה." },
  "cost-above-alert": { subject: "💸 העולם של {name} עבר $5", lead: "העלות המחויבת של העולם עברה את סף ההתראה של $5. העולם ממשיך לעבוד כרגיל. מה קורה בתקרה, כתוב בפרטים." },
  // kingdom-generation/v7 and world-cost-rule/v1 (Guy, 2026-11-20): stopped at the ceiling and held for him; no refund, no parent mail.
  "ceiling-held": { subject: "🛑 העולם של {name} נעצר בתקרה", lead: "העולם הגיע לתקרה בלי להשלים את כל המחבואים ונעצר: לא נקנה בשבילו שום דבר נוסף. לא בוצע החזר ולא נשלחה הודעה להורה. אפשר לנסות להציל אותו מהאדמין, או להחזיר משם את הכסף." },
  "ceiling-refunded": { subject: "↩️ העולם של {name} הגיע לתקרת $7 והוחזר", lead: "העולם הגיע לתקרה הקשיחה של $7 בלי להשלים את כל המחבואים. הוא נסגר וההזמנה הוחזרה אוטומטית; הודעה להורה נשלחת בנפרד. כדאי לבדוק באדמין מה עצר אותו." },
  "ceiling-notice-failed": { subject: "📭 הודעת ההחזר להורה של {name} לא נשלחה", lead: "ההחזר בתקרת $7 בוצע, אבל ההודעה להורה לא נשלחה אחרי שלושה ניסיונות. יש ליצור קשר עם ההורה." },
  "ready-mail-failed": { subject: "📭 מייל ״המשחק מוכן״ של {name} לא נשלח", lead: "המשחק מוכן ואפשר לשחק בו, אבל המייל להורה לא נשלח אחרי שלושה ניסיונות. אפשר לשלוח שוב מדף המשחק באדמין או ליצור קשר עם ההורה." },
  "generation-stalled": { subject: "⏳ עיכוב בהכנת משחק {order}", lead: "נדרשת בדיקת צוות." },
  "delivered-with-problems": { subject: "⚠️ המשחק של {name} נשלח עם בעיות", lead: "המשחק נשלח להורה בכל מקרה. אלה הבעיות שנמצאו לפני השליחה:" },
  "held-for-review": { subject: "🔎 המשחק של {name} ממתין לבדיקה", lead: "המשחק סיים עם בעיות ולא נשלח להורה: הוא מחכה לאדם. לפתוח באדמין, להסתכל על המחבואים, ולאשר או להריץ מחדש." },
  "generation-failed": { subject: "❌ יצירת המשחק של {name} נכשלה", lead: "הצינור נעצר בשגיאה והמשחק לא נשלח. לפתוח באדמין, לקרוא את השגיאה ולהריץ מחדש." },
  "needs-new-photo": { subject: "📷 המשחק של {name} צריך תמונה חדשה", lead: "אין תמונת מקור לצייר ממנה. ההורה רואה בקשה לתמונה חדשה בדף ההמתנה." },
  // payment-stuck/v1 (Keren, 2026-12-08): the parent may have paid while the order here is still unpaid. No name, no email.
  "payment-callback-rejected": { subject: "⚠️ אישור תשלום נדחה: הזמנה {order}", lead: "PayPlus שלחו אישור חתום על חיוב, והאתר דחה אותו. ייתכן שההורה חויב וההזמנה עדיין לא שולמה אצלנו. לבדוק בדשבורד של PayPlus ובאדמין." },
  "payment-stuck-charged": { subject: "⚠️ חיוב בלי הזמנה משולמת: הזמנה {order}", lead: "ההזמנה ממתינה לתשלום כבר זמן רב, ו־PayPlus מראים עבורה חיוב. ההורה כנראה חויב והעולם לא נכנס להכנה. לבדוק בדשבורד של PayPlus ובאדמין." },
  // production-hold/v1 (enrollment step 9): a paid production world of the new engine is held. Game id and codes only.
  "production-held": { subject: "🛑 עולם בייצור עצור: {order}", lead: "עולם ששולם בייצור, במנוע החדש, עצור ולא יתקדם לבד. הסיבה רשומה למטה. לא נקנה בשבילו דבר עד שהסיבה תיפתר. לפתוח באדמין ולטפל; אין לבקש מההורה אישור." },
};

/**
 * What the admins get when a game needs a look. Internal, Hebrew like the
 * admin area itself; the parent's mail is a different template and a different
 * recipient. `to` is filled in per admin by the sender.
 */
export function adminAlertEmail(input: {
  kind: AdminAlertKind;
  gameId: string;
  adminUrl: string;
  childName: string;
  ownerEmail: string | null;
  status: string;
  sceneCount: number;
  problems: string[];
  failedSpots: Array<{ where: string; attempts: number; reason: string }>;
  costCents: number | null;
  error?: string;
  stall?: { reason: string; minutes: number; reminder: boolean };
  /** The world's orders, one line each (amount, currency, state, dates). Only order notices carry them. */
  orders?: string[];
  /** The order a payment-stuck/v1 notice is about. */
  orderId?: string;
}): Omit<EmailMessage, "to"> {
  const head = ALERT_HEAD[input.kind];
  if (input.kind === "generation-stalled") {
    const stall = input.stall;
    const photo = input.status === "NEEDS_NEW_PHOTO";
    const copy = photo ? { subject: "ממתינים לקבלת תמונה חדשה · {order}", lead: "המשפחה התבקשה להעלות תמונה חדשה." } : head;
    return minimalAlertEmail({ gameId: input.gameId, adminUrl: input.adminUrl, status: input.status,
      problems: stall ? [photo ? `דקות מאז הבקשה: ${stall.minutes}` : `דקות מאז ההתקדמות האחרונה: ${stall.minutes}`, stall.reason] : [] },
      stall?.reminder ? { ...copy, subject: "תזכורת · " + copy.subject } : copy);
  }
  if (MINIMAL_NOTICE_KINDS.has(input.kind)) return minimalAlertEmail(input, head);
  const subject = tf(head.subject, { name: input.childName || input.gameId });
  const facts = [
    `משחק: ${input.gameId} · ${input.sceneCount} לוחות · סטטוס ${input.status}`,
    `הורה: ${input.ownerEmail ?? "אין כתובת"}`,
    ...(input.orders ?? []),
    `עלות עד עכשיו: ${input.costCents === null ? "לא ידועה" : `$${(input.costCents / 100).toFixed(2)}`}`,
  ];
  const problems = input.problems.map((p) => `• ${p}`);
  const spots = input.failedSpots.map((f) => `• ${f.where} — ${f.attempts} ניסיונות — ${f.reason || "בלי סיבה רשומה"}`);
  const error = input.error ? [`שגיאה: ${input.error}`] : [];
  const list = (title: string, lines: string[]) => (lines.length ? `<p style="font-size:14px;line-height:22px;margin:16px 0 4px;font-weight:700;">${title}</p><p style="font-size:14px;line-height:22px;margin:0;">${lines.map(escapeHtml).join("<br>")}</p>` : "");
  const html = layout(
    "he",
    subject,
    `<p style="font-size:16px;line-height:24px;">${head.lead}</p>
     ${list("פרטים", facts)}
     ${list("שגיאה", error)}
     ${list("מה נמצא", problems)}
     ${list("מחבואים שלא צוירו", spots)}
     ${button(input.adminUrl, "לפתוח באדמין", "start")}`,
  );
  const text = [subject, "", head.lead, "", ...facts, ...(error.length ? ["", ...error] : []), ...(problems.length ? ["", "מה נמצא:", ...problems] : []), ...(spots.length ? ["", "מחבואים שלא צוירו:", ...spots] : []), "", `לפתוח באדמין: ${input.adminUrl}`].join("\n");
  return { tag: "admin-alert", subject, html, text };
}

/** payment-stuck/v1: ids, the game's status, our own reason and the admin link. Never the child's name or the parent's email. */
function minimalAlertEmail(input: { gameId: string; adminUrl: string; status: string; problems: string[]; orderId?: string }, head: { subject: string; lead: string }): Omit<EmailMessage, "to"> {
  const subject = tf(head.subject, { order: input.orderId ?? input.gameId });
  const facts = [...(input.orderId ? [`הזמנה: ${input.orderId}`] : []), `משחק: ${input.gameId} · סטטוס ${input.status}`];
  const problems = input.problems.map((p) => `• ${p}`);
  const list = (title: string, lines: string[]) => (lines.length ? `<p style="font-size:14px;line-height:22px;margin:16px 0 4px;font-weight:700;">${title}</p><p style="font-size:14px;line-height:22px;margin:0;">${lines.map(escapeHtml).join("<br>")}</p>` : "");
  const html = layout("he", subject, `<p style="font-size:16px;line-height:24px;">${head.lead}</p>
     ${list("פרטים", facts)}
     ${list("מה נמצא", problems)}
     ${button(input.adminUrl, "לפתוח באדמין", "start")}`);
  const text = [subject, "", head.lead, "", ...facts, ...(problems.length ? ["", "מה נמצא:", ...problems] : []), "", `לפתוח באדמין: ${input.adminUrl}`].join("\n");
  return { tag: "admin-alert", subject, html, text };
}

/**
 * FM-PM-13 P1: the hourly retention run skipped items it could not handle. Internal and Hebrew, like the other team
 * notices. It names steps, ids and error kinds only: no child, no address, no error text.
 */
export function retentionFailedEmail(input: { failures: number; items: Array<{ step: string; id: string; error: string }>; adminUrl: string }): Omit<EmailMessage, "to"> {
  const subject = `מחיקה אוטומטית: ${input.failures} פריטים לא טופלו`;
  const lead = "הריצה השעתית של מחיקת המידע הישן דילגה על הפריטים האלה והמשיכה הלאה. עד שיטופלו, ייתכן שתמונות של ילדים נשמרות יותר זמן ממה שכתוב במדיניות הפרטיות.";
  const lines = input.items.map(item => `${item.step} · ${item.id} · ${item.error}`);
  const more = input.failures > input.items.length ? [`ועוד ${input.failures - input.items.length}. הרשימה המלאה נמצאת ביומן השרת.`] : [];
  const html = layout("he", subject,
    `<p style="font-size:16px;line-height:24px;">${escapeHtml(lead)}</p>
     <p style="font-size:14px;line-height:22px;margin:16px 0 4px;font-weight:700;">מה דולג</p>
     <p style="font-size:14px;line-height:22px;margin:0;">${[...lines, ...more].map(escapeHtml).join("<br>")}</p>
     ${button(input.adminUrl, "לפתוח באדמין", "start")}`);
  const text = [subject, "", lead, "", "מה דולג:", ...lines, ...more, "", `לפתוח באדמין: ${input.adminUrl}`].join("\n");
  return { tag: "admin-alert", subject, html, text };
}
