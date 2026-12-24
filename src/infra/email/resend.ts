import type { EmailMessage, EmailProvider } from "./types";

/** Resend adapter via plain fetch (no SDK dependency). `replyTo`: where a reader's reply goes (the public support inbox,
 * SUPPORT_EMAIL): the sending domain has no mailbox, so a reply to `from` would bounce. */
export class ResendEmailProvider implements EmailProvider {
  readonly id = "resend" as const;
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly replyTo: string | null = null,
  ) {
    if (!apiKey) throw new Error("RESEND_API_KEY is required for EMAIL_PROVIDER=resend");
  }

  async send(message: EmailMessage, options: { deadlineAt?: number } = {}): Promise<{ id: string }> {
    const ownerChoice = message.tag === "owner-art-choice";
    if (ownerChoice && !message.idempotencyKey) throw new Error("Owner art choice requires a stable email delivery key");
    const timeoutMs = Math.min(15_000, (options.deadlineAt ?? Date.now() + 15_000) - Date.now());
    if (timeoutMs <= 0) throw new Error("Email dispatch deadline exhausted");
    const address = /<([^<>]+)>$/.exec(this.from.trim())?.[1] ?? this.from;
    const from = message.senderName ? `${message.senderName} <${address}>` : this.from;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      signal: controller.signal,
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json",
        ...(message.idempotencyKey ? { "Idempotency-Key": message.idempotencyKey } : {}) },
      body: JSON.stringify({ from, to: [message.to], ...(this.replyTo ? { reply_to: [this.replyTo] } : {}),
        subject: message.subject, html: message.html, text: message.text, tags: [{ name: "kind", value: message.tag }],
        ...(message.headers ? { headers: message.headers } : {}),
        ...(message.attachments?.length ? { attachments: message.attachments.map(attachment => ({
          filename: attachment.filename, content: attachment.contentBase64,
          content_type: attachment.contentType, content_id: attachment.contentId,
        })) } : {}),
      }),
    });
    if (!res.ok) {
      // A provider validation response can echo a signed choice link or attached art.
      const detail = ownerChoice ? "" : ` ${await res.text()}`;
      throw new Error(`Resend failed: ${res.status}${detail}`);
    }
    const data = (await res.json()) as { id: string };
    if (typeof data.id !== "string" || !data.id) throw new Error("Resend returned no delivery receipt");
    return { id: data.id };
    } finally { clearTimeout(timer); }
  }
}
