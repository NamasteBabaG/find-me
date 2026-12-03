// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDict } from "@/i18n";
import { I18nProvider } from "@/i18n/client";
import type { FlowError, FlowErrorCode } from "@/i18n/errors";
import { CheckoutForm } from "./CheckoutForm";

const state = vi.hoisted(() => ({ result: null as FlowError | null }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof import("react")>(),
  useActionState: () => [state.result, () => undefined, false],
}));
vi.mock("../create/actions", () => ({ checkoutAction: vi.fn() }));

const dict = getDict("he");
beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderError(code: FlowErrorCode) {
  state.result = { ok: false, code, reason: "synthetic fallback" };
  return render(
    <I18nProvider locale="he" dict={dict}>
      <CheckoutForm defaultEmail="parent@example.invalid" priceLabel="₪39.90" outcome={null} />
    </I18nProvider>,
  );
}

describe("checkout form errors", () => {
  it.each(["CHECKOUT_IN_PROGRESS", "CHECKOUT_LINK_UNAVAILABLE"] as const)("shows %s as a checkout alert", code => {
    const view = renderError(code);
    expect(view.getByRole("alert").textContent).toBe(dict.errors[code]);
    expect(view.getByRole("textbox", { name: dict.create.checkout.emailLabel }).hasAttribute("aria-invalid")).toBe(false);
  });

  it("marks the email field when the address is invalid", () => {
    const view = renderError("INVALID_EMAIL");
    expect(view.getByRole("alert").id).toBe("email-error");
    expect(view.getByRole("textbox", { name: dict.create.checkout.emailLabel }).getAttribute("aria-invalid")).toBe("true");
  });
});
