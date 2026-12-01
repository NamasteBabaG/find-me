// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDict, tf } from "@/i18n";
import type { WorldSummary } from "@/domain/adventure/summary";
import type { PreparationState } from "@/domain/generation-health";
import type { FamilyAdventure, FamilyChild } from "@/services/family-adventures.service";

const mocks = vi.hoisted(() => ({ sharing: vi.fn(), shareLink: vi.fn() }));
vi.mock("@/app/library/actions", () => ({ shareLinkAction: mocks.shareLink }));
vi.mock("@/ui/friends/FamilyFriendSharing", () => ({
  FamilyFriendSharing: (props: { gameId: string; worlds: Array<{ slug: string; name: string }>; initialOpen?: boolean; initialWorld?: string }) => {
    mocks.sharing(props);
    return <button type="button" data-testid="friend-entry">Synthetic friends entry</button>;
  },
}));
import { AdventureCard, ChildCard, FamilyCompanion } from "../FamilyCards";
import { I18nProvider } from "@/i18n/client";

function world(overrides: Partial<WorldSummary> = {}): WorldSummary {
  return {
    slug: "synthetic-world", name: "Synthetic world", colors: { sky: "#C9B6F5", ground: "#6B4FA8" },
    boards: ["p1", "p2", "synthetic-place", "p4", "p5", "p6", "p7", "p8", "p9"],
    places: 9, stamped: 2, stars: 7, starsTotal: 27,
    here: { boardSlug: "synthetic-place", name: "Synthetic place", x: 0.5, y: 0.5 },
    route: ["stamped", "stamped", "here", "ahead", "ahead", "ahead", "ahead", "ahead", "ahead"],
    ...overrides,
  };
}
function adventure(overrides: Partial<FamilyAdventure> = {}): FamilyAdventure {
  return { gameId: "game_synthetic", title: "Synthetic adventure", ready: true, tracked: true, worlds: [world()], shareableWorldSlugs: [], ...overrides };
}
function child(adventures: FamilyAdventure[] = []): FamilyChild {
  return { id: "fam_synthetic", name: "Example child", avatarUrl: null, adventures };
}
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("family adventure presentation keeps the existing action destinations", () => {
  it.each([
    { stars: 0, stamped: 0, tracked: true, label: "playStart" as const },
    { stars: 7, stamped: 2, tracked: true, label: "playContinue" as const },
    { stars: 27, stamped: 9, tracked: true, label: "playAgain" as const },
    { stars: 0, stamped: 0, tracked: false, label: null },
  ])("retains the appropriate ready-game action: $label", ({ stars, stamped, tracked, label }) => {
    const t = getDict("en"), item = adventure({ tracked, worlds: [world({ stars, stamped })] }), owner = child([item]);
    const view = render(<AdventureCard adventure={item} child={owner} t={t} eager={false} />);
    const play = view.getByRole("link", { name: label ? t.family[label] : t.library.play });
    expect(play.getAttribute("href")).toBe("/family/fam_synthetic/play/game_synthetic");
    expect(view.getByRole("link", { name: t.library.manage }).getAttribute("href")).toBe("/library/game_synthetic");
    // Sharing is one row that opens the share sheet (Guy, 2026-12-01), not a link of its own.
    expect(view.getByRole("button", { name: t.library.share.title }).getAttribute("aria-haspopup")).toBe("dialog");
    expect(view.getByRole("list", { name: tf(t.family.parentTools, { name: "Example child" }) })).toBeTruthy();
    // The painted map is the same destination, with one announced/tabbable play link.
    expect(view.getAllByRole("link")).toHaveLength(2);
    expect(view.container.querySelector(".adventure__map")?.getAttribute("tabindex")).toBe("-1");
  });

  it.each<PreparationState>(["preparing", "repairing", "delayed", "needsPhoto", "attention", "unavailable"])("shows the safe preparation/help action and no Play for %s", preparation => {
    const t = getDict("en"), item = adventure({ ready: false, preparation, shareableWorldSlugs: ["synthetic-world"] });
    const view = render(<AdventureCard adventure={item} child={child([item])} t={t} eager={false} />);
    const help = preparation === "attention" || preparation === "unavailable";
    expect(view.getByRole("heading", { name: t.family.generationState[preparation].title })).toBeTruthy();
    expect(view.getByRole("link", { name: help ? t.family.getHelp : t.library.viewProgress }).getAttribute("href"))
      .toBe(help ? "/support?order=game_synthetic" : "/creating/game_synthetic");
    expect(view.getByRole("link", { name: t.library.manage }).getAttribute("href")).toBe("/library/game_synthetic");
    expect(view.container.querySelector('a[href*="/play/"]')).toBeNull();
    expect(mocks.sharing).not.toHaveBeenCalled();
  });

  it("passes only eligible worlds and the existing eligible intent to friend controls", () => {
    const eligible = world({ slug: "eligible", name: "Eligible synthetic world" });
    const item = adventure({ worlds: [eligible, world({ slug: "private" })], shareableWorldSlugs: ["eligible", "not-in-this-adventure"] });
    render(<AdventureCard adventure={item} child={child([item])} t={getDict("en")} eager={false} friendIntent="eligible" />);
    expect(mocks.sharing).toHaveBeenCalled();
    expect(mocks.sharing.mock.calls[0]?.[0]).toMatchObject({ gameId: "game_synthetic", worlds: [{ slug: "eligible", name: eligible.name }], initialOpen: true, initialWorld: "eligible", trigger: false, open: true });
  });

  it("does not open friend sharing from an ineligible world intent", () => {
    const item = adventure({ shareableWorldSlugs: ["synthetic-world"] });
    render(<AdventureCard adventure={item} child={child([item])} t={getDict("en")} eager={false} friendIntent="private-world" />);
    expect(mocks.sharing.mock.calls[0]?.[0].initialOpen).toBe(false);
    expect(mocks.sharing.mock.calls[0]?.[0].worlds).toEqual([{ slug: "synthetic-world", name: "Synthetic world" }]);
  });

  it("does not show friend controls when no world is eligible", () => {
    const view = render(<AdventureCard adventure={adventure()} child={child()} t={getDict("en")} eager={false} />);
    expect(view.queryByTestId("friend-entry")).toBeNull();
    expect(mocks.sharing).not.toHaveBeenCalled();
  });
});

describe.each(["en", "he"] as const)("family companion and counts in %s", locale => {
  it("displays the exact supplied continuation price and preserves the create/passport destinations", () => {
    const t = getDict(locale), owner = child(), price = "SYNTHETIC 37.45";
    const view = render(<div dir={locale === "he" ? "rtl" : "ltr"}><FamilyCompanion child={owner} t={t} returningPrice={price} stamps={{ n: 2, total: 9 }} /></div>);
    expect(view.getByText(tf(t.home.pricing.returning, { price }))).toBeTruthy();
    expect(view.getByRole("link", { name: t.family.exploreMore }).getAttribute("href")).toBe("/create?child=fam_synthetic");
    expect(view.getByRole("link", { name: new RegExp(t.family.openPassport) }).getAttribute("href")).toBe("/family/fam_synthetic/passport");
    expect(view.getByRole("region", { name: tf(t.family.more, { name: owner.name }) })).toBeTruthy();
    // The passport is shared from the adventure's one share sheet now, not from a row of its own here.
    expect(view.queryByRole("link", { name: t.family.sharePassport })).toBeNull();
  });

  it("lists the worlds the child can add as direct ways in, and keeps the explore entry beside them", () => {
    const t = getDict(locale), owner = child();
    const newWorlds = [{ slug: "kingdom", name: "Synthetic kingdom", tagline: "Synthetic line", href: "/family/fam_synthetic/worlds/kingdom/purchase?returnGame=game_synthetic" }];
    const view = render(<FamilyCompanion child={owner} t={t} returningPrice={null} stamps={{ n: 0, total: 0 }} newWorlds={newWorlds} />);
    expect(view.getByRole("link", { name: /Synthetic kingdom/ }).getAttribute("href")).toBe(newWorlds[0]!.href);
    expect(view.getByRole("link", { name: t.family.exploreMore }).getAttribute("href")).toBe("/create?child=fam_synthetic");
  });

  it("does not invent a continuation price when one was not supplied", () => {
    const view = render(<FamilyCompanion child={child()} t={getDict(locale)} returningPrice={null} stamps={{ n: 0, total: 0 }} />);
    expect(view.container.querySelector(".family-more__price")).toBeNull();
    expect(view.container.querySelector(".family-passport__count")).toBeNull();
    expect(view.getByRole("link", { name: getDict(locale).family.exploreMore })).toBeTruthy();
  });

  it("keeps the visual fraction LTR and announces its localized meaning once", () => {
    const t = getDict(locale), view = render(<div dir={locale === "he" ? "rtl" : "ltr"}><AdventureCard adventure={adventure()} child={child()} t={t} eager={false} /></div>);
    const tally = view.getByRole("img", { name: tf(t.family.stars, { n: 7, total: 27 }) });
    const fraction = tally.querySelector('[dir="ltr"]');
    expect(fraction?.textContent).toBe("7/27");
    expect(fraction?.getAttribute("aria-hidden")).toBe("true");
    expect(view.getByText(tf(t.family.currentPlace, { place: "Synthetic place" }))).toBeTruthy();
  });

  it("names the shelf destination while keeping the child card as a single link", () => {
    const t = getDict(locale), owner = child([adventure()]);
    const view = render(<ChildCard child={owner} t={t} eager={false} />);
    expect(view.getAllByRole("link")).toHaveLength(1);
    expect(view.getByRole("link").getAttribute("href")).toBe("/family/fam_synthetic");
    expect(view.getByText(tf(t.family.open, { name: owner.name }))).toBeTruthy();
  });
});

describe.each(["en", "he"] as const)("one share sheet for everything a family sends, in %s", locale => {
  beforeEach(() => {
    // jsdom has no top layer: model the native modal the way FriendDialog.test does.
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  });
  const mount = (item: FamilyAdventure) => {
    const t = getDict(locale);
    const view = render(<I18nProvider locale={locale} dict={t}><AdventureCard adventure={item} child={child([item])} t={t} eager={false} /></I18nProvider>);
    fireEvent.click(view.getByRole("button", { name: t.library.share.title }));
    return { t, view, dialog: view.getByRole("dialog", { name: tf(t.family.share.title, { name: "Example child" }) }) };
  };

  it("offers the game, the friends invitation and the passport, each where it already lives", async () => {
    mocks.shareLink.mockResolvedValue({ url: "https://example.test/play/synthetic-token" });
    const { t, dialog } = mount(adventure({ shareableWorldSlugs: ["synthetic-world"] }));
    expect(mocks.shareLink).toHaveBeenCalledExactlyOnceWith("game_synthetic");
    const game = within(dialog).getByRole("button", { name: new RegExp(t.library.share.send) });
    await waitFor(() => expect(game.hasAttribute("disabled")).toBe(false));
    expect(within(dialog).getByRole("button", { name: new RegExp(t.friends.owner.share) })).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: new RegExp(t.family.sharePassport) }).getAttribute("href")).toBe("/family/fam_synthetic/passport?share=1");
    expect(within(dialog).getByRole("link", { name: new RegExp(t.family.share.settings) }).getAttribute("href")).toBe("/library/game_synthetic#share");
  });

  it("copies the link where the device has no share sheet, and says so", async () => {
    mocks.shareLink.mockResolvedValue({ url: "https://example.test/play/synthetic-token" });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, share: undefined, clipboard: { writeText } });
    const { t, dialog } = mount(adventure());
    const game = within(dialog).getByRole("button", { name: new RegExp(t.library.share.send) });
    await waitFor(() => expect(game.hasAttribute("disabled")).toBe(false));
    fireEvent.click(game);
    expect(await within(dialog).findByRole("status")).toHaveProperty("textContent", t.library.share.copied);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("https://example.test/play/synthetic-token");
  });

  it("falls back to the manage page's share section when the link cannot be read, and leaves out friends without an eligible world", async () => {
    mocks.shareLink.mockResolvedValue({ url: null });
    const { t, dialog } = mount(adventure());
    const fallback = await within(dialog).findByRole("link", { name: new RegExp(t.library.share.send) });
    expect(fallback.getAttribute("href")).toBe("/library/game_synthetic#share");
    expect(within(dialog).queryByRole("button", { name: new RegExp(t.friends.owner.share) })).toBeNull();
  });
});
