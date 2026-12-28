/**
 * What happened at the checkout screen, counted without saying whose checkout it was: the screen was opened, pay was
 * pressed (and why the press was refused), and the parent came back from the payment page without paying.
 */
export const CHECKOUT_ACTIONS = { opened: "checkout:opened", pressed: "checkout:pressed", returned: "checkout:returned" } as const;
export const CHECKOUT_RETURNS = ["declined", "cancelled"] as const;
export type CheckoutReturn = typeof CHECKOUT_RETURNS[number];

export type CheckoutStep =
  | { kind: "opened" }
  /** `refused` is null when the payment page opened. `first` is the first press in this browser tab for this draft. */
  | { kind: "pressed"; first: boolean; refused: string | null }
  | { kind: "returned"; outcome: CheckoutReturn };

/** The steps the browser reports itself. A press is counted where it is answered, on the server. */
export function checkoutStepSeen(value: unknown): CheckoutStep | null {
  if (value === "opened") return { kind: "opened" };
  const outcome = CHECKOUT_RETURNS.find(known => known === value);
  return outcome ? { kind: "returned", outcome } : null;
}

export interface CheckoutScreenReport {
  /** Drafts opened at checkout, once per browser tab. Not people: the same parent in another tab counts again. */
  opened: number;
  /** Of those tabs, how many pressed pay at least once. */
  pressedAtLeastOnce: number;
  /** Every press, repeats included: `paymentPageOpened` + `refused`. */
  presses: number;
  paymentPageOpened: number;
  refused: number;
  refusedByReason: Record<string, number>;
  /** Back from the payment page: the card was declined, or the parent cancelled. */
  returnedDeclined: number;
  returnedCancelled: number;
}

export function checkoutScreenReport(steps: readonly CheckoutStep[]): CheckoutScreenReport {
  const report: CheckoutScreenReport = { opened: 0, pressedAtLeastOnce: 0, presses: 0, paymentPageOpened: 0, refused: 0,
    refusedByReason: {}, returnedDeclined: 0, returnedCancelled: 0 };
  for (const step of steps) {
    if (step.kind === "opened") report.opened++;
    else if (step.kind === "returned") report[step.outcome === "declined" ? "returnedDeclined" : "returnedCancelled"]++;
    else {
      report.presses++;
      if (step.first) report.pressedAtLeastOnce++;
      if (step.refused === null) report.paymentPageOpened++;
      else {
        report.refused++;
        report.refusedByReason[step.refused] = (report.refusedByReason[step.refused] ?? 0) + 1;
      }
    }
  }
  return report;
}
