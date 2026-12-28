import { dirOf, getDict, tf, type Locale } from "@/i18n";
import type { EmailMessage } from "@/infra/email/types";
import { escapeHtml } from "./html";

interface OwnerArtEmailContext {
  to: string;
  locale: Locale;
  gameId: string;
  /** Localized title from the trusted board catalog. */
  boardTitle: string;
  /** The question is about the base character, not about one hiding spot. */
  sheet?: true;
}

export interface OwnerArtChoiceEmailInput extends OwnerArtEmailContext {
  /** The caller must authenticate the GAME asset and limit delivery to the authorized owner. */
  candidates: readonly {
    /** A PNG prepared from the authorized game illustration and its board context. */
    attempt: number;
    image: Buffer;
    mediaType: "image/png";
    reason: string;
    link: string;
  }[];
  /** One more painting, when the owner may ask for it. */
  retryLink?: string;
  stopLink: string;
}

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
/** Every try that may be offered: five paintings of a hide, or six base characters. */
const MAX_PICTURES = 6;
const ATTACHMENT_LIMIT = 40_000_000; // Resend's total size limit after Base64 encoding.
const FONT = "Rubik,'Segoe UI',Helvetica,Arial,sans-serif";
const COLORS = { paper: "#FBF6EC", white: "#FFFFFF", ink: "#17162B", body: "#4D4B63",
  line: "#D9D6E2", sun: "#FFC53D", berry: "#C93A58" } as const;

function confirmationUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Owner art choice requires HTTPS confirmation links");
  return url;
}

function choiceButton(url: URL, label: string, tone: "approve" | "retry" = "approve"): string {
  const background = tone === "retry" ? COLORS.white : COLORS.sun;
  const border = tone === "retry" ? COLORS.ink : COLORS.sun;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td align="center" bgcolor="${background}" style="background:${background};border:1px solid ${border};border-radius:24px;">
      <a href="${escapeHtml(url.href)}" style="display:block;padding:14px 12px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;color:${COLORS.ink};text-decoration:none;border-radius:24px;">${escapeHtml(label)}</a>
    </td>
  </tr></table>`;
}

/** The last row of every notice: one more try, then stopping as a small link nobody presses by mistake. */
function closingRow(copy: { retry: string; stop: string; confirmation: string }, stop: URL, retry: URL | null): string {
  return `<tr><td style="padding-top:16px;border-top:1px solid ${COLORS.line};">
    ${retry ? choiceButton(retry, copy.retry, "retry") : ""}
    <p style="margin:12px 0 0;font-size:14px;line-height:22px;color:${COLORS.body};">${escapeHtml(copy.confirmation)}</p>
    <p style="margin:12px 0 0;font-size:14px;line-height:48px;"><a href="${escapeHtml(stop.href)}" style="color:${COLORS.berry};">${escapeHtml(copy.stop)}</a></p>
  </td></tr>`;
}

const closingText = (copy: { retry: string; stop: string; confirmation: string }, stop: URL, retry: URL | null) =>
  [...(retry ? [`${copy.retry}\n${retry.href}`] : []), copy.confirmation, `${copy.stop}\n${stop.href}`];

function ownerArtEmail(
  input: OwnerArtEmailContext,
  copy: { subject: string; title: string; body: string },
  rows = "",
  additionalText: readonly string[] = [],
): EmailMessage {
  const dictionary = getDict(input.locale);
  const labels = dictionary.email.ownerArtChoice;
  const subject = tf(copy.subject, { board: input.boardTitle });
  const dir = dirOf(input.locale);
  const align = dir === "rtl" ? "right" : "left";
  const html = `<!doctype html><html lang="${input.locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
  <body style="margin:0;padding:0;background:${COLORS.paper};">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.paper}"><tr><td align="center" style="padding:16px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="max-width:520px;font-family:${FONT};color:${COLORS.ink};text-align:${align};">
        <tr><td style="padding:0 4px 12px;font-size:17px;font-weight:700;">${escapeHtml(dictionary.common.brand)}</td></tr>
        <tr><td bgcolor="${COLORS.white}" style="background:${COLORS.white};border-radius:24px;padding:20px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}">
            <tr><td style="padding-bottom:16px;">
              <h1 style="margin:0 0 8px;font-size:25px;line-height:32px;">${escapeHtml(copy.title)}</h1>
              <p style="margin:0 0 12px;font-size:16px;line-height:24px;color:${COLORS.body};">${escapeHtml(copy.body)}</p>
              <p style="margin:0;font-size:14px;line-height:22px;color:${COLORS.body};">${escapeHtml(labels.game)} <span dir="ltr">${escapeHtml(input.gameId)}</span><br>${escapeHtml(labels.board)} ${escapeHtml(input.boardTitle)}<br>${escapeHtml(labels.admin)}</p>
            </td></tr>
            ${rows}
          </table>
        </td></tr>
      </table>
    </td></tr></table>
  </body></html>`;
  const details = `${labels.game} ${input.gameId}\n${labels.board} ${input.boardTitle}\n${labels.admin}`;
  const text = [copy.title, copy.body, details, ...additionalText].join("\n\n");
  return { to: input.to, subject, html, text, tag: "owner-art-choice",
    headers: { Importance: "high", "X-Priority": "1" } };
}

/** Build the message from verified candidate bytes. The outbox supplies its stable idempotency key. */
export function ownerArtChoiceEmail(input: OwnerArtChoiceEmailInput): EmailMessage {
  if (input.candidates.length < 1 || input.candidates.length > MAX_PICTURES)
    throw new Error("Owner art choice requires at least one illustration and one per attempt");
  const stop = confirmationUrl(input.stopLink);
  const retry = input.retryLink ? confirmationUrl(input.retryLink) : null;
  if (retry && (retry.origin !== stop.origin || retry.href === stop.href))
    throw new Error("Owner art choice requires distinct links on one origin");
  const urls = new Set<string>([stop.href, ...(retry ? [retry.href] : [])]);
  const copy = getDict(input.locale).email.ownerArtChoice;
  const reasons: Readonly<Partial<Record<string, string>>> = copy.reasons;
  const attempts = new Set<number>();
  const choices = input.candidates.map(candidate => {
    if (candidate.mediaType !== "image/png" || !Buffer.isBuffer(candidate.image) ||
        candidate.image.length <= PNG.length || !candidate.image.subarray(0, PNG.length).equals(PNG))
      throw new Error("Owner art choice requires PNG illustrations");
    const url = confirmationUrl(candidate.link);
    const number = candidate.attempt;
    if (url.origin !== stop.origin || urls.has(url.href) || attempts.has(number))
      throw new Error("Owner art choice requires distinct links on one origin");
    urls.add(url.href);
    attempts.add(number);
    const reason = Object.hasOwn(reasons, candidate.reason) ? reasons[candidate.reason]! : copy.genericReason;
    return { url, number, reason, label: tf(copy.candidate, { number }),
      attachment: {
        filename: `illustration-${number}.png`, contentType: candidate.mediaType,
        contentId: `owner-art-choice-${number}`, contentBase64: candidate.image.toString("base64"),
      } };
  });
  const attachments = choices.map(choice => choice.attachment);
  if (attachments.reduce((total, attachment) => total + attachment.contentBase64.length, 0) > ATTACHMENT_LIMIT)
    throw new Error("Owner art choice illustrations exceed the email attachment limit");

  const cards = choices.map(({ url, label, number, reason, attachment }) => `
    <tr><td style="padding:16px 0;border-top:1px solid ${COLORS.line};">
      <img src="cid:${attachment.contentId}" width="472" alt="${escapeHtml(label)}" style="display:block;width:100%;max-width:472px;height:auto;border:0;border-radius:12px;color:${COLORS.ink};">
      <p style="margin:10px 0 12px;font-size:15px;line-height:23px;color:${COLORS.body};">${escapeHtml(reason)}</p>
      ${choiceButton(url, tf(copy.approveCandidate, { number }))}
    </td></tr>`).join("");
  const actions = choices.map(({ url, label, reason }) => `${label}\n${reason}\n${copy.approve}\n${url.href}`);
  return { ...ownerArtEmail(input, input.sheet ? copy.sheet : copy, cards + closingRow(copy, stop, retry), [...actions, ...closingText(copy, stop, retry)]), attachments };
}

/** An owner-only status message for a checkpoint without an offerable candidate. */
export function ownerArtBlockedEmail(input: OwnerArtEmailContext & { retryLink?: string; stopLink: string }): EmailMessage {
  const copy = getDict(input.locale).email.ownerArtChoice;
  const stop = confirmationUrl(input.stopLink);
  const retry = input.retryLink ? confirmationUrl(input.retryLink) : null;
  return ownerArtEmail(input, input.sheet ? copy.sheet.blocked : copy.blocked, closingRow(copy, stop, retry), closingText(copy, stop, retry));
}
