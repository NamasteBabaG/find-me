import type { Burst } from "./party";

/** The party engine is its own small file, fetched when a picture opens: it is not part of what a child waits for. */
let engine: Promise<typeof import("./party")> | null = null;
const load = () => (engine ??= import("./party").catch((error: unknown) => { engine = null; throw error; }));

/** A burst that would arrive this late is no longer an answer to anything. */
const TOO_LATE_MS = 900;

export function warmParty(): void { load().catch(() => undefined); }

/** Decoration only: nothing waits for it, and nothing breaks without it. Still for whoever asked for less motion. */
export function fireParty(host: HTMLElement | null | undefined, burst: Burst): void {
  if (!host || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const asked = performance.now();
  load().then((party) => { if (host.isConnected && performance.now() - asked < TOO_LATE_MS) party.fire(host, burst); }).catch(() => undefined);
}
