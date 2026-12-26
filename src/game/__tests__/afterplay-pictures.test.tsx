// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterplayFixture } from "@/domain/game/__tests__/afterplay-fixture";
import { afterplay } from "@/domain/game/afterplay";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { PlayRoom } from "../afterplay/PlayRoom";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function quiz() {
  const { config, world, progress } = afterplayFixture();
  const shelf = afterplay(config, world, progress)!.shelf!;
  vi.spyOn(Math, "random").mockReturnValue(0.999);
  // jsdom marks an image without a loaded file as complete; a real one is still loading.
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
  const view = render(
    <PlayRoom shelves={[shelf]} copy={afterCopy.he} onExit={vi.fn()} onPaper={vi.fn()} allowPrint={false} />,
  );
  fireEvent.click(view.container.querySelector('[data-activity="quiz"]')!);
  fireEvent.click(view.container.querySelector("[data-board]")!);
  const plate = () => view.container.querySelector(".ap-plate")!;
  const load = () => plate().querySelectorAll("img").forEach((img) => fireEvent.load(img));
  return { ...view, plate, load };
}

describe("pictures while a game opens", () => {
  it("shows the numbers only after the whole picture has loaded", () => {
    const { plate, load } = quiz();
    expect(plate().querySelectorAll(".ap-pin")).toHaveLength(0);
    expect(plate().textContent).toContain(afterCopy.he.busy);
    load();
    expect(plate().querySelectorAll(".ap-pin")).toHaveLength(3);
  });

  it("offers to load a failed picture again and then continues", () => {
    const { plate, load } = quiz();
    fireEvent.error(plate().querySelector("img")!);
    expect(plate().querySelector('[role="alert"]')?.textContent).toContain(afterCopy.he.fail);
    fireEvent.click(plate().querySelector("button")!);
    expect(plate().querySelector('[role="alert"]')).toBeNull();
    load();
    expect(plate().querySelectorAll(".ap-pin")).toHaveLength(3);
  });

  it("does not carry a failed picture into the next board", () => {
    const { container, plate, getByText } = quiz();
    fireEvent.error(plate().querySelector("img")!);
    fireEvent.click(getByText(afterCopy.he.places));
    fireEvent.click(container.querySelectorAll("[data-board]")[1]!);
    expect(plate().querySelector('[role="alert"]')).toBeNull();
  });
});
