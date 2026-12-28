import { env } from "./env";
import { formatMoney, priceFor, worldPricesAt, type Currency, type PriceTable } from "../domain/package";

/**
 * The prices in force right now: the launch price while LAUNCH_PRICE_UNTIL is ahead, the list price otherwise
 * (src/domain/package.ts). Every place that quotes or charges reads this, so the page and the order always agree;
 * an order keeps the amount it was created with.
 */
export function currentPrices(nowMs = Date.now()): { table: PriceTable; launch: boolean; launchUntilMs: number | null } {
  return worldPricesAt(nowMs, env().LAUNCH_PRICE_UNTIL);
}

/** What one game costs right now, ready to show: the price a new order for one world is charged. */
export function gamePriceLabel(currency: Currency, locale: "en" | "he"): string {
  return formatMoney(priceFor("ONE_WORLD", currency, false, currentPrices().table), currency, locale);
}
