// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDict } from "@/i18n";
import { WORLD_PRICES, formatMoney } from "@/domain/package";

const f = vi.hoisted(() => ({ appEnv: "production", mockWizard: "off", purchasing: "off", locale: "en" as "en" | "he", currency: "USD" as "USD" | "ILS", draft: vi.fn(), container: vi.fn(), user: vi.fn(), needsRestart: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: () => ({ APP_ENV: f.appEnv, QA_WIZARD_MOCK: f.mockWizard, PURCHASING_ENABLED: f.purchasing, PURCHASE_TESTER_EMAILS: "buyer@example.invalid" }) }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: getDict(f.locale), locale: f.locale }), getCurrency: async () => f.currency }));
vi.mock("@/ui/Shell", () => ({ SiteHeader: () => <header />, SiteFooter: () => <footer />, Stepper: () => <div data-testid="stepper" /> }));
vi.mock("../ScrollToTop", () => ({ ScrollToTop: () => null }));
vi.mock("@/lib/server/session", () => ({ currentUser: f.user, isAdminEmail: () => false }));
vi.mock("@/services/container", () => ({ getContainer: f.container }));
vi.mock("@/lib/server/current-draft", () => ({ currentDraft: f.draft }));
vi.mock("@/services/family.service", () => ({ listFamilyChildren: async () => [] }));
vi.mock("@/services/create-flow.service", () => ({ searchLevelTerms: async () => ({ asked: false, detectives: false, allowedLevels: ["explorers"] }) }));
vi.mock("@/services/generation/image26-enrollment", () => ({ wizardDraftNeedsRestart: f.needsRestart }));
import CreateNamePage from "../page";
import { CreateFrame, CreationPrelaunch } from "../CreateLayout";

beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("React", React); f.appEnv = "production"; f.mockWizard = "off"; f.purchasing = "off"; f.locale = "en"; f.currency = "USD"; f.needsRestart.mockResolvedValue(false); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("prelaunch creation display", () => {
  it.each(["en", "he"] as const)("%s says ordering opens soon and offers the demo and how it works, never a dead button, before asking for a photo", async locale => {
    f.locale = locale;
    const t = getDict(locale);
    render(await CreationPrelaunch({}));
    expect(screen.getByRole("heading", { name: t.create.prelaunch.title })).toBeTruthy();
    expect(screen.getByText(t.create.prelaunch.lead)).toBeTruthy();
    expect(screen.queryAllByRole("button").filter(b => (b as HTMLButtonElement).disabled)).toHaveLength(0);
    expect(screen.getByRole("link", { name: t.nav.demo }).getAttribute("href")).toBe("/#demo");
    expect(screen.getByRole("link", { name: t.nav.how }).getAttribute("href")).toBe("/#how");
    expect(screen.queryByRole("textbox")).toBeNull(); expect(screen.queryByTestId("stepper")).toBeNull();
  });

  it("the create entry refuses before loading a draft, family details or a provider container", async () => {
    const page = await CreateNamePage({ searchParams: Promise.resolve({ name: "Synthetic" }) });
    expect(page.type).toBe(CreationPrelaunch);
    expect(f.draft).not.toHaveBeenCalled(); expect(f.user).not.toHaveBeenCalled(); expect(f.container).not.toHaveBeenCalled();
  });

  it("a saved photo/checkout step cannot render its form through the shared create frame", async () => {
    const page = await CreateFrame({ step: 1, title: "Synthetic photo", user: null, isAdmin: false, children: <input aria-label="Synthetic photo" /> });
    expect(page.type).toBe(CreationPrelaunch);
    expect(page.props).not.toHaveProperty("children");
  });

  it("a named-buyer run (PURCHASING_ENABLED=testers) shows the wizard to a named buyer and the prelaunch page to everyone else", async () => {
    f.purchasing = "testers";
    const frame = (user: { email: string } | null) => CreateFrame({ step: 1, title: "Synthetic photo", user, isAdmin: false, children: <input aria-label="Synthetic photo" /> });
    expect((await frame(null)).type).toBe(CreationPrelaunch);
    expect((await frame({ email: "stranger@example.invalid" })).type).toBe(CreationPrelaunch);
    render(await frame({ email: "Buyer@Example.invalid" }));
    expect(screen.getByRole("textbox", { name: "Synthetic photo" })).toBeTruthy();
  });

  it("the create entry of a named-buyer run loads no family details or container for a stranger", async () => {
    f.purchasing = "testers";
    f.user.mockResolvedValue({ id: "synthetic-stranger", email: "stranger@example.invalid" }); f.draft.mockResolvedValue(null);
    const page = await CreateNamePage({ searchParams: Promise.resolve({ name: "Synthetic" }) });
    expect(page.type).toBe(CreationPrelaunch);
    expect(f.container).not.toHaveBeenCalled();
  });

  it("QA keeps its existing wizard form and stepper", async () => {
    f.appEnv = "qa";
    render(await CreateFrame({ step: 1, title: "Synthetic photo", user: null, isAdmin: false, children: <input aria-label="Synthetic photo" /> }));
    expect(screen.getByRole("textbox", { name: "Synthetic photo" })).toBeTruthy();
    expect(screen.getByTestId("stepper")).toBeTruthy();
    expect(screen.queryByText(getDict("en").create.prelaunch.title)).toBeNull();
    expect(screen.queryByText(getDict("en").create.qaSimulation.title)).toBeNull();
  });

  // Guy, 2026-12-13: a PayPlus page opened on 7.12 and never paid left his browser's draft
  // locked, so every visit to /create ended in CHECKOUT_IN_PROGRESS on the name step.
  it.each([["an issued payment page", { id: "synthetic-order" }], ["no payment attempt", null]] as const)(
    "with %s, the name step continues or starts fresh without editing a locked draft", async (_kind, order) => {
      f.purchasing = "on";
      f.user.mockResolvedValue({ id: "synthetic-owner", email: "buyer@example.invalid" });
      f.draft.mockResolvedValue({ id: "synthetic-draft", childProfileId: "synthetic-profile", familyChildId: null,
        childProfile: { displayName: "Synthetic", ageYears: 6 }, searchLevel: null });
      const findFirst = vi.fn().mockResolvedValue(order);
      f.container.mockReturnValue({ db: { order: { findFirst } } });
      const page = await CreateNamePage({ searchParams: Promise.resolve({}) });
      const form = (page.props as { children: { props: Record<string, unknown> } }).children;
      expect(form.props.fresh).toBe(order !== null);
      expect(form.props.draftGameId).toBe(order ? undefined : "synthetic-draft");
      expect(form.props.initialName).toBe("Synthetic");
      expect(findFirst.mock.calls[0]![0].where.gameId).toBe("synthetic-draft");
    });

  it.each([["en", "USD"], ["he", "ILS"]] as const)("the name step says the price and the refund before asking for anything (%s)", async (locale, currency) => {
    Object.assign(f, { purchasing: "on", locale, currency });
    f.user.mockResolvedValue(null); f.draft.mockResolvedValue(null); f.container.mockReturnValue({ db: {} });
    const page = await CreateNamePage({ searchParams: Promise.resolve({}) });
    const view = render(<>{(page.props as { lead: React.ReactNode }).lead}</>);
    const t = getDict(locale);
    expect(view.container.textContent).toBe(t.common.offerPrice.replace("{price}", formatMoney(WORLD_PRICES[currency].first, currency, locale)) + t.common.offerRefund);
  });

  it("every step says how to cancel, beside the payment fact", async () => {
    f.purchasing = "on";
    render(await CreateFrame({ step: 1, title: "Synthetic photo", user: null, isAdmin: false, children: null }));
    expect(screen.getByRole("link", { name: getDict("en").create.assurance.refundLink }).getAttribute("href")).toBe("/cancellation");
  });

  it.each(["en", "he"] as const)("%s labels the free Wizard from the first step", async locale => {
    f.appEnv = "qa";
    f.mockWizard = "on";
    f.locale = locale;
    render(await CreateFrame({ step: 0, title: "Synthetic start", user: null, isAdmin: false, children: null }));
    const notice = getDict(locale).create.qaSimulation;
    expect(screen.getByText(notice.title).parentElement?.textContent).toContain(notice.description);
  });

  it("prefills an authorized legacy draft on the fresh wizard without reusing its ID", async () => {
    f.purchasing = "on";
    f.user.mockResolvedValue(null);
    f.draft.mockResolvedValue({ id: "synthetic-old-draft", childProfileId: "synthetic-profile", familyChildId: null,
      childProfile: { displayName: "Synthetic", ageYears: 6 }, searchLevel: "explorers" });
    f.container.mockReturnValue({ db: { order: { findFirst: vi.fn().mockResolvedValue(null) } } });
    f.needsRestart.mockResolvedValue(true);
    const page = await CreateNamePage({ searchParams: Promise.resolve({ fresh: "1", draft: "synthetic-old-draft" }) });
    const children = (page.props.children as React.ReactElement<{ children: React.ReactElement<Record<string, unknown>>[] }>).props.children;
    const form = children[1]!;
    expect(f.draft).toHaveBeenCalledWith("synthetic-old-draft", "creation");
    expect(form.props).toMatchObject({ initialName: "Synthetic", initialAge: 6, initialLevel: "explorers", fresh: true });
    expect(form.props.draftGameId).toBeUndefined();
  });

  it("keeps the prefilled fresh form and offers payment management when a legacy draft has an open order", async () => {
    f.purchasing = "on";
    f.user.mockResolvedValue(null);
    f.draft.mockResolvedValue({ id: "synthetic-old-draft", childProfileId: "synthetic-profile", familyChildId: null,
      childProfile: { displayName: "Synthetic", ageYears: 6 }, searchLevel: "explorers" });
    f.container.mockReturnValue({ db: { order: { findFirst: vi.fn().mockResolvedValue({ id: "synthetic-open-order" }) } } });
    f.needsRestart.mockResolvedValue(true);
    const page = await CreateNamePage({ searchParams: Promise.resolve({}) });
    const children = (page.props.children as React.ReactElement<{ children: React.ReactElement<Record<string, unknown>>[] }>).props.children;
    expect(children[1]!.props).toMatchObject({ fresh: true, initialAge: 6, initialName: "Synthetic" });
    expect(children[1]!.props.draftGameId).toBeUndefined();
    const notice = children[0]!.props.children as React.ReactElement<Record<string, unknown>>[];
    expect(notice[1]!.props.href).toBe("/checkout/close?game=synthetic-old-draft");
  });
});
