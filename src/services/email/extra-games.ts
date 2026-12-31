import type { EmailMessage } from "@/infra/email/types";
import type { Activity } from "@/domain/game/afterplay";
import { dirOf, tf, type Locale } from "@/i18n";
import { extraGamesMailCopy } from "@/i18n/extra-games-mail";
import { feedbackCopy } from "@/i18n/feedback";
import { escapeHtml } from "./html";
import { button, EMAIL_FONT, EMAIL_PALETTE as P, layout, paragraph } from "./templates";

const GAMES: readonly Activity[] = ["boards", "puzzle", "memory"];

/** The three games that opened at the end of the journey. They are already part of the game: no price, no offer, and
 * no link to a purchase may be added here, because that would make this a commercial message. */
export function extraGamesEmail(input: { to: string; locale: Locale; childName: string; gamesLink: string; unsubscribe: string }): EmailMessage {
  const m = extraGamesMailCopy[input.locale], vars = { name: input.childName };
  const start = dirOf(input.locale) === "rtl" ? "right" : "left", body = tf(m.body, vars);
  const games = GAMES.map(id => ({ id, name: m.games[id].name, text: tf(m.games[id].text, vars) }));
  const rows = games.map(({ id, name, text }) => `<tr>
        <td width="92" style="padding:8px 0;vertical-align:middle;"><img src="${escapeHtml(new URL(`/email/game-${id}.png`, input.gamesLink).href)}" width="84" height="72" alt="" role="presentation" style="display:block;border:0;"></td>
        <td style="padding:8px 0;padding-${start}:12px;text-align:${start};vertical-align:middle;font-family:${EMAIL_FONT};font-size:15px;line-height:22px;color:${P.text};"><b style="font-size:17px;line-height:24px;color:${P.ink};">${escapeHtml(name)}</b><br>${escapeHtml(text)}</td>
      </tr>`).join("");
  const list = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0;"><tr><td bgcolor="${P.panel}" style="background:${P.panel};border-radius:18px;padding:12px 18px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>
    </td></tr></table>`;
  const note = `<p style="margin:12px auto 0;max-width:400px;font-family:${EMAIL_FONT};font-size:14px;line-height:22px;color:${P.quiet};">${escapeHtml(m.signIn)}</p>`;
  const unsubscribe = feedbackCopy[input.locale].unsubscribe;
  return {
    to: input.to, tag: "extra-games", subject: tf(m.subject, vars),
    headers: { "List-Unsubscribe": `<${input.unsubscribe}>` },
    html: layout(input.locale, m.title, `${paragraph(body)}${list}<div style="margin-top:20px;">${paragraph(m.print, 16)}</div>${button(input.gamesLink, m.button)}${note}`,
      { brandMark: new URL("/og/logo.png", input.gamesLink).href, align: "center", preheader: body, footerLink: { href: input.unsubscribe, label: unsubscribe } }),
    text: [m.title, body, games.map(game => `${game.name}: ${game.text}`).join("\n"), m.print, `${m.button}\n${input.gamesLink}`, m.signIn,
      `${unsubscribe}\n${input.unsubscribe}`].join("\n\n"),
  };
}
