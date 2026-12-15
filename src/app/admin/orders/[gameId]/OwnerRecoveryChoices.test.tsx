// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getDict, tf } from "@/i18n";
import { OwnerRecoveryChoices } from "./OwnerRecoveryChoices";

vi.mock("../../one-hide-owner-action", () => ({ authorizeOneHideOwnerRecovery: vi.fn() }));

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("requires at least forty cents in the form before allowing consent", () => {
  const copy = getDict("he").adminOneHideRecovery;
  render(<OwnerRecoveryChoices gameId="synthetic-game" copy={copy} budget={{ committedMicroUsd: 0, capMicroUsd: 4_000_000 }} hides={[
    { hideId: "first-hide", candidates: [], canRepair: true },
  ]} />);
  fireEvent.click(screen.getByRole("radio", { name: copy.repair }));
  const cap = screen.getByLabelText<HTMLInputElement>(copy.cap);
  fireEvent.change(cap, { target: { value: "0.39" } });
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(cap.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(tf(copy.capMinimum, { minimum: "$0.40" }))).toBeTruthy();
  fireEvent.change(cap, { target: { value: "0.40" } });
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: copy.authorize }).disabled).toBe(false);
});

it("requires a complete choice for both hides and refreshes consent when the cap changes", () => {
  const copy = getDict("he").adminOneHideRecovery;
  const firstCandidate = "ast_lp_" + "a".repeat(24);
  const secondCandidate = "ast_lp_" + "b".repeat(24);
  render(<OwnerRecoveryChoices gameId="synthetic-game" copy={copy} budget={{ committedMicroUsd: 3_000_000, capMicroUsd: 4_000_000 }} hides={[
    { hideId: "first-hide", candidates: [firstCandidate, secondCandidate], canRepair: true },
    { hideId: "second-hide", candidates: [], canRepair: true },
  ]} />);
  const first = within(screen.getByRole("group", { name: "first-hide" }));
  const second = within(screen.getByRole("group", { name: "second-hide" }));
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: copy.authorize });
  expect(first.getByRole("link", { name: tf(copy.preview, { number: 2 }) }).getAttribute("href"))
    .toBe(`/api/admin/games/synthetic-game/owner-recovery/candidates/first-hide/${secondCandidate}`);

  fireEvent.click(first.getByRole("radio", { name: copy.choose }));
  fireEvent.click(first.getByRole("radio", { name: tf(copy.candidate, { number: 2 }) }));
  fireEvent.change(first.getByLabelText(copy.reason), { target: { value: "The crop fits the board." } });
  expect(submit.disabled).toBe(true);
  expect(screen.queryByRole("checkbox")).toBeNull();

  fireEvent.click(second.getByRole("radio", { name: copy.repair }));
  const cap = second.getByLabelText<HTMLInputElement>(copy.cap);
  expect(cap.value).toBe("");
  fireEvent.change(cap, { target: { value: "0.65" } });
  expect(submit.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(submit.disabled).toBe(false);

  const data = new FormData(submit.form!);
  expect(data.getAll("hideId")).toEqual(["first-hide", "second-hide"]);
  expect(data.get("assetId.0")).toBe(secondCandidate);
  expect(data.get("cap.1")).toBe("0.65");
  expect(data.has("worldCeiling")).toBe(false);
  expect(data.get("confirm")).toBe("yes");

  fireEvent.change(cap, { target: { value: "0.60" } });
  expect(submit.disabled).toBe(true);
});

it("shows the committed amount and required room, and submits only a ceiling that fits both repairs", () => {
  const copy = getDict("en").adminOneHideRecovery;
  render(<OwnerRecoveryChoices gameId="synthetic-game" copy={copy} budget={{ committedMicroUsd: 4_226_508, capMicroUsd: 4_000_000 }} hides={[
    { hideId: "first-hide", candidates: [], canRepair: true },
    { hideId: "second-hide", candidates: [], canRepair: true },
  ]} />);
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: copy.authorize });
  expect(screen.queryByRole("combobox")).toBeNull();
  for (const hideId of ["first-hide", "second-hide"]) {
    const hide = within(screen.getByRole("group", { name: hideId }));
    fireEvent.click(hide.getByRole("radio", { name: copy.repair }));
    fireEvent.change(hide.getByLabelText(copy.cap), { target: { value: "0.40" } });
  }

  expect(screen.getByText("$4.226508")).toBeTruthy();
  expect(screen.getByText("$0.80")).toBeTruthy();
  const ceiling = screen.getByRole<HTMLSelectElement>("combobox");
  expect(ceiling.value).toBe("");
  expect([...ceiling.options].map(option => option.value)).toEqual(["", "5", "6"]);
  fireEvent.change(ceiling, { target: { value: "5" } });
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(submit.disabled).toBe(true);

  fireEvent.change(ceiling, { target: { value: "6" } });
  fireEvent.click(screen.getByRole("checkbox"));
  expect(submit.disabled).toBe(false);
  expect(new FormData(submit.form!).get("worldCeiling")).toBe("6");
  fireEvent.change(ceiling, { target: { value: "5" } });
  fireEvent.change(ceiling, { target: { value: "6" } });
  expect(submit.disabled).toBe(true);
});

it("requires an owner ceiling to cover existing commitments even when both drawings are stored", () => {
  const copy = getDict("en").adminOneHideRecovery;
  const hides = ["first-hide", "second-hide"].map(hideId => ({ hideId, candidates: [`synthetic-${hideId}`], canRepair: false }));
  render(<OwnerRecoveryChoices gameId="synthetic-game" copy={copy} budget={{ committedMicroUsd: 4_226_508, capMicroUsd: 4_000_000 }} hides={hides} />);
  for (const { hideId } of hides) {
    const hide = within(screen.getByRole("group", { name: hideId }));
    fireEvent.click(hide.getByRole("radio", { name: copy.choose }));
    fireEvent.click(hide.getByRole("radio", { name: tf(copy.candidate, { number: 1 }) }));
    fireEvent.change(hide.getByLabelText(copy.reason), { target: { value: "The whole drawing is visible." } });
  }
  const ceiling = screen.getByRole<HTMLSelectElement>("combobox");
  expect(screen.getByText("$4.226508")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.change(ceiling, { target: { value: "5" } });
  fireEvent.click(screen.getByRole("checkbox"));
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: copy.authorize });
  expect(submit.disabled).toBe(false);
  const data = new FormData(submit.form!);
  expect(data.get("worldCeiling")).toBe("5");
  expect(data.has("cap.0") || data.has("cap.1")).toBe(false);
});
