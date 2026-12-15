// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/client";
import { en } from "@/i18n/dictionaries/en";

const actions = vi.hoisted(() => ({ checkoutAction: vi.fn() }));
vi.mock("../../create/actions", () => actions);
import { CheckoutForm } from "../CheckoutForm";

beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

/**
 * React resets an uncontrolled form once its action returns. The checkout used to answer a missing tick by also
 * wiping the address the parent had typed, so the next press said the email was missing (two parents,
 * 2026-12-14). The address and the tick are held in state.
 */
describe("checkout form keeps what the parent typed", () => {
  it("still shows the typed address after the server asks for the terms tick", async () => {
    actions.checkoutAction.mockResolvedValue({ ok: false, code: "TERMS_REQUIRED" });
    const view = render(<I18nProvider locale="en" dict={en}><CheckoutForm defaultEmail="" priceLabel="$10" outcome={null} draftGameId="game_synthetic" /></I18nProvider>);
    const email = view.getByLabelText(en.create.checkout.emailLabel) as HTMLInputElement;
    fireEvent.change(email, { target: { value: "parent@example.test" } });
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    await waitFor(() => expect(actions.checkoutAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(view.container.querySelector("#terms-error")).toBeTruthy());
    expect((view.getByLabelText(en.create.checkout.emailLabel) as HTMLInputElement).value).toBe("parent@example.test");
  });

  it("keeps the terms tick after an unrelated error", async () => {
    actions.checkoutAction.mockResolvedValue({ ok: false, code: "TOO_MANY_REQUESTS" });
    const view = render(<I18nProvider locale="en" dict={en}><CheckoutForm defaultEmail="" priceLabel="$10" outcome={null} draftGameId="game_synthetic" /></I18nProvider>);
    fireEvent.change(view.getByLabelText(en.create.checkout.emailLabel), { target: { value: "parent@example.test" } });
    fireEvent.click(view.getByRole("checkbox"));
    expect((view.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    await waitFor(() => expect(actions.checkoutAction).toHaveBeenCalledTimes(1));
    expect((view.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect((view.getByLabelText(en.create.checkout.emailLabel) as HTMLInputElement).value).toBe("parent@example.test");
  });

  it("offers the meant address after a typo is stopped, and one tap puts it in", async () => {
    actions.checkoutAction.mockResolvedValue({ ok: false, code: "EMAIL_TYPO", params: { suggestion: "parent@gmail.com" } });
    const view = render(<I18nProvider locale="en" dict={en}><CheckoutForm defaultEmail="" priceLabel="$10" outcome={null} draftGameId="game_synthetic" /></I18nProvider>);
    fireEvent.change(view.getByLabelText(en.create.checkout.emailLabel), { target: { value: "parent@gmail.comb" } });
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    await waitFor(() => expect(view.container.querySelector("#email-error")?.textContent).toContain("parent@gmail.com"));
    fireEvent.click(view.getByRole("button", { name: "Use parent@gmail.com" }));
    expect((view.getByLabelText(en.create.checkout.emailLabel) as HTMLInputElement).value).toBe("parent@gmail.com");
    expect(view.queryByRole("button", { name: "Use parent@gmail.com" })).toBeNull();
  });

  it("lets the parent keep the address as typed, and sends that exact address back with every later press", async () => {
    actions.checkoutAction.mockResolvedValueOnce({ ok: false, code: "EMAIL_TYPO", params: { suggestion: "parent@gmail.com" } }).mockResolvedValue({ ok: false, code: "TERMS_REQUIRED" });
    const view = render(<I18nProvider locale="en" dict={en}><CheckoutForm defaultEmail="" priceLabel="$10" outcome={null} draftGameId="game_synthetic" /></I18nProvider>);
    fireEvent.change(view.getByLabelText(en.create.checkout.emailLabel), { target: { value: "parent@xmail.com" } });
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    await waitFor(() => expect(view.getByRole("button", { name: en.create.checkout.keepTyped })).toBeTruthy());
    expect((actions.checkoutAction.mock.calls[0]![1] as FormData).get("keptEmail")).toBeNull();
    await act(async () => { fireEvent.click(view.getByRole("button", { name: en.create.checkout.keepTyped })); });
    await waitFor(() => expect(actions.checkoutAction).toHaveBeenCalledTimes(2));
    const kept = actions.checkoutAction.mock.calls[1]![1] as FormData;
    expect(kept.get("email")).toBe("parent@xmail.com");
    expect(kept.get("keptEmail")).toBe("parent@xmail.com");
    // The terms tick was missing; the next press still carries the confirmation.
    await waitFor(() => expect(view.container.querySelector("#terms-error")).toBeTruthy());
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    await waitFor(() => expect(actions.checkoutAction).toHaveBeenCalledTimes(3));
    expect((actions.checkoutAction.mock.calls[2]![1] as FormData).get("keptEmail")).toBe("parent@xmail.com");
  });

  it("does not carry a confirmation over to a different address", async () => {
    actions.checkoutAction.mockResolvedValueOnce({ ok: false, code: "EMAIL_TYPO", params: { suggestion: "parent@gmail.com" } }).mockResolvedValue({ ok: false, code: "TERMS_REQUIRED" });
    const view = render(<I18nProvider locale="en" dict={en}><CheckoutForm defaultEmail="" priceLabel="$10" outcome={null} draftGameId="game_synthetic" /></I18nProvider>);
    fireEvent.change(view.getByLabelText(en.create.checkout.emailLabel), { target: { value: "parent@xmail.com" } });
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    await act(async () => { fireEvent.click(await view.findByRole("button", { name: en.create.checkout.keepTyped })); });
    await waitFor(() => expect(actions.checkoutAction).toHaveBeenCalledTimes(2));
    fireEvent.change(view.getByLabelText(en.create.checkout.emailLabel), { target: { value: "parent@gmail.comb" } });
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    await waitFor(() => expect(actions.checkoutAction).toHaveBeenCalledTimes(3));
    expect((actions.checkoutAction.mock.calls[2]![1] as FormData).get("keptEmail")).toBeNull();
  });
});
