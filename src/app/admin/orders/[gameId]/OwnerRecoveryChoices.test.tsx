// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { getDict, tf } from "@/i18n";
import { OwnerRecoveryChoices } from "./OwnerRecoveryChoices";

vi.mock("../../one-hide-owner-action", () => ({ authorizeOneHideOwnerRecovery: vi.fn() }));

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("requires a complete choice for both hides and refreshes consent when the cap changes", () => {
  const copy = getDict("he").adminOneHideRecovery;
  const firstCandidate = "ast_lp_" + "a".repeat(24);
  const secondCandidate = "ast_lp_" + "b".repeat(24);
  render(<OwnerRecoveryChoices gameId="synthetic-game" copy={copy} hides={[
    { hideId: "first-hide", candidates: [firstCandidate, secondCandidate], canRepair: true },
    { hideId: "second-hide", candidates: [], canRepair: true },
  ]} />);
  const first = within(screen.getByRole("group", { name: "first-hide" }));
  const second = within(screen.getByRole("group", { name: "second-hide" }));
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: copy.authorize });
  expect(first.getByRole("link", { name: tf(copy.preview, { number: 2 }) }).getAttribute("href")).toBe(`/api/assets/${secondCandidate}`);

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
  expect(data.get("confirm")).toBe("yes");

  fireEvent.change(cap, { target: { value: "0.60" } });
  expect(submit.disabled).toBe(true);
});
