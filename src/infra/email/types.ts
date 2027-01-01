export interface EmailAttachment {
  filename: string;
  contentType: string;
  contentBase64: string;
  contentId: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Free-form tag for the outbox / provider dashboard (never PII). */
  tag: "magic-link" | "game-ready" | "game-delayed" | "game-refunded" | "gift" | "admin-alert" | "first-play-feedback" | "extra-games" | "owner-art-choice" | "payment-receipt";
  senderName?: string;
  /** MIME headers, distinct from the provider API's HTTP headers. */
  headers?: Readonly<Record<string, string>>;
  attachments?: readonly EmailAttachment[];
  /** Stable logical delivery key; transport retries must reuse the same key and body. */
  idempotencyKey?: string;
}

export interface EmailProvider {
  readonly id: "console" | "resend";
  send(message: EmailMessage, options?: { deadlineAt?: number }): Promise<{ id: string }>;
}
