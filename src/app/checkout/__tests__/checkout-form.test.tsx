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
 * wiping the address the parent had typed (UX audit, 2026-11-30); the address and the tick are now held in state.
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
});
