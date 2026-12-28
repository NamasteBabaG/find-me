// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterplayFixture } from "@/domain/game/__tests__/afterplay-fixture";
import { afterplay } from "@/domain/game/afterplay";
import { cutPuzzle } from "@/domain/game/puzzle";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { PuzzleGame } from "../afterplay/PuzzleGame";

const drawing = vi.hoisted(() => () => ({
  canvas: { width: 1600, height: 900, toDataURL: () => "data:image/png;base64,AA==" },
  setTransform() {}, save() {}, restore() {}, clip() {}, drawImage() {}, stroke() {},
}));
vi.mock("../afterplay/pictures", () => ({
  canvas: drawing,
  composePicture: async () => drawing().canvas,
}));
const puzzleFile = vi.hoisted(() => vi.fn(async (..._: unknown[]) => new Blob(["pdf"])));
vi.mock("../afterplay/puzzleFile", () => ({ puzzleFile }));

const t = afterCopy.he;
function open(allowPrint = true) {
  const { config, world, progress } = afterplayFixture();
  const shelf = afterplay(config, world, progress)!.shelf!;
  const sound = vi.fn();
  const view = render(
    <PuzzleGame shelves={[shelf]} copy={t} lang="he" onExit={vi.fn()} onPaper={vi.fn()} onSound={sound} allowPrint={allowPrint} />,
  );
  return { view, shelf, sound };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("Path2D", class {});
  URL.createObjectURL = vi.fn(() => "blob:puzzle");
  URL.revokeObjectURL = vi.fn();
  puzzleFile.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the puzzle", () => {
  it("does not pick a placed piece up again on hover after the source button disappeared", async () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const { view, shelf } = open();
    fireEvent.click(view.container.querySelector("[data-board]")!);
    await view.findByText(`0 ${t.of} 12`);
    const puzzle = cutPuzzle(shelf.boards[0]!, 12);
    const plate = view.container.querySelector(".ap-puzzle__plate")!;
    vi.spyOn(plate, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, puzzle.width, puzzle.height));
    const piece = () => view.container.querySelector<HTMLElement>("[data-piece]")!;
    const source = piece();
    const { box } = puzzle.pieces[Number(source.dataset.piece)]!;
    const target = { clientX: box.x + box.w / 2, clientY: box.y + box.h / 2 };
    fireEvent.pointerDown(source, { buttons: 1 });
    fireEvent.pointerMove(source, { ...target, buttons: 1 });
    expect(view.container.querySelector(".ap-puzzle__drag")).toBeTruthy();
    fireEvent.pointerUp(source, target);
    expect(source.isConnected).toBe(false);
    fireEvent.pointerMove(piece(), { buttons: 0, clientX: 50, clientY: 80 });
    expect(view.container.querySelector(".ap-puzzle__drag")).toBeNull();
    expect(view.getByText(`1 ${t.of} 12`)).toBeTruthy();
  });

  it("can be finished without dragging, and a wrong place keeps the piece in hand", async () => {
    const { view, sound } = open();
    fireEvent.click(view.container.querySelector("[data-board]")!);
    await view.findByText(`0 ${t.of} 12`);
    const pieces = () => Array.from(view.container.querySelectorAll<HTMLElement>("[data-piece]"));
    const spot = (id: number) => view.getByRole("button", { name: `${t.puzzlePlace} ${id + 1}` });
    const first = Number(pieces()[0]!.dataset.piece);
    fireEvent.click(pieces()[0]!);
    fireEvent.click(spot((first + 1) % 12));
    expect(pieces()).toHaveLength(12);
    expect(pieces()[0]!.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(spot(first));
    expect(pieces()).toHaveLength(11);
    while (pieces().length) {
      const id = Number(pieces()[0]!.dataset.piece);
      fireEvent.click(pieces()[0]!);
      fireEvent.click(spot(id));
    }
    expect(view.getByText(t.finish)).toBeTruthy();
    expect(sound).toHaveBeenLastCalledWith("fanfare");
    fireEvent.click(view.getByRole("button", { name: t.again }));
    await view.findByText(`0 ${t.of} 12`);
  });

  it("prints the whole world or one chosen picture, with either number of pieces", async () => {
    const { view, shelf } = open();
    fireEvent.click(view.getByRole("button", { name: t.boardPrint }));
    const desk = within(view.getByRole("region", { name: t.printScope }));
    const pages = (n: number) => `${t.boardCreate} · ${t.puzzlePages.replace("{count}", String(n))}`;
    fireEvent.click(desk.getByRole("button", { name: pages(18) }));
    expect((await desk.findByText(t.pdf)).getAttribute("href")).toBe("blob:puzzle");
    expect(puzzleFile.mock.lastCall!.slice(0, 2)).toEqual([shelf.boards, 12]);
    fireEvent.click(desk.getByRole("button", { name: t.puzzleOne }));
    expect(desk.queryByText(t.pdf)).toBeNull();
    fireEvent.click(desk.getByRole("button", { name: t.puzzlePieces.replace("{count}", "24") }));
    fireEvent.click(desk.getByRole("combobox"));
    fireEvent.click(desk.getAllByRole("option")[3]!);
    fireEvent.click(desk.getByRole("button", { name: pages(2) }));
    await desk.findByText(t.pdf);
    expect(puzzleFile.mock.lastCall!.slice(0, 2)).toEqual([[shelf.boards[3]], 24]);
  });

  it("lets a friend play without offering a file", async () => {
    const { view } = open(false);
    expect(view.queryByRole("button", { name: t.boardPrint })).toBeNull();
    fireEvent.click(view.container.querySelector("[data-board]")!);
    expect(await view.findByText(`0 ${t.of} 12`)).toBeTruthy();
  });
});
