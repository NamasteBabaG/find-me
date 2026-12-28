// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterplayFixture } from "@/domain/game/__tests__/afterplay-fixture";
import { afterplay, hasOriginalHides, type Shelf } from "@/domain/game/afterplay";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { PrintDesk } from "../afterplay/ActivityDialog";
import { composePicture } from "../afterplay/pictures";

const t = afterCopy.he;
function completed(slug = "journey") {
  const { config, world, progress } = afterplayFixture("sample", slug);
  const scene = config.scenes[0]!;
  const target = scene.targets[1]!;
  if (target.sprite.kind !== "image") throw Error();
  target.spriteByVariant = { B: { ...target.sprite, url: "/api/assets/second-variant" } };
  progress.scenes[scene.slug]!.lastVariants[target.id] = "B";
  return afterplay(config, world, progress)!.shelf!;
}

function pick(view: ReturnType<typeof render>, index: number) {
  fireEvent.click(view.getByRole("combobox"));
  fireEvent.click(view.getAllByRole("option")[index]!);
}

function desk(shelves: Shelf[], allowPrint: boolean) {
  return render(
    <PrintDesk order={{ kind: "boards", turn: 0, shelves }} lang="he" back={vi.fn()} allowPrint={allowPrint} />,
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("search sheets from the finished game", () => {
  it("keeps all 27 original patches and their positions in the screen and print composition", async () => {
    const shelf = completed();
    const view = desk([shelf], true);
    const board = shelf.boards[0]!;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = board.width;
        naturalHeight = board.height;
        async decode() {}
      },
    );
    for (const [i, b] of shelf.boards.entries()) {
      expect(hasOriginalHides(b)).toBe(true);
      pick(view, i);
      const nodes = Array.from(view.container.querySelectorAll<HTMLImageElement>(".ap-pan .ap-cut img"));
      expect(nodes).toHaveLength(4);
      const cut = view.container.querySelector<HTMLElement>(".ap-pan .ap-cut")!;
      nodes.slice(0, 3).forEach((img) => fireEvent.load(img));
      expect(cut.style.visibility).toBe("hidden");
      fireEvent.load(nodes[3]!);
      expect(cut.style.visibility).toBe("visible");
      drawImage.mockClear();
      await composePicture(b, b.width, new AbortController().signal);
      expect(drawImage).toHaveBeenCalledTimes(4);
      expect(drawImage.mock.calls.map(([image]) => image.src)).toEqual(nodes.map((image) => image.src));
      for (const { layer } of b.spots) {
        const rect = layer!.rect;
        const src = layer!.url;
        const node = nodes.find((img) => img.getAttribute("src") === src)!;
        expect(parseFloat(node.style.left)).toBeCloseTo(rect.x * 100);
        expect(parseFloat(node.style.top)).toBeCloseTo(rect.y * 100);
        expect(drawImage).toHaveBeenCalledWith(
          expect.objectContaining({ src: node.src }),
          rect.x * b.width,
          rect.y * b.height,
          rect.w * b.width,
          rect.h * b.height,
        );
      }
      if (i === 0) expect(nodes.map((n) => n.getAttribute("src"))).toContain("/api/assets/second-variant");
    }
  });

  it("shows every picture in the list and works from the keyboard without closing the room", () => {
    const shelf = completed();
    const view = desk([shelf], true);
    const button = view.getByRole("combobox");
    const selected = () => button.querySelector(".ap-choice__number")!.textContent;
    expect(view.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(button, { key: "ArrowDown" });
    const options = view.getAllByRole("option");
    expect(options.map((o) => o.querySelector("img")!.getAttribute("src"))).toEqual(shelf.boards.map((b) => b.thumb));
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(button, { key: "End" });
    expect(button.getAttribute("aria-activedescendant")).toBe(options[8]!.id);
    // A cancelled Escape does not reach the games window.
    expect(fireEvent.keyDown(button, { key: "Escape" })).toBe(false);
    expect(view.queryByRole("listbox")).toBeNull();
    expect(selected()).toBe("1");
    fireEvent.keyDown(button, { key: "ArrowDown" });
    fireEvent.keyDown(button, { key: "ArrowDown" });
    fireEvent.keyDown(button, { key: "Enter" });
    expect(selected()).toBe("2");
    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    expect(view.queryByRole("listbox")).toBeNull();
  });

  it("prints from the full-size painting while the screen keeps the light copy", async () => {
    const board = { ...completed().boards[0]!, base: "/light.webp", print: "/full.webp" };
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = board.width;
        naturalHeight = board.height;
        async decode() {}
      },
    );
    const painting = { width: board.width, height: board.height, close: vi.fn() };
    const fetched = vi.fn(async (_url: URL) => ({ ok: true, blob: async () => new Blob() }));
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("createImageBitmap", async () => painting);
    const signal = new AbortController().signal;
    await composePicture(board, board.width, signal);
    expect(fetched).not.toHaveBeenCalled();
    expect(drawImage.mock.calls[0]![0].src).toContain("/light.webp");
    drawImage.mockClear();
    await composePicture(board, board.width, signal, true);
    expect(String(fetched.mock.calls[0]![0])).toContain("/full.webp");
    expect(drawImage.mock.calls[0]![0]).toBe(painting);
    expect(painting.close).toHaveBeenCalledOnce();
  });

  it("offers the family one, nine or all of their own completed boards", () => {
    const view = desk([completed(), completed("kingdom")], true);
    fireEvent.click(view.getByText(t.boardPrint));
    for (const [label, pages] of [
      [t.sheet, 1],
      [t.world, 9],
      [t.bundle, 18],
    ] as const) {
      fireEvent.click(view.getByText(label));
      expect(view.getByText(t.boardCreate + " · " + pages)).toBeTruthy();
    }
  });

  it("allows a friend to see the same hides and solution without a download", () => {
    const view = desk([completed()], false);
    expect(view.queryByText(t.boardPrint)).toBeNull();
    expect(view.getByText(t.sharedBoards)).toBeTruthy();
    view.container.querySelectorAll(".ap-pan img").forEach((img) => fireEvent.load(img));
    fireEvent.click(view.getByText(t.show));
    expect(view.container.querySelectorAll(".ap-pin")).toHaveLength(3);
    expect(view.container.querySelectorAll(".ap-solutions .ap-picture")).toHaveLength(3);
    pick(view, 1);
    expect(view.queryByText(t.hide)).toBeNull();
    expect(view.container.querySelector("a")).toBeNull();
  });

  it("does not pass a missing layer, duplicate or background crop off as a child", () => {
    const shelf = completed();
    const board = shelf.boards[0]!;
    const last = board.spots[2]!;
    const layer = last.layer!;
    last.layer = undefined;
    expect(hasOriginalHides(board)).toBe(false);
    last.layer = board.spots[0]!.layer;
    expect(hasOriginalHides(board)).toBe(false);
    last.layer = { ...layer, url: "/demo/qa-detectives-v1/newyork-hide-3.webp" };
    const view = desk([shelf], true);
    expect(view.getByText(t.missingLayers)).toBeTruthy();
    expect(view.queryByText(t.boardPrint)).toBeNull();
    expect(view.container.querySelector(".ap-picture")).toBeNull();
  });
});
