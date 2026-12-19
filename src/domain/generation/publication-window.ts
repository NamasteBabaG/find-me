// Leave time for connection acquisition, a fenced handoff and the response.
// A slow previous stage must not spend the next worker's time allowance.
export function retainedVerificationTimeout(deadlineAt: number | undefined, now: number): number | null {
  const remaining = deadlineAt === undefined ? 120_000 : Math.floor(deadlineAt - now - 12_000);
  return Number.isFinite(remaining) && remaining >= 30_000 ? Math.min(remaining, 120_000) : null;
}

export function needsFreshPublicationTurn(remainingMs: number, reviewedOrPainted: boolean): boolean {
  return reviewedOrPainted && remainingMs < 180_000;
}
