import { adminEmails, spendGuard } from "@/lib/env";
import { purchaseTesters } from "@/lib/purchasing";

/** The owner's, the testers' and the QA addresses: their games and visits are trials, not customers. */
export function internalEmails(): string[] {
  return [...adminEmails(), ...purchaseTesters(), ...spendGuard().testers];
}
