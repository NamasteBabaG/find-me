import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findWorld } from "../../../../content/worlds";
import { boardSlugs } from "@/domain/world";
import { READY_MAIL_BANNER, readyMailHero } from "../ready-hero";
import { gameReadyEmail } from "../templates";

const app = "https://qa.example.invalid";
const worldScenes = (world: string, sceneVersion: number) => boardSlugs(findWorld(world)!).map(sceneSlug => ({ sceneSlug, sceneVersion }));

describe("the ready mail's cloud illustration", () => {
  it("uses one public site asset", () => {
    expect(READY_MAIL_BANNER).toBe("/email/cloud-flight.jpg");
    expect(existsSync(path.join("public", READY_MAIL_BANNER))).toBe(true);
  });

  it.each(["kingdom", "journey"])("keeps the %s name and shows no board on either level", world => {
    for (const locale of ["en", "he"] as const) {
      for (const version of [12, 13]) {
        const scenes = worldScenes(world, version);
        const hero = readyMailHero(app, scenes, locale)!;
        expect(hero.src).toBe(app + READY_MAIL_BANNER);
        expect(hero.worldTitle).toBe(findWorld(world)!.name[locale]);
        expect(hero.tint).toBe(findWorld(world)!.map.palette.sky);
        expect(readyMailHero(app, scenes.reverse(), locale)!.src).toBe(hero.src);
      }
    }
  });

  it("is independent of first-board artwork and omits unknown worlds", () => {
    expect(readyMailHero(app, worldScenes("kingdom", 9).slice(1), "en")?.src).toBe(app + READY_MAIL_BANNER);
    expect(readyMailHero(app, [{ sceneSlug: "not-a-board", sceneVersion: 13 }], "en")).toBeNull();
    expect(readyMailHero(app, [], "en")).toBeNull();
  });

  it("never throws into the READY transaction: an unusable site address means no picture", () => {
    expect(readyMailHero("not a url", worldScenes("kingdom", 13), "en")).toBeNull();
  });
});

describe("the ready mail with and without its picture", () => {
  const base = { to: "parent@example.invalid", childName: "Synthetic", playLink: `${app}/play/token`, libraryLink: `${app}/library/g`, sceneCount: 9, playMode: "find-any" as const, targetCount: 27 };

  it.each(["en", "he"] as const)("puts the mascot above the title and the world's name on its pill (%s)", locale => {
    const hero = readyMailHero(app, worldScenes("kingdom", 13), locale)!;
    const mail = gameReadyEmail({ ...base, locale, hero });
    expect(mail.html).toContain(`<img src="${app}/email/cloud-flight.jpg" width="520" alt=""`);
    expect(mail.html.indexOf("<img")).toBeLessThan(mail.html.indexOf("<h1"));
    expect(mail.html.match(new RegExp(hero.worldTitle, "g"))!.length).toBe(1);
    expect(mail.html).not.toMatch(/castlegate|newyork|\/scenes\/|\/worlds\//);
    expect(mail.html).toContain(`bgcolor="${hero.tint}"`);
    // The plain-text part and the button are the same as before.
    expect(mail.text).toBe(gameReadyEmail({ ...base, locale }).text);
    expect(mail.html).toContain(`href="${app}/play/token"`);
  });

  it("stays text only without a picture", () => {
    for (const hero of [undefined, null]) expect(gameReadyEmail({ ...base, locale: "en", hero }).html).not.toContain("<img");
  });

  it("escapes the picture's address and name and never lets a colour out of its hex value", () => {
    const mail = gameReadyEmail({ ...base, locale: "en", hero: { src: `${app}/email/x.jpg?a="b`, worldTitle: "<b>World</b>", tint: "red;background:url(x)" } });
    expect(mail.html).toContain(`src="${app}/email/x.jpg?a=&quot;b"`);
    expect(mail.html).toContain("&lt;b&gt;World&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>World</b>");
    expect(mail.html).not.toContain("url(x)");
    expect(mail.html).toContain('bgcolor="#FFF8E8"');
  });
});
