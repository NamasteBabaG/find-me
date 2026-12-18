/** The same outcome has one durable ledger reason whether the writer
 * finished both writes or the next worker completes the second one. */
export function retainedChargeReason(key: string, why: string) {
  return `${key}: the provider answered and its charge cannot be stated (${why}); the result is kept and the charge is unknown`;
}

export function historicalReplayChargeReason(key: string, why: string) {
  return `${key}: the result is kept but its charge cannot be stated (${why})`;
}

export function matchesRetainedCharge(key: string, why: string, reasons: readonly string[]) {
  return reasons.length === 1 && (reasons[0] === retainedChargeReason(key, why)
    || reasons[0] === historicalReplayChargeReason(key, why));
}
