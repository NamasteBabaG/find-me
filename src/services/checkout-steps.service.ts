import { israelDayStart } from "@/domain/business-stats";
import { CHECKOUT_ACTIONS, checkoutScreenReport, checkoutStepSeen, type CheckoutScreenReport, type CheckoutStep } from "@/domain/checkout-steps";
import { newId } from "@/lib/ids";
import type { Container } from "./container";

/**
 * One row per step, tied to nothing: no game, order, account or address, and only the day it happened. The exact time
 * is left out because it would match the row to a draft whose own trail has the same minute.
 */
export async function recordCheckoutStep(c: Pick<Container, "db">, step: CheckoutStep, now = new Date()): Promise<void> {
  const { kind, ...details } = step;
  await c.db.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: CHECKOUT_ACTIONS[kind],
    entityType: "Checkout", entityId: "anonymous", metaJson: JSON.stringify(details), createdAt: israelDayStart(now) } });
}

function stepOf(row: { action: string; metaJson: string | null }): CheckoutStep | null {
  if (row.action === CHECKOUT_ACTIONS.opened) return { kind: "opened" };
  try {
    const meta = JSON.parse(row.metaJson ?? "null");
    if (row.action === CHECKOUT_ACTIONS.returned) return checkoutStepSeen(meta?.outcome);
    return { kind: "pressed", first: meta.first === true, refused: typeof meta.refused === "string" ? meta.refused : null };
  } catch { return null; }
}

export interface CheckoutScreenReports<Period extends string> {
  /** The first day anything was recorded, or null. Earlier days are unknown, not empty. */
  recordedSince: string | null;
  periods: Record<Period, CheckoutScreenReport>;
}

export async function checkoutScreenReports<Period extends string>(db: Container["db"], starts: ReadonlyArray<readonly [Period, Date]>): Promise<CheckoutScreenReports<Period>> {
  const actions = { in: Object.values(CHECKOUT_ACTIONS) };
  const since = new Date(Math.min(...starts.map(([, start]) => start.getTime())));
  const [rows, first] = await Promise.all([
    db.auditLog.findMany({ where: { action: actions, createdAt: { gte: since } }, select: { action: true, metaJson: true, createdAt: true } }),
    db.auditLog.findFirst({ where: { action: actions }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
  ]);
  const steps = rows.flatMap(row => { const step = stepOf(row); return step ? [{ step, at: row.createdAt }] : []; });
  return {
    recordedSince: first?.createdAt.toISOString() ?? null,
    periods: Object.fromEntries(starts.map(([name, start]) =>
      [name, checkoutScreenReport(steps.filter(s => s.at >= start).map(s => s.step))])) as Record<Period, CheckoutScreenReport>,
  };
}
