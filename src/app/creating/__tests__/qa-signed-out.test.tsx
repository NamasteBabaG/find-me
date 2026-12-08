// @vitest-environment jsdom
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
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

it("payment-stuck/v1: after 15 unconfirmed minutes, tells the parent not to pay again and where to write, with paying quieter", async () => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", answer(200, { status: "CHECKOUT_PENDING", done: false, failed: false, paymentCheck: true }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(view.getByText(cr.waitingPayment)).toBeTruthy());
  expect(view.getByRole("status").textContent).toContain(cr.paymentCheck);
  expect(view.getByRole("link", { name: cr.paymentCheckWrite }).getAttribute("href")).toBe("/support?order=game_1");
  expect(view.getByRole("link", { name: cr.backToCheckout }).className).toContain("fm-btn--ghost");
});

it("payment-stuck/v1: says nothing more while the payment is fresh, and a failed payment keeps its retry button", async () => {
  const cr = he.create.creating;
  vi.stubGlobal("fetch", answer(200, { status: "CHECKOUT_PENDING", done: false, failed: false, paymentCheck: false }));
  const fresh = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(fresh.getByText(cr.waitingPayment)).toBeTruthy());
  expect(fresh.queryByText(cr.paymentCheckWrite)).toBeNull();
  cleanup();
  vi.stubGlobal("fetch", answer(200, { status: "PAYMENT_FAILED", done: false, failed: false }));
  const failed = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(failed.getByText(cr.paymentFailed)).toBeTruthy());
  expect(failed.getByRole("link", { name: cr.backToCheckout }).className).toContain("fm-btn--secondary");
});

it("keeps quiet about a passing server error, and never calls it a sign-in", async () => {
  vi.stubGlobal("fetch", answer(500, { ok: false }));
  const view = render(<I18nProvider locale="he" dict={he}><CreatingStatus gameId="game_1" childName="נועה" isAdmin={false} /></I18nProvider>);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(view.queryByText(he.create.creating.qaSignedOut)).toBeNull();
});
