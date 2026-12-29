// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { he } from "@/i18n/dictionaries/he";
import { Voices } from "../sections";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("what people wrote", () => {
  it("shows each writer's name beside their own message", () => {
    render(<Voices t={he} names={["ראשון", "שני", "שלישי"]} />);
    const messages = screen.getAllByRole("listitem");
    expect(messages).toHaveLength(he.home.voices.items.length);
    messages.forEach((message, i) => {
      expect(message.textContent).toBe(he.home.voices.items[i]!.text + ["ראשון", "שני", "שלישי"][i]);
    });
  });

  it("shows the messages alone when the names are not set", () => {
    const { container } = render(<Voices t={he} names={[""]} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(he.home.voices.items.length);
    expect(container.querySelector(".voice__from")).toBeNull();
  });
});
