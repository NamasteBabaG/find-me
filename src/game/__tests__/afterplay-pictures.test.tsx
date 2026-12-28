// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterplayFixture } from "@/domain/game/__tests__/afterplay-fixture";
import { afterplay, type Picture } from "@/domain/game/afterplay";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { Photo } from "../afterplay/PlayRoom";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const t = afterCopy.he;
function open() {
  const { config, world, progress } = afterplayFixture();
  const { boards } = afterplay(config, world, progress)!.shelf!;
  // jsdom marks an image without a loaded file as complete; a real one is still loading.
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(false);
  const photo = (board: Picture) => (
    <Photo key={board.id} board={board} alt={t.fail} loadingText={t.busy} retryText={t.retry}>
      <b data-pin />
    </Photo>
  );
  const view = render(photo(boards[0]!));
  const pins = () => view.container.querySelectorAll("[data-pin]");
  const alert = () => view.container.querySelector('[role="alert"]');
  const load = () => view.container.querySelectorAll("img").forEach((img) => fireEvent.load(img));
  return { ...view, pins, alert, load, next: () => view.rerender(photo(boards[1]!)) };
}

describe("pictures while a game opens", () => {
  it("shows the marks only after the whole picture has loaded", () => {
    const { container, pins, load } = open();
    expect(pins()).toHaveLength(0);
    expect(container.textContent).toContain(t.busy);
    load();
    expect(pins()).toHaveLength(1);
  });

  it("offers to load a failed picture again and then continues", () => {
    const { container, pins, alert, load } = open();
    fireEvent.error(container.querySelector("img")!);
    expect(alert()?.textContent).toContain(t.fail);
    fireEvent.click(container.querySelector("button")!);
    expect(alert()).toBeNull();
    load();
    expect(pins()).toHaveLength(1);
  });

  it("does not carry a failed picture into the next board", () => {
    const { container, alert, next } = open();
    fireEvent.error(container.querySelector("img")!);
    next();
    expect(alert()).toBeNull();
  });
});
