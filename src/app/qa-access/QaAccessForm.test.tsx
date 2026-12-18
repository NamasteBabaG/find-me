// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { QaAccessForm } from "./QaAccessForm";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const invite = "#gsr_" + "0".repeat(20) + "." + "a".repeat(43);
it.each([
  ["/friends", invite, invite],
  ["/friends", "#bad-fragment", ""],
  ["/friends", invite + "&extra", ""],
  ["/family", invite, ""],
  ["/he", "#extra-games", "#extra-games"],
  ["/", invite, ""],
])("only carries a recognized fragment on the matching QA destination %s", (next, hash, expected) => {
  vi.stubGlobal("React", React);
  window.history.replaceState(null, "", "/qa-access" + hash);
  const page = render(<QaAccessForm next={next}><button type="submit">Go</button></QaAccessForm>);
  const form = page.container.querySelector("form")!;
  fireEvent.submit(form);
  const url = new URL(form.action);
  expect(url.pathname).toBe("/qa-access/login");
  expect(url.hash).toBe(expected);
  expect(url.search).toBe("");
  expect([...new FormData(form)]).toEqual([["next", next]]);
});
