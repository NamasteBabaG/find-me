/** Prisma may time out acquiring a pool slot before a transaction starts.
 * Never mistake an expired/possibly committed transaction for that case. */
export function generationAdmissionTimeout(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { code, message, meta } = error as { code?: unknown; message?: unknown; meta?: { error?: unknown } };
  return code === "P2024" || code === "P2028" && [message, meta?.error].some(value =>
    typeof value === "string" && /unable to start a transaction in the given time/i.test(value));
}

/** Only for read-only selection. Never repeat dispatch, a worker turn, or a provider request. */
export async function selectWithPoolRetry<T>(read: () => Promise<T>, until: number) {
  try { return await read(); }
  catch (error) {
    if (!generationAdmissionTimeout(error) || until - Date.now() < 11_000) throw error;
    await new Promise(resolve => setTimeout(resolve, 250 + Math.floor(Math.random() * 250)));
    return read();
  }
}
