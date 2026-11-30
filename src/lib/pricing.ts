import { env } from "./env";
import { worldPricesAt, type PriceTable } from "../domain/package";

/**
 * The prices in force right now: the launch price while LAUNCH_PRICE_UNTIL is ahead, the list price otherwise
 * (src/domain/package.ts). Every place that quotes or charges reads this, so the page and the order always agree;
 * an order keeps the amount it was created with.
 */
export function currentPrices(nowMs = Date.now()): { table: PriceTable; launch: boolean; launchUntilMs: number | null } {
  return worldPricesAt(nowMs, env().LAUNCH_PRICE_UNTIL);
}
