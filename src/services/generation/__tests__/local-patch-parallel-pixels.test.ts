import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/runtime-release";
import { DETECTIVE_SOURCE_PLACEMENT_RELEASE } from "../../../../content/detectives/source-placement-release";
import { KINGDOM_DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/kingdom/runtime-release";
import { KINGDOM_DETECTIVE_SOURCE_PLACEMENT_RELEASE } from "../../../../content/detectives/kingdom/source-placement-release";
import { JOURNEY_WINDOW_MANIFEST, JOURNEY_WINDOW_BODY_MANIFEST } from "../../../../content/detectives/journey-window-release-v1";
import { assertPlaceable, cropOf, hidesCollide, maskForHide, type LocalPatchBoard } from "../../../domain/scene/local-patch-hides";
import { localPatchReturnRegion, rectanglesIntersect, type PatchRectangle } from "../../../domain/scene/local-patch-return-region";
import type { SourcePlacementHideContract } from "../../../domain/scene/source-placement-release";
import { composeBoundedLocalPatch } from "../local-patch-seam";

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const windowReturns = new Map([
  ...JOURNEY_WINDOW_BODY_MANIFEST.entries.map(entry => [entry.hideId, entry.returnRect] as const),
  ...JOURNEY_WINDOW_MANIFEST.entries.map(entry => [entry.hideId as string, entry.returned] as const),
]);

function boardCases(boards: readonly LocalPatchBoard[], inventory: readonly SourcePlacementHideContract[], expanded = false) {
  const contractsByHide = new Map(inventory.map(contract => [contract.hideId, contract]));
  return boards.map(board => ({
    ...board,
    hides: board.hides.map(hide => {
      const contract = contractsByHide.get(hide.id)!;
      const returnRect = (expanded ? windowReturns.get(hide.id) : undefined) ?? contract.effective.returnRect;
      return { ...hide, mask: contract.effective.child, returnRect, contract };
    }),
  }));
}

const journey = boardCases(DETECTIVE_PATCH_BOARDS, DETECTIVE_SOURCE_PLACEMENT_RELEASE.inventory, true);
const kingdom = boardCases(KINGDOM_DETECTIVE_PATCH_BOARDS, KINGDOM_DETECTIVE_SOURCE_PLACEMENT_RELEASE.inventory);
const priorityBoards = [journey.find(board => board.board === "tokyo")!, journey.find(board => board.board === "sydney")!,
  kingdom.find(board => board.board === "sweetworkshop")!];
type BoardCase = (typeof priorityBoards)[number];

function intersection(a: PatchRectangle, b: PatchRectangle): PatchRectangle {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  return { left, top, width: Math.min(a.left + a.width, b.left + b.width) - left,
    height: Math.min(a.top + a.height, b.top + b.height) - top };
}

async function original(board: BoardCase) {
  const source = await readFile(board.art);
  expect(digest(source)).toBe(board.hides[0]!.contract.source.sha256);
  return sharp(source).png().toBuffer();
}

type Paint = Awaited<ReturnType<typeof prepare>>;

async function prepare(board: BoardCase, source: Buffer, index: number) {
  const hide = board.hides[index]!, crop = cropOf(hide), child = maskForHide(hide);
  const returned = localPatchReturnRegion(crop, child, hide.returnRect).region;
  const cleanCrop = await sharp(source).extract(crop).png().toBuffer();
  const color = ["#dd2862", "#1468ea", "#e59413"][index]!;
  const width = Math.max(6, Math.floor(child.width / 3)), height = Math.max(6, Math.floor(child.height / 3));
  const figure = await sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
  const patches = [{ input: figure, left: child.left + Math.floor((child.width - width) / 2),
    top: child.top + Math.floor((child.height - height) / 2) }];

  // Simulate a small scenery change permitted by this hide's return window. It
  // can enter the other hide's crop even though the two child masks are disjoint.
  if (index < 2) {
    const other = cropOf(board.hides[1 - index]!);
    const overlap = intersection(returned, other);
    if (overlap.width >= 4 && overlap.height >= 4) {
      const marker = await sharp({ create: { width: 4, height: 4, channels: 4, background: color } }).png().toBuffer();
      patches.push({ input: marker, left: overlap.left - crop.left + Math.floor((overlap.width - 4) / 2),
        top: overlap.top - crop.top + Math.floor((overlap.height - 4) / 2) });
    }
  }
  const reply = await sharp(cleanCrop).composite(patches).png().toBuffer();
  return { hide, source, reply, crop, child, returned, cleanCropSha256: digest(cleanCrop) };
}

async function complete(paint: Paint) {
  const result = await composeBoundedLocalPatch(paint.source, paint.crop, paint.reply, paint.child, { returnRect: paint.hide.returnRect });
  expect(result.usable, paint.hide.id).toBe(true);
  expect(result.region).toEqual(paint.returned);
  const shippingCrop = await sharp(result.candidate).extract(paint.crop).png().toBuffer();
  expect(digest(shippingCrop)).not.toBe(paint.cleanCropSha256);
  return { hideId: paint.hide.id, cleanCropSha256: paint.cleanCropSha256, shippingCropSha256: digest(shippingCrop), candidate: result.candidate };
}

function memorySample() {
  let peak = process.memoryUsage.rss();
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 5);
  return () => {
    clearInterval(timer);
    return Math.round(Math.max(peak, process.memoryUsage.rss()) / 1024 ** 2);
  };
}

async function outOfOrder(entries: readonly { board: BoardCase; source: Buffer; index: number }[]) {
  const start = performance.now(), stopMemory = memorySample();
  try {
    const prepared = await Promise.all(entries.map(({ board, source, index }) => prepare(board, source, index)));
    const publish = prepared.map(() => {
      let answer!: () => void;
      const available = new Promise<void>(resolve => { answer = resolve; });
      return { available, answer };
    });
    const receipts: string[] = [];
    const results = prepared.map(async (paint, index) => {
      await publish[index]!.available;
      receipts.push(paint.hide.id);
      return complete(paint);
    });
    for (const gate of publish.reverse()) gate.answer();
    const completed = await Promise.all(results);
    expect(receipts).toEqual(prepared.map(paint => paint.hide.id).reverse());
    return { results: completed, peakRssMiB: stopMemory(), elapsedMs: Math.round(performance.now() - start) };
  } finally { stopMemory(); }
}

describe("parallel Detective pixels", () => {
  it("keeps the known crop, return and marked-neighbor overlaps while all child masks remain separate", () => {
    for (const board of [...journey, ...kingdom]) {
      expect(board.hides).toHaveLength(3);
      assertPlaceable(board, board.hides[0]!.contract.source);
      for (const [index, hide] of board.hides.entries()) {
        for (const other of board.hides.slice(index + 1)) expect(hidesCollide(hide, other)).toBe(false);
      }
    }
    for (const board of priorityBoards) {
      const [a, b] = board.hides as [BoardCase["hides"][number], BoardCase["hides"][number]];
      const returnOf = (hide: BoardCase["hides"][number]) => localPatchReturnRegion(cropOf(hide), maskForHide(hide), hide.returnRect).region;
      expect(rectanglesIntersect(cropOf(a), cropOf(b)), board.board).toBe(true);
      expect(rectanglesIntersect(cropOf(a), returnOf(b)) || rectanglesIntersect(cropOf(b), returnOf(a)), board.board).toBe(true);
      if (board.board === "tokyo") {
        expect(rectanglesIntersect(returnOf(a), returnOf(b))).toBe(true);
        expect(a.contract.sourceNeighbors?.contract.neighbors.some(neighbor => rectanglesIntersect(neighbor.head, returnOf(b)))
          || b.contract.sourceNeighbors?.contract.neighbors.some(neighbor => rectanglesIntersect(neighbor.head, returnOf(a)))).toBe(true);
      }
    }
  });

  it("matches serial hashes on clean public art with 3 or 6 reversed replies", async () => {
    const supplemental = [...journey, ...kingdom].filter(board => !priorityBoards.includes(board)).slice(0, 3);
    const boards = [...priorityBoards, ...supplemental];
    const pinned = await Promise.all(boards.map(async board => {
      const source = await original(board);
      return { board, source, sourceSha256: digest(source) };
    }));
    const serial = new Map<string, Awaited<ReturnType<typeof complete>>>();
    for (const [boardIndex, { board, source }] of pinned.entries()) {
      for (const index of boardIndex < priorityBoards.length ? [0, 1, 2] : [0]) {
        const paint = await prepare(board, source, index);
        serial.set(paint.hide.id, await complete(paint));
      }
    }

    // The crop comparisons can catch a sibling source leak: the intentionally
    // changed scenery in one return is visible to its neighbor's crop.
    for (const { board, source } of pinned.slice(0, priorityBoards.length)) {
      let detectsSibling = false;
      for (const [first, second] of [[0, 1], [1, 0]] as const) {
        const painted = serial.get(board.hides[first]!.id)!.candidate;
        const region = cropOf(board.hides[second]!);
        const before = digest(await sharp(source).extract(region).png().toBuffer());
        const contaminated = digest(await sharp(painted).extract(region).png().toBuffer());
        detectsSibling ||= before !== contaminated;
      }
      expect(detectsSibling, board.board).toBe(true);
    }

    const whole = (selected: typeof pinned) => selected.flatMap(item => [0, 1, 2].map(index => ({ ...item, index })));
    const modes = [
      ...pinned.slice(0, priorityBoards.length).map(item => ({ label: `${item.board.board}:3`, entries: whole([item]) })),
      { label: "two-boards:6", entries: whole(pinned.slice(0, 2)) },
      { label: "six-boards:6", entries: pinned.map(item => ({ ...item, index: 0 })) },
    ];
    for (const mode of modes) {
      const measured = await outOfOrder(mode.entries);
      for (const { hideId, cleanCropSha256, shippingCropSha256 } of measured.results) {
        expect({ cleanCropSha256, shippingCropSha256 }, `${mode.label}/${hideId}`).toEqual({
          cleanCropSha256: serial.get(hideId)!.cleanCropSha256, shippingCropSha256: serial.get(hideId)!.shippingCropSha256,
        });
      }
      if (process.env.FINDME_PARALLEL_PIXEL_MEASURE === "1") console.info("parallel-pixels", mode.label,
        { elapsedMs: measured.elapsedMs, peakRssMiB: measured.peakRssMiB });
    }
    for (const source of pinned) expect(digest(source.source)).toBe(source.sourceSha256);
  }, 120_000);
});
