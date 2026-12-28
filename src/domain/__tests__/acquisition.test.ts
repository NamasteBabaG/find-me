import { describe, expect, it } from "vitest";
import { describeArrival, parseAcquisition, replacesArrival } from "../acquisition";

const now = new Date("2026-12-28T10:00:00Z");
const arrive = (query = "", referrer: string | null = null, linked = false) => describeArrival({ params: new URLSearchParams(query), referrer, linked, now });

describe("how a buyer arrived", () => {
  it.each([
    ["utm_source=facebook&utm_medium=paid_social&utm_campaign=חורף 2026&fbclid=x", "https://l.facebook.com/", "campaign", "facebook"],
    ["utm_source=ig&utm_medium=paid", null, "campaign", "instagram"],
    ["utm_source=newsletter&utm_campaign=launch", null, "campaign", null],
    ["gclid=x", "https://www.google.com/", "campaign", "google"],
    ["fbclid=x", null, "link", "facebook"],
    ["", "https://lm.facebook.com/", "link", "facebook"],
    ["", "android-app://com.facebook.katana/", "link", "facebook"],
    ["", "https://www.google.co.il/", "search", "google"],
    ["", "https://mail.google.com/", "link", null],
    ["", "https://notfacebook.com/", "link", null],
    ["utm_source=whatsapp", null, "link", "whatsapp"],
    ["", "https://blog.example/post?private=1", "link", null],
  ])("%s from %s is %s on %s", (query, referrer, kind, platform) => {
    expect(arrive(query, referrer)).toMatchObject({ kind, platform });
  });

  it("separates a direct visit from a site that hides its address", () => {
    expect(arrive()).toMatchObject({ kind: "direct", referrer: null });
    expect(arrive("", null, true)).toMatchObject({ kind: "link", referrer: null });
  });

  it("keeps labels and a host, never identifiers, addresses or paths", () => {
    const seen = arrive("utm_source=facebook&utm_campaign=<b>sale</b>&utm_medium=person@example.invalid&fbclid=SECRET", "https://blog.example/family/post?private=1");
    expect(seen).toEqual({ v: 1, kind: "campaign", platform: "facebook", source: "facebook", medium: null, campaign: "bsaleb", referrer: "blog.example", arrivedOn: "2026-12-28" });
  });

  it("always describes an arrival that it accepts back", () => {
    for (const query of ["", `utm_campaign=${"ק ".repeat(90)}`, "utm_campaign={{campaign.name}}", "utm_campaign=%00%F0%9F%8E%81"]) {
      const seen = arrive(query);
      expect(parseAcquisition(JSON.stringify(seen))).toEqual(seen);
    }
  });

  it("refuses a value the browser changed", () => {
    const seen = arrive();
    for (const bad of [null, "", "{", "[]", "x".repeat(3000), JSON.stringify({ ...seen, email: "a" }), JSON.stringify({ ...seen, campaign: "a@b" }), JSON.stringify({ ...seen, kind: "other" })])
      expect(parseAcquisition(bad)).toBeNull();
  });

  it("lets a campaign win and never lets a direct visit replace anything", () => {
    const direct = arrive(), link = arrive("", "https://blog.example/"), campaign = arrive("utm_campaign=a");
    expect(replacesArrival(direct, null)).toBe(true);
    expect(replacesArrival(link, direct)).toBe(true);
    expect(replacesArrival(campaign, link)).toBe(true);
    expect(replacesArrival(arrive("utm_campaign=b"), campaign)).toBe(true);
    expect(replacesArrival(direct, direct)).toBe(false);
    expect(replacesArrival(direct, link)).toBe(false);
    expect(replacesArrival(link, campaign)).toBe(false);
  });
});
