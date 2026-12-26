export const receiptOrderId = (value: string) => /^[A-Za-z0-9_-]{1,160}$/.test(value);
export const receiptPath = (id: string) => "/api/orders/" + encodeURIComponent(id) + "/receipt";

export type ReceiptNoticeState = "not-ready" | "unavailable" | "not-found";

export function receiptNoticePath(state: ReceiptNoticeState | "open", orderId: string) {
  const query = new URLSearchParams({ state });
  if (state !== "not-found" && receiptOrderId(orderId)) query.set("order", orderId);
  return "/receipt?" + query;
}
