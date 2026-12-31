import { startSerialPoll } from "@/lib/serial-poll";

/** Confirm only what the order status already records, even if the payment frame never returns. */
export function watchPayPlusSettlement(gameId: string, orderId: string, onPaid: () => void): () => void {
  const path = `/api/games/${encodeURIComponent(gameId)}/status?${new URLSearchParams({ checkout: orderId })}`;
  let poll: ReturnType<typeof startSerialPoll> | undefined;
  let delay = 2500;
  let paid = false;

  function syncVisibility() {
    if (document.visibilityState !== "visible") {
      poll?.stop();
      poll = undefined;
      return;
    }
    if (poll || paid) return;
    poll = startSerialPoll({
      intervalMs: () => {
        const current = delay;
        delay = Math.min(15000, delay * 2);
        return current;
      },
      poll: async signal => {
        const response = await fetch(path, { cache: "no-store", signal });
        if (!response.ok) return true;
        const status = await response.json() as { paid?: boolean };
        if (signal.aborted || status.paid !== true) return true;
        paid = true;
        onPaid();
        return false;
      },
      onError: () => { /* Keep waiting after a transient status read failure. */ },
    });
  }

  document.addEventListener("visibilitychange", syncVisibility);
  syncVisibility();
  return () => {
    document.removeEventListener("visibilitychange", syncVisibility);
    poll?.stop();
  };
}
