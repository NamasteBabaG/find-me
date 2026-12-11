// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/client";
import { he } from "@/i18n/dictionaries/he";
import { CreatingStatus } from "../[gameId]/CreatingStatus";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const answer = (status: number, body: unknown) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

it("says at once that the QA sign-in ran out, with a way back to this game", async () => {
  vi.stubGlobal("fetch", answer(401, { ok: false, code: "QA_ACCESS_REQUIRED" }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(view.getByText(he.create.creating.qaSignedOut)).toBeTruthy());
  expect(view.getByRole("link", { name: he.create.creating.qaSignIn }).getAttribute("href")).toBe("/qa-access?next=%2Fcreating%2Fgame_1");
});

/** The status route answers `status`; the payment check answers `check`. */
const routes = (status: Record<string, unknown>, check = "pending") => vi.fn(async (url: string) => new Response(JSON.stringify(
  String(url).endsWith("/payment-check") ? { ok: true, result: check } : status), { status: 200, headers: { "content-type": "application/json" } }));
const calls = (path: string) => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith(path));

it("payment-return/v1: back from the payment page, a welcome and a drawing, the server asked, and no second payment offered", async () => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false, paymentCheck: false }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(view.getByText(cr.confirmingPayment)).toBeTruthy());
  expect(view.getByText(/העולם של נועה/)).toBeTruthy();
  expect(view.getByRole("img", { name: cr.confirmingArt })).toBeTruthy();
  expect(view.queryByRole("link", { name: cr.backToCheckout })).toBeNull();
  expect(view.queryByText(cr.paymentCheckWrite)).toBeNull();
  await waitFor(() => expect(calls("/payment-check")).toHaveLength(1));
  expect(calls("/payment-check")[0]?.[1]).toMatchObject({ method: "POST" });
});

it("payment-step/v1: the payment is the first step of the creation screen, current while it is confirmed and done after", async () => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false }));
  const pending = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(pending.getByText(cr.paymentStep)).toBeTruthy());
  expect(pending.getByRole("heading", { level: 1 }).textContent).toBe("מכינים את ההרפתקה של נועה");
  const waiting = pending.getAllByRole("listitem");
  expect(waiting[0]?.textContent).toBe(cr.paymentStep);
  expect(waiting[0]?.getAttribute("aria-current")).toBe("step");
  expect(waiting[1]?.textContent).toContain(cr.milestones.photo);
  expect(waiting.filter((li) => li.getAttribute("aria-current"))).toHaveLength(1);
  cleanup();

  vi.stubGlobal("fetch", routes({ status: "GENERATING", done: false, failed: false, state: "working", percent: 20, pending: false,
    milestones: { photo: "done", character: "active", hiding: "todo", assemble: "todo", check: "todo" }, current: "character",
    avatarUrl: null, spotsDone: 0, spotsTotal: 27, place: null }));
  const paid = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(paid.getByText(cr.paymentStepDone)).toBeTruthy());
  const making = paid.getAllByRole("listitem");
  expect(making[0]?.textContent).toBe(cr.paymentStepDone);
  expect(making[0]?.getAttribute("aria-current")).toBeNull();
  expect(making[2]?.getAttribute("aria-current")).toBe("step");
  expect(paid.queryByText(cr.paymentStep)).toBeNull();
});

it("payment-return/v1: a paid answer reads the status again at once, without waiting out the interval", async () => {
  vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false }, "paid"));
  render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(calls("/status").length).toBeGreaterThanOrEqual(2), { timeout: 1_500 });
});

it("acknowledges the processor found a charge while showing support and no payment retry", async () => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false }, "charge-seen"));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(view.getByRole("status").textContent).toContain(cr.paymentChargeSeen));
  expect(view.queryByRole("link", { name: cr.backToCheckout })).toBeNull();
});

it("payment-return/v1 and payment-stuck/v1: later it explains the wait and offers help for the existing checkout", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const cr = he.create.creating;
    vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false, paymentCheck: true }));
    const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
    await waitFor(() => expect(view.getByText(cr.confirmingPayment)).toBeTruthy());
    // The 45 s timer is armed by an effect after that render, and on a loaded machine the effect can run after a
    // single advance. Step the clock until the page moves on. vi.waitFor keeps its own deadline on real timers, so the
    // fake clock cannot expire it.
    await vi.waitFor(async () => {
      await act(async () => { vi.advanceTimersByTime(15_000); });
      expect(view.getByText(cr.waitingPayment)).toBeTruthy();
    }, { timeout: 5_000, interval: 50 });
    expect(view.getByText(cr.waitingPaymentLead)).toBeTruthy();
    expect(view.getByRole("status").textContent).toContain(cr.paymentCheck);
    expect(view.getByRole("link", { name: cr.paymentCheckWrite }).getAttribute("href")).toBe("/support?order=game_1");
    expect(view.queryByRole("link", { name: cr.backToCheckout })).toBeNull();
    // The page stops asking once the server's own bound is reached.
    await act(async () => { vi.advanceTimersByTime(120_000); });
    expect(calls("/payment-check").length).toBeLessThanOrEqual(12);
  } finally { vi.useRealTimers(); }
});

it("a failed payment keeps its retry button, and asks the provider nothing", async () => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", routes({ status: "PAYMENT_FAILED", done: false, failed: false }));
  const failed = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(failed.getByText(cr.paymentFailed)).toBeTruthy());
  expect(failed.getByRole("link", { name: cr.backToCheckout }).className).toContain("fm-btn--secondary");
  expect(calls("/payment-check")).toHaveLength(0);
});

it("keeps quiet about a passing server error, and never calls it a sign-in", async () => {
  vi.stubGlobal("fetch", answer(500, { ok: false }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(view.queryByText(he.create.creating.qaSignedOut)).toBeNull();
});
