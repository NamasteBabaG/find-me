import { describe, expect, it } from "vitest";
import {
  PACKAGE_ORDER,
  boardsFor,
  formatMoney,
  isPackageTier,
  priceFor,
  purchasableTiers,
  searchesFor,
  tierForWorldCount,
  upgradeOffers,
  upgradePrice,
  worldPurchasePrice,
  worldPricesAt,
  LAUNCH_WORLD_PRICES,
  WORLD_PRICES,
  type Currency,
} from "@/domain/package";

const CURRENCIES: Currency[] = ["ILS", "USD"];

describe("packages", () => {
  it("sells worlds: 9 boards and 27 searches each", () => {
    expect(boardsFor("ONE_WORLD")).toBe(9);
    expect(searchesFor("ONE_WORLD")).toBe(27);
    expect(boardsFor("ALL_WORLDS")).toBe(27);
    expect(searchesFor("ALL_WORLDS")).toBe(81);
  });

  it("prices every world the same, as briefed (Guy, 2026-11-26)", () => {
    expect(formatMoney(priceFor("ONE_WORLD", "ILS"), "ILS", "he")).toBe("39.90 ₪");
    expect(formatMoney(priceFor("TWO_WORLDS", "ILS"), "ILS", "he")).toBe("79.80 ₪");
    expect(formatMoney(priceFor("ALL_WORLDS", "ILS"), "ILS", "he")).toBe("119.70 ₪");
    expect(formatMoney(priceFor("ONE_WORLD", "USD"), "USD")).toBe("$14.90");
    expect(formatMoney(priceFor("TWO_WORLDS", "USD"), "USD")).toBe("$29.80");
    expect(formatMoney(priceFor("ALL_WORLDS", "USD"), "USD")).toBe("$44.70");
    for (const currency of CURRENCIES) expect(priceFor("ONE_WORLD", currency, true)).toBe(priceFor("ONE_WORLD", currency));
  });

  it("charges the launch price strictly before its end, and the list price after it or without one", () => {
    const until = "2026-12-31T22:00:00Z", end = Date.parse(until);
    const during = worldPricesAt(end - 1, until), at = worldPricesAt(end, until);
    expect(during).toMatchObject({ launch: true, launchUntilMs: end, table: LAUNCH_WORLD_PRICES });
    expect(formatMoney(priceFor("ONE_WORLD", "ILS", false, during.table), "ILS", "he")).toBe("29.90 ₪");
    expect(formatMoney(priceFor("ONE_WORLD", "USD", true, during.table), "USD")).toBe("$9.90");
    expect(at).toMatchObject({ launch: false, launchUntilMs: null, table: WORLD_PRICES });
    expect(worldPricesAt(end - 1, undefined).launch).toBe(false);
    expect(worldPricesAt(end - 1, "not a date").launch).toBe(false);
  });

  it("hides tiers there are not enough worlds for", () => {
    expect(purchasableTiers(1).map((p) => p.tier)).toEqual(["ONE_WORLD"]);
    expect(purchasableTiers(2).map((p) => p.tier)).toEqual(["ONE_WORLD", "TWO_WORLDS"]);
    expect(purchasableTiers(3).map((p) => p.tier)).toEqual(PACKAGE_ORDER);
  });

  it("only accepts the tiers it defines", () => {
    expect(isPackageTier("ONE_WORLD")).toBe(true);
    expect(isPackageTier("SMALL")).toBe(false);
    expect(tierForWorldCount(2)).toBe("TWO_WORLDS");
    expect(tierForWorldCount(7)).toBeNull();
  });
});

describe("upgrades", () => {
  it("never costs more to arrive one world at a time", () => {
    for (const currency of CURRENCIES) {
      const all = priceFor("ALL_WORLDS", currency);
      const stepByStep = priceFor("ONE_WORLD", currency) + upgradePrice(1, 2, currency)! + upgradePrice(2, 3, currency)!;
      const oneThenTwo = priceFor("ONE_WORLD", currency) + upgradePrice(1, 3, currency)!;
      expect(stepByStep).toBe(all);
      expect(oneThenTwo).toBe(all);
      expect(priceFor("TWO_WORLDS", currency) + upgradePrice(2, 3, currency)!).toBe(all);
    }
  });

  it("charges the same per world for every world added, in both currencies", () => {
    expect(formatMoney(upgradePrice(1, 2, "ILS")!, "ILS", "he")).toBe("39.90 ₪");
    expect(formatMoney(upgradePrice(1, 3, "ILS")!, "ILS", "he")).toBe("79.80 ₪");
    expect(formatMoney(upgradePrice(2, 3, "ILS")!, "ILS", "he")).toBe("39.90 ₪");
    expect(formatMoney(upgradePrice(1, 2, "USD")!, "USD")).toBe("$14.90");
    expect(formatMoney(upgradePrice(2, 3, "USD")!, "USD")).toBe("$14.90");
    expect(formatMoney(upgradePrice(1, 3, "USD")!, "USD")).toBe("$29.80");
  });

  it("refuses invalid counts and downgrades while supporting a growing catalog", () => {
    expect(upgradePrice(2, 1, "ILS")).toBeNull();
    expect(upgradePrice(1, 1, "ILS")).toBeNull();
    expect(upgradePrice(1, 4, "ILS")).toBe(11970);
    expect(upgradePrice(19, 20, "ILS")).toBe(3990);
    expect(upgradePrice(-1, 2, "ILS")).toBeNull();
    expect(upgradePrice(1, 2.5, "ILS")).toBeNull();
    expect(worldPurchasePrice(5, "ILS")).toBe(19950);
    expect(worldPurchasePrice(20, "ILS")).toBe(79800);
    for (const count of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER]) expect(() => worldPurchasePrice(count, "ILS")).toThrow();
    expect(PACKAGE_ORDER.map(t => priceFor(t, "ILS", true))).toEqual([3990, 7980, 11970]);
  });

  it("offers one more world or all the rest, and nothing once everything is owned", () => {
    const one = upgradeOffers(1, 3, "ILS");
    expect(one.map((o) => [o.addsWorlds, o.price])).toEqual([
      [1, 3990],
      [2, 7980],
    ]);
    // With two owned, one more IS all the rest: offer it once, not twice.
    const two = upgradeOffers(2, 3, "ILS");
    expect(two.map((o) => [o.addsWorlds, o.price])).toEqual([[1, 3990]]);
    expect(upgradeOffers(3, 3, "ILS")).toEqual([]);
    // A world that does not exist yet is never offered.
    expect(upgradeOffers(1, 1, "ILS")).toEqual([]);
    expect(upgradeOffers(1, 2, "ILS").map((o) => o.addsWorlds)).toEqual([1]);
  });

  it("offers only the package of new worlds, never an unlimited future-world tier", () => {
    expect(upgradeOffers(1, 3, "ILS").map((o) => o.tier)).toEqual(["ONE_WORLD", "TWO_WORLDS"]);
    expect(upgradeOffers(5, 20, "ILS").map(o => [o.addsWorlds, o.totalWorlds, o.price])).toEqual([[1, 6, 3990], [2, 7, 7980], [3, 8, 11970]]);
  });
});
