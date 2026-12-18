// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { afterplayFixture } from "@/domain/game/__tests__/afterplay-fixture";
import { afterplay } from "@/domain/game/afterplay";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { PlayRoom } from "../afterplay/PlayRoom";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(mode: "quiz" | "pair", locale: "he" | "en" = "he") {
  vi.stubGlobal("React", React);
  const { config, world, progress } = afterplayFixture();
  const shelf = afterplay(config, world, progress)!.shelf!;
  const copy = afterCopy[locale];
  const sound = vi.fn();
  // Keep the shuffled order stable so the intended answers are explicit.
  vi.spyOn(Math, "random").mockReturnValue(0.999);
  const view = render(
    <PlayRoom
      shelves={[shelf]}
      copy={copy}
      onExit={vi.fn()}
      onPaper={vi.fn()}
      onSound={sound}
      allowPrint={false}
    />,
  );
  const tap = (selector: string) => fireEvent.click(view.container.querySelector(selector)!);
  const answer = (n: number) => tap(".ap-answers button:nth-child(" + n + ")");
  const question = (n: number) => {
    expect(view.container.querySelector(".ap-trial p")?.textContent).toContain(
      copy.q + " " + n + " " + copy.of + " 3",
    );
    expect(view.container.querySelector(".ap-trial .ap-main")).toBeNull();
  };
  tap('[data-activity="' + mode + '"]');
  return { ...view, tap, answer, question, sound, copy };
}

describe("numbered afterplay answers", () => {
  it.each(["he", "en"] as const)(
    "advances on the correct number and finishes without a continue button in %s",
    (locale) => {
      const { tap, answer, question, sound, getByText, copy } = open("quiz", locale);
      tap("[data-board]");
      answer(2);
      question(1);
      expect(getByText(copy.wide)).toBeTruthy();
      answer(1);
      question(2);
      expect(getByText(copy.help)).toBeTruthy();
      answer(2);
      question(3);
      answer(3);
      expect(getByText(copy.finish)).toBeTruthy();
      expect(sound).toHaveBeenLastCalledWith("fanfare");
      fireEvent.click(getByText(copy.again));
      question(1);
    },
  );

  it("ignores double taps when two mixed questions have the same answer", () => {
    const { tap, answer, question, getByText, copy } = open("quiz");
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    tap(".ap-mix");
    fireEvent.click(getByText(copy.easy));
    answer(1);
    question(2);
    clock.mockReturnValue(1100);
    answer(1);
    question(2);
    clock.mockReturnValue(1500);
    answer(1);
    question(3);
  });

  it("keeps the handoff and manual switch for two players", () => {
    const { tap, answer, copy, getByText } = open("pair");
    tap("[data-board]");
    tap(".ap-select button");
    fireEvent.click(getByText(copy.seek));
    answer(1);
    fireEvent.click(getByText(copy.switch));
    expect(getByText(copy.pickSecret)).toBeTruthy();
  });
});
