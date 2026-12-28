import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { ActivityTiles } from "@/game/afterplay/ActivityTiles";
import { ExtraGamesSection } from "../ExtraGamesSection";

beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { vi.unstubAllGlobals(); });
const images = (html: string) => html.match(/<img\b[^>]*>/g) ?? [];

describe("extra games pictures", () => {
  it.each(["en", "he"] as const)("the %s home page asks for none of them before they are scrolled to", locale => {
    const html = renderToStaticMarkup(<ExtraGamesSection locale={locale} />);
    expect(images(html).length).toBeGreaterThan(0);
    expect(images(html).filter(img => !img.includes('loading="lazy"'))).toEqual([]);
    expect(html).not.toContain('rel="preload"');
  });

  it("the games room still shows its first pictures at once", () => {
    const html = renderToStaticMarkup(<ActivityTiles copy={afterCopy.en} pictures={["/a.webp", "/b.webp", "/c.webp", "/d.webp", "/e.webp"]} choose={() => {}} />);
    expect(images(html)[0]).not.toContain('loading="lazy"');
  });
});
