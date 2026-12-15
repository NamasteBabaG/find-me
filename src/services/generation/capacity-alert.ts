import { createHash } from "node:crypto";
import { alertRecipients } from "@/domain/team-notices";
import { env } from "@/lib/env";
import type { Container } from "../container";
import { dailyGenerationSpend } from "./daily-generation-spend";

const ACTION = "generation:daily-capacity-alert";

/** Runs in maintenance. Workers never wait for an account-wide scan or a team email. */
export async function alertGenerationCapacity(
  c: Pick<Container, "db" | "email" | "adminEmails" | "alertEmails">,
  { deadlineAt, now = new Date() }: { deadlineAt: number; now?: Date },
): Promise<void> {
  const settings = env();
  const ceiling = settings.GENERATION_DAILY_CENTS;
  if (settings.GENERATION_PROVIDER !== "openai" || ceiling <= 0 || Date.now() >= deadlineAt) return;

  const day = now.toISOString().slice(0, 10);
  const id = `generation_daily_capacity_${day}_${ceiling}`;
  if (await c.db.auditLog.findUnique({ where: { id }, select: { id: true } })) return;
  const spend = await dailyGenerationSpend(c.db, now);
  // Existing pending and unknown reservations are included in totalCents.
  if (spend.totalCents < ceiling * 0.8) return;
  const to = alertRecipients(c);
  if (!to.length || Date.now() >= deadlineAt) {
    console.warn("[generation-capacity] daily ceiling approaching; team notice not delivered");
    return;
  }

  const subject = "איפה אני? — תקציב היצירה היומי מתקרב לתקרה";
  const message = `השימוש בתקציב היצירה ליום ${day} (UTC), כולל רזרבות פתוחות, הגיע ל־80% לפחות מתקרה של ${(ceiling / 100).toFixed(2)} דולר.`;
  // Two overlapping maintenance turns use the same transport keys and body.
  const outcomes = await Promise.allSettled(to.map(address => c.email.send({
    to: address, tag: "admin-alert", subject, text: message, html: `<p dir="rtl">${message}</p>`,
    idempotencyKey: createHash("sha256").update(JSON.stringify([id, address])).digest("hex"),
  }, { deadlineAt })));
  if (outcomes.some(result => result.status === "rejected")) {
    console.warn("[generation-capacity] daily ceiling approaching; team notice will retry");
    return;
  }
  await c.db.auditLog.upsert({ where: { id }, update: {}, create: {
    id, action: ACTION, actorType: "SYSTEM", entityType: "GenerationCapacity", entityId: day,
  } });
}
