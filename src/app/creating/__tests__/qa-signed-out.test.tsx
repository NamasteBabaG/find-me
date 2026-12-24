// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/client";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";
import { CreatingStatus } from "../[gameId]/CreatingStatus";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const answer = (status: number, body: unknown) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

it("says at once that the QA sign-in ran out, with a way back to this game", async () => {
  vi.stubGlobal("fetch", answer(401, { ok: false, code: "QA_ACCESS_REQUIRED" }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(view.getByText(he.create.creating.qaSignedOut)).toBeTruthy());
  expect(view.getByRole("link", { name: he.create.creating.qaSignIn }).getAttribute("href")).toBe("/qa-access?next=%2Fcreating%2Fgame_1");
});

const routes = (status: Record<string, unknown>) => vi.fn(async (url: string) =>
  url.endsWith("/payment-check") ? new Response(null, { status: 204 }) : Response.json(status));
const calls = (path: string) => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith(path));

it("payment-return/v1: back from the payment page, a welcome and a drawing, the server asked, and no second payment offered", async () => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false, paymentCheck: false }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  expect(view.getByRole("heading", { level: 1 }).textContent).toBe("מתחילים להכין את העולם של נועה");
  await waitFor(() => expect(view.getByText(cr.paymentStep)).toBeTruthy());
  expect(view.getAllByRole("heading").map(heading => heading.textContent)).toEqual(["מתחילים להכין את העולם של נועה"]);
  expect(view.getByRole("img", { name: cr.confirmingArt })).toBeTruthy();
  expect(view.queryByRole("link", { name: cr.backToCheckout })).toBeNull();
  expect(view.queryByText(cr.paymentCheckWrite)).toBeNull();
  await waitFor(() => expect(calls("/payment-check")).toHaveLength(1));
  expect(calls("/payment-check")[0]?.[1]).toMatchObject({ method: "POST" });
});

it("starts with the world's title in English while checkout is pending", async () => {
  vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false }));
  const view = render(<I18nProvider locale="en" dict={en}><CreatingStatus gameId="game_1" childName="Synthetic" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(view.getByText(en.create.creating.paymentStep)).toBeTruthy());
  expect(view.getAllByRole("heading").map(heading => heading.textContent)).toEqual(["We’re starting to make Synthetic’s world"]);
});

it("checks off the payment in the same list on the next status poll while observation is still in flight", async () => {
  vi.useFakeTimers();
  const cr = he.create.creating;
  let finishCheck!: (res: Response) => void;
  const paymentCheck = new Promise<Response>(resolve => { finishCheck = resolve; });
  let paid = false;
  const started = { status: "PAID", done: false, failed: false, state: "working", percent: 20, pending: true,
    milestones: { photo: "done", character: "active", hiding: "todo", assemble: "todo", check: "todo" },
    avatarUrl: null, spotsDone: 0, spotsTotal: 27, place: null };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/payment-check")) return paymentCheck;
    if (url.includes("/jobs/tick")) return Response.json({ ok: true });
    return Response.json(paid ? started : { status: "CHECKOUT_PENDING", done: false, failed: false });
  }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const heading = view.getByRole("heading", { level: 1 });
  const list = view.getByRole("list");
  const waiting = view.getAllByRole("listitem");
  expect(view.getByText(cr.paymentWait)).toBeTruthy();
  expect(waiting[0]?.textContent).toBe(cr.paymentStep);
  expect(waiting[0]?.getAttribute("aria-current")).toBe("step");
  expect(waiting[0]?.querySelector(".fm-spinner")).toBeTruthy();
  expect(waiting[1]?.textContent).toContain(cr.milestones.photo);
  expect(waiting.filter((li) => li.getAttribute("aria-current"))).toHaveLength(1);
  paid = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
  expect(view.getByText(cr.paymentStepDone)).toBeTruthy();
  expect(view.queryByText(cr.paymentWait)).toBeNull();
  expect(view.getByRole("heading", { level: 1 })).toBe(heading);
  expect(view.getByRole("list")).toBe(list);
  const making = view.getAllByRole("listitem");
  expect(making[0]?.textContent).toBe(cr.paymentStepDone);
  expect(making[0]?.getAttribute("aria-current")).toBeNull();
  expect(making[0]?.querySelector(".fm-spinner")).toBeNull();
  expect(making[2]?.getAttribute("aria-current")).toBe("step");
  expect(calls("/status")).toHaveLength(2);
  expect(calls("/payment-check")).toHaveLength(1);
  expect(calls("/tick?gameId=game_1")).toHaveLength(1);
  await act(async () => { finishCheck(new Response(null, { status: 204 })); });
});

it.each(["failure", "paid response"] as const)("ignores a diagnostic %s while payment waits for the signed callback", async outcome => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!url.endsWith("/payment-check")) return Response.json({ status: "CHECKOUT_PENDING", done: false, failed: false });
    if (outcome === "failure") throw new Error("Synthetic transport failure");
    return Response.json({ ok: true, result: "paid" });
  }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="Synthetic" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(calls("/payment-check")).toHaveLength(1));
  expect(view.getByRole("status").textContent).toBe("");
  expect(view.getByText(cr.paymentStep).closest("li")?.getAttribute("aria-current")).toBe("step");
  expect(view.queryByRole("link", { name: cr.paymentCheckWrite })).toBeNull();
  expect(calls("/status")).toHaveLength(1);
  expect(calls("/tick?gameId=game_1")).toHaveLength(0);
});

it("shows a draft owner the payment step without confirming payment or starting creation", async () => {
  vi.useFakeTimers();
  const cr = he.create.creating;
  vi.stubGlobal("fetch", routes({ status: "PHOTO_APPROVED", state: "working", done: false, failed: false, percent: 4,
    milestones: { photo: "done", character: "active", hiding: "todo", assemble: "todo", check: "todo" } }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="Synthetic" isAdmin={false} /></I18nProvider>);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(view.queryByText(cr.paymentStepDone)).toBeNull();
  const payment = view.getByText(cr.paymentStep).closest("li");
  expect(payment?.getAttribute("aria-current")).toBeNull();
  expect(payment?.querySelector(".fm-spinner")).toBeNull();
  expect(view.queryByRole("progressbar")).toBeNull();
  expect(calls("/payment-check")).toHaveLength(0);
});

it.each([false, true])("delays payment help for 45 seconds when the server reports paymentCheck=%s", async paymentCheck => {
  vi.useFakeTimers();
  try {
    const cr = he.create.creating;
    vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false, paymentCheck }));
    const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
    const live = view.getByRole("status");
    expect(live.textContent).toBe("");
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(view.getByRole("status")).toBe(live);
    expect(live.textContent).toBe("");
    expect(view.getByText(cr.paymentStep)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(44_999); });
    expect(view.queryByText(/אין צורך לשלם שוב/)).toBeNull();
    expect(view.queryByRole("link", { name: cr.paymentCheckWrite })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(view.getByRole("status")).toBe(live);
    expect(live.textContent).toContain("אם התשלום כבר בוצע, אין צורך לשלם שוב");
    expect(view.getByRole("link", { name: cr.paymentCheckWrite }).getAttribute("href")).toBe("/support?order=game_1");
    expect(view.getAllByRole("heading").map(heading => heading.textContent)).toEqual(["מתחילים להכין את העולם של נועה"]);
    expect(view.queryByRole("link", { name: cr.backToCheckout })).toBeNull();
    expect(calls("/payment-check")).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});

it("aligns the illustration animations, cancels them for reduced motion, and cancels them on unmount", async () => {
  const preference = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal("matchMedia", vi.fn(() => preference));
  vi.stubGlobal("fetch", routes({ status: "CHECKOUT_PENDING", done: false, failed: false }));
  const animations: { startTime: number | null; cancel: ReturnType<typeof vi.fn> }[] = [];
  const animate = vi.fn(() => {
    const animation = { startTime: null, cancel: vi.fn() };
    animations.push(animation);
    return animation;
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
  Object.defineProperty(document, "timeline", { configurable: true, value: { currentTime: 347 } });
  document.documentElement.style.setProperty("--dur-4", "1200ms");
  try {
    expect(getComputedStyle(document.documentElement).getPropertyValue("--dur-4")).toBe("1200ms");
    const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="Synthetic" isAdmin={false} /></I18nProvider>);
    await waitFor(() => expect(view.getByRole("img", { name: he.create.creating.confirmingArt })).toBeTruthy());
    expect(animate).not.toHaveBeenCalled();
    act(() => { preference.matches = false; preference.dispatchEvent(new Event("change")); });
    await waitFor(() => expect(animations.length).toBeGreaterThan(1));
    expect(animations.every(animation => animation.startTime === 347)).toBe(true);
    act(() => { preference.matches = true; preference.dispatchEvent(new Event("change")); });
    expect(animations.every(animation => animation.cancel.mock.calls.length === 1)).toBe(true);
    act(() => { preference.matches = false; preference.dispatchEvent(new Event("change")); });
    const restarted = animations.filter(animation => !animation.cancel.mock.calls.length);
    expect(restarted.length).toBeGreaterThan(1);
    view.unmount();
    expect(restarted.every(animation => animation.cancel.mock.calls.length === 1)).toBe(true);
  } finally {
    Reflect.deleteProperty(Element.prototype, "animate");
    Reflect.deleteProperty(document, "timeline");
    document.documentElement.style.removeProperty("--dur-4");
  }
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
