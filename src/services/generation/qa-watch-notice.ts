import type { EmailMessage } from "@/infra/email/types";
import type { Container } from "../container";
import { deliverDurableNotice, noticeDigest } from "../email/durable-notice";

export const watchDigest = noticeDigest;
const keyPrefixes = { "qa-watch": "aud_qawatch_", "production-delay": "aud_production_delay_" } as const;
type WatchScope = keyof typeof keyPrefixes;

export type QaWatchMessage = {
  /** Owner key is per order. Operator key is per incident and recipient. */
  key: string;
  mail: EmailMessage;
};

/** Keep each watch's existing transport key and journal actions when using the shared sender. */
export async function deliverWatchNotice(c: Container, gameId: string, message: QaWatchMessage, deadlineAt: number,
    stillAuthorized: () => Promise<boolean>, scope: WatchScope = "qa-watch"): Promise<"sent" | "skipped" | "failed"> {
  const actions = { pending: `generation:${scope}-pending/v1`, sent: `generation:${scope}-sent/v1`,
    reconcile: `generation:${scope}-reconcile/v1` };
  const result = await deliverDurableNotice(c, { id: keyPrefixes[scope] + message.key, entityType: "Game", entityId: gameId },
    actions, message.mail, deadlineAt, stillAuthorized);
  if (result === "sent") return "sent";
  return result === "already-sent" || result === "deferred" ? "skipped" : "failed";
}
