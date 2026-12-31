// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/i18n/client";
import { en } from "@/i18n/dictionaries/en";
import { he } from "@/i18n/dictionaries/he";

const actions = vi.hoisted(() => ({ checkoutAction: vi.fn(), closePaymentAction: vi.fn() }));
vi.mock("../../create/actions", () => actions);
vi.mock("../close/actions", () => actions);
import { CheckoutForm } from "../CheckoutForm";
import { ClosePaymentForm } from "../close/ClosePaymentForm";

beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("opens the payment page as a new document, and pay works again when the browser restores this page", async () => {
  const assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
  actions.checkoutAction.mockImplementation(async () => ({ ok: true, checkoutPage: "/checkout/pay?order=synthetic-order" }));
  const view = render(<I18nProvider locale="en" dict={en}><CheckoutForm defaultEmail="parent@example.invalid" priceLabel="$10" outcome={null} /></I18nProvider>);
  const press = () => act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
  const button = () => view.getByRole("button") as HTMLButtonElement;
  await press();
  expect(assign.mock.calls).toEqual([["/checkout/pay?order=synthetic-order"]]);
  expect(button().disabled).toBe(true);
  await press();
  expect(actions.checkoutAction).toHaveBeenCalledOnce();
  await act(async () => { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); });
  expect(button().disabled).toBe(false);
  await press();
  expect(assign).toHaveBeenCalledTimes(2);
});

describe.each([{ locale: "he", dict: he }, { locale: "en", dict: en }] as const)("checkout feedback in $locale", ({ locale, dict }) => {
  it("keeps the original in-progress copy when a close request is unresolved", async () => {
    actions.closePaymentAction.mockResolvedValue({ ok: false, code: "CHECKOUT_IN_PROGRESS" });
    const view = render(<I18nProvider locale={locale} dict={dict}><ClosePaymentForm gameId="game_synthetic" orderId="order_synthetic" /></I18nProvider>);
    await act(async () => { fireEvent.submit(view.container.querySelector("form")!); });
    expect(await view.findByRole("alert")).toHaveProperty("textContent", locale === "he"
      ? "תשלום קודם עדיין פתוח. צריך להשלים או לסגור אותו לפני שמתחילים תשלום נוסף."
      : "An earlier payment is still open. Finish it or close it before starting another payment.");
  });

  async function submit(code: string, value = "parent@example.invalid", accept = true) {
    actions.checkoutAction.mockResolvedValue({ ok: false, code });
    const view = render(<I18nProvider locale={locale} dict={dict}><CheckoutForm defaultEmail="" priceLabel="$10" outcome={null} /></I18nProvider>);
    const email = view.getByRole("textbox") as HTMLInputElement;
    const terms = view.getByRole("checkbox") as HTMLInputElement;
    fireEvent.change(email, { target: { value } });
    if (accept) fireEvent.click(terms);
    const button = view.getByRole("button");
    button.focus();
    await act(async () => { fireEvent.click(button); });
    return { view, email, terms, button };
  }

  it("announces the existing payment as form status and preserves the inputs", async () => {
    const { view, email, terms, button } = await submit("CHECKOUT_IN_PROGRESS");
    const status = view.getByRole("status");
    expect(status.textContent).toMatch(locale === "he"
      ? /ההזמנה נשמרה.*מסך ההכנה יתעדכן.*אם התשלום כבר בוצע, אין צורך לשלם שוב/
      : /Your order is saved.*preparation page will update.*If the payment has already been made, there’s no need to pay again/);
    expect(status.closest(".fm-field")).toBeNull();
    expect(email.hasAttribute("aria-invalid")).toBe(false);
    expect(email.getAttribute("aria-describedby")).toBe("email-hint");
    expect(terms.hasAttribute("aria-invalid")).toBe(false);
    expect(email.value).toBe("parent@example.invalid");
    expect(terms.checked).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it("offers a retry when checkout could not open, without claiming that an order was saved", async () => {
    const { view, email, button } = await submit("CHECKOUT_OPEN_FAILED");
    expect(view.getByRole("alert").textContent).toBe(locale === "he"
      ? "לא הצלחנו לפתוח את התשלום. אפשר לנסות שוב."
      : "We couldn’t open the payment page. You can try again.");
    expect(view.getByRole("status").textContent).toBe("");
    expect(email.hasAttribute("aria-invalid")).toBe(false);
    expect(button).toHaveProperty("disabled", false);
  });

  it.each(["TOO_MANY_REQUESTS", "SERVICE_UNAVAILABLE", "PURCHASING_CLOSED"] as const)("keeps %s at form level", async code => {
    const { view, email } = await submit(code);
    const alert = view.getByRole("alert");
    expect(alert.textContent).toBe(dict.errors[code]);
    expect(alert.closest(".fm-field")).toBeNull();
    expect(email.hasAttribute("aria-invalid")).toBe(false);
  });

  it.each(["INVALID_EMAIL", "TERMS_REQUIRED"] as const)("focuses and describes the field for %s until it changes", async code => {
    const invalidEmail = code === "INVALID_EMAIL";
    const { view, email, terms } = await submit(code, invalidEmail ? "invalid" : undefined, invalidEmail);
    const [invalid, valid] = invalidEmail ? [email, terms] : [terms, email];
    const alert = view.getByRole("alert");
    expect(invalid.getAttribute("aria-invalid")).toBe("true");
    expect(invalid.getAttribute("aria-describedby")?.split(" ")).toContain(alert.id);
    expect(valid.hasAttribute("aria-invalid")).toBe(false);
    expect(document.activeElement).toBe(invalid);
    if (invalidEmail) fireEvent.change(email, { target: { value: "fixed@example.invalid" } });
    else fireEvent.click(terms);
    expect(invalid.hasAttribute("aria-invalid")).toBe(false);
  });
});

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
    await waitFor(() => expect(view.container.querySelector("#email-typo")?.textContent).toContain("parent@gmail.com"));
    expect(view.getByRole("textbox").hasAttribute("aria-invalid")).toBe(false);
    expect(view.getByRole("textbox").getAttribute("aria-describedby")).toBe("email-hint email-typo");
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

describe("anonymous checkout counting in the form", () => {
  const show = (props: Partial<React.ComponentProps<typeof CheckoutForm>>) => render(<I18nProvider locale="en" dict={en}>
    <CheckoutForm defaultEmail="parent@example.invalid" priceLabel="$10" outcome={null} draftGameId="game_synthetic" {...props} /></I18nProvider>);
  const press = async (view: ReturnType<typeof show>) => { await act(async () => { fireEvent.submit(view.container.querySelector("form")!); }); };
  const firstPresses = () => actions.checkoutAction.mock.calls.map(([, form]) => (form as FormData).get("firstPress"));
  let sent: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    sessionStorage.clear(); sent = vi.fn(async () => new Response(null)); vi.stubGlobal("fetch", sent);
    actions.checkoutAction.mockResolvedValue({ ok: false, code: "TERMS_REQUIRED" });
  });

  it("reports an opened screen once per tab, with no draft or address, and marks only the first press", async () => {
    const view = show({ counted: true });
    await press(view); await press(view); cleanup(); show({ counted: true });
    expect(sent.mock.calls).toEqual([["/api/checkout/seen", { method: "POST", body: "opened", keepalive: true }]]);
    expect(firstPresses()).toEqual(["1", null]);
  });
  it("reports a return from the payment page instead of a new opening", () => {
    show({ counted: true, outcome: "declined" });
    expect(sent.mock.calls.map(([, init]) => init.body)).toEqual(["declined"]);
  });
  it("sends and marks nothing when counting is off", async () => {
    await press(show({}));
    expect(sent).not.toHaveBeenCalled(); expect(firstPresses()).toEqual([null]); expect(sessionStorage.length).toBe(0);
  });
});
