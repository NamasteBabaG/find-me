import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AdventureCatalogSchema } from "@/domain/adventure/content";
import { localPatchBoardsForVersion } from "@/domain/scene/local-patch-catalog";
import { assertPlaceable, cropOf, LocalPatchBoardSchema, LocalPatchHideSchema, maskForHide, type LocalPatchHide } from "@/domain/scene/local-patch-hides";
import { assertLocalPatchFixedScenery, localPatchForegroundAlpha, type ForegroundPoint, type LocalPatchFixedScenery } from "@/domain/scene/local-patch-foreground";
import { LOCAL_PATCH_RETURN_FEATHER, localPatchReturnRegion, rectanglesIntersect, sourceHeadIntersectsReturnBoundary, type PatchRectangle } from "@/domain/scene/local-patch-return-region";
import { prepareSourceNeighborContract, SOURCE_NEIGHBOR_CONTRACT_VERSION } from "@/domain/scene/local-patch-source-neighbors";
import { validateSceneDefinition } from "@/domain/scene/schema";
import { sourcePlacementSha256, type SourcePlacementHideContract } from "@/domain/scene/source-placement-release";
import { spareAdventure, spareProfileSchema, sparePlacement } from "@/domain/scene/spare-placement";
import { validateAdventureAssets } from "@/services/adventure-content.service";
import manifest from "./v1/index.json";
import explorers from "./v1/explorers.json";
import detectives from "./v1/detectives.json";

const root = join(process.cwd(), "content", "time-travel", "v1");
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const expected = ["dinovalley", "mammoth", "cave-paintings", "flying-sandals", "snail-knights",
  "wing-workshop", "turtle-island", "steam-sheep", "moon-orchard"].map(key => "time-" + key);

/** What the window of one hide does to the child already painted there and to everyone around. Board pixels. */
type WindowContract = {
  hideId: string;
  /** Closed outline of the whole original child who has to disappear. */
  childOutline: ForegroundPoint[];
  /** Neighbours drawn back from the board over every painting; null when nobody else enters. Crop pixels. */
  fixedScenery: LocalPatchFixedScenery | null;
  /** Props that enter the window and have to be redrawn as they are. */
  stays: string[];
  /** Board edges where the 12 px blend has nothing beyond it. */
  boardEdges: ("left" | "top" | "right" | "bottom")[];
};
type Neighbor = { sourceId: string; head: PatchRectangle };
const OPAQUE_MARGIN = 20;
const right = (r: PatchRectangle) => r.left + r.width, bottom = (r: PatchRectangle) => r.top + r.height;

/** Every pixel within `radius` of a covered one, for one 512x768 crop. */
function grow(covered: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const out = new Uint8Array(covered.length), reach = new Int32Array(width + 1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) reach[x + 1] = reach[x]! + covered[y * width + x]!;
    if (!reach[width]) continue;
    for (let dy = -radius; dy <= radius; dy++) {
      const to = y + dy, half = Math.floor(Math.sqrt(radius * radius - dy * dy));
      if (to < 0 || to >= height) continue;
      for (let x = 0; x < width; x++)
        if (reach[Math.min(width, x + half + 1)]! > reach[Math.max(0, x - half)]!) out[to * width + x] = 1;
    }
  }
  return out;
}

// Reviewed silhouettes leave background at the corners of these head boxes.
// Each primary hide id includes the board, level and slot. Pin the board
// coordinates and every antialiased alpha byte, even below the 128 cutoff.
const tracedHeads = new Map<string, { missing: number; digest: string }>([
  ["time-mammoth-explorers-hide-1/bystander-2", { missing: 524, digest: "ffa2079832e01cae191abb9600e4b2a2eea0cd244cc5ad47dda570ff8395a789" }],
  ["time-mammoth-explorers-hide-1/bystander-3", { missing: 538, digest: "96e3b650de568ef0bd18ac3f5a332ca916e37bc50dd19a1ffb26c7cc761e6136" }],
  ["time-flying-sandals-explorers-hide-1/bystander-2", { missing: 1729, digest: "ada380a798a61130e9c3e4334f8de0eba6dcb3552b5bfd4a008dcd6d70fd4190" }],
  ["time-wing-workshop-explorers-hide-3/bystander-1", { missing: 6571, digest: "1613bdd283b54096aef4df9d21a09a959fdd6b36b57b84629ca065002eb5dffd" }],
  ["time-steam-sheep-explorers-hide-1/bystander-1", { missing: 1821, digest: "f69016e38c68567957e8edc11a5ded4d7303e215ea2c86eab9b4991b75a33643" }],
  ["time-dinovalley-detectives-hide-1/bystander-1", { missing: 386, digest: "6b0af6293ba6cd9a3d0047d222744f3dd41f146bde0c5680a83359e7ef4d7783" }],
  ["time-dinovalley-detectives-hide-1/bystander-2", { missing: 856, digest: "94c22ca8584b332ac0a36ca8e965ef9d2649fb8feba54ef1d90f7b3001aa9755" }],
  ["time-mammoth-detectives-hide-3/bystander-2", { missing: 1891, digest: "abe679ffcf9da4dcd926799f4a727a5696a728a5599cf662e7f900a0440c1930" }],
  ["time-cave-paintings-detectives-hide-3/bystander-1", { missing: 683, digest: "8bc80d6cf4e977ee7529a0781be4428383193f7ac44d4e208edafc02c685030d" }],
  ["time-flying-sandals-detectives-hide-1/bystander-2", { missing: 1319, digest: "2c004600cd2dd1da7aa6d564a66fb4384ff7eaa4d78208a2772d7a1745e07177" }],
  ["time-wing-workshop-detectives-hide-2/bystander-2", { missing: 1967, digest: "89ed6e04cc9824123798d50ff213912edf145cb78ac95faa552814b5eca2147b" }],
  ["time-turtle-island-detectives-hide-2/bystander-1", { missing: 767, digest: "55ab718e3877cae950a9e0d7c34144de527822c6fddc151338dc6eb499ebfc7d" }],
  ["time-turtle-island-detectives-hide-3/bystander-1", { missing: 3660, digest: "14840349652984ad638252b281ce512e7ca9c421e648536f6b53135d921b3c37" }],
  ["time-steam-sheep-detectives-hide-1/bystander-5", { missing: 710, digest: "32e086cadd134c22bfd0c14864d18e9b42b4df42f20faec122d7d17c1955ef24" }],
]);

/** Everything wrong with one window, in words. An empty list is a usable hide. */
function windowFaults(hide: LocalPatchHide, contract: WindowContract | undefined, neighbors: Neighbor[],
  source: { width: number; height: number }, primary = false): string[] {
  if (!contract) return ["no window contract"];
  const faults: string[] = [], crop = cropOf(hide), mask = maskForHide(hide);
  const region = localPatchReturnRegion(crop, mask, hide.returnRect).region;
  const envelope = { ...mask, left: crop.left + mask.left, top: crop.top + mask.top };
  const opaque = { left: region.left + LOCAL_PATCH_RETURN_FEATHER, top: region.top + LOCAL_PATCH_RETURN_FEATHER,
    right: right(region) - LOCAL_PATCH_RETURN_FEATHER, bottom: bottom(region) - LOCAL_PATCH_RETURN_FEATHER };
  if (contract.hideId !== hide.id) faults.push("the contract belongs to " + contract.hideId);
  const cut = contract.childOutline.filter(([x, y]) => x < opaque.left || x > opaque.right || y < opaque.top || y > opaque.bottom);
  if (contract.childOutline.length < 8) faults.push("no outline of the original child");
  if (cut.length) faults.push("the window cuts the original child at " + JSON.stringify(cut));
  const slack = Math.min(envelope.left - opaque.left, envelope.top - opaque.top, opaque.right - right(envelope), opaque.bottom - bottom(envelope));
  if (slack < OPAQUE_MARGIN) faults.push("only " + slack + " opaque px around the new child");

  const size = crop.width * crop.height;
  const outline = contract.childOutline.map(([x, y]): ForegroundPoint => [x - crop.left, y - crop.top]);
  const child = localPatchForegroundAlpha({ hideId: hide.id, what: "original child", polygons: [outline] }).map(v => v >= 128 ? 1 : 0);
  const alpha = contract.fixedScenery ? assertLocalPatchFixedScenery(hide, contract.fixedScenery) : new Uint8Array(size);
  const fixed = alpha.map(v => v >= 128 ? 1 : 0);
  const near = grow(child, crop.width, crop.height, OPAQUE_MARGIN), beside = grow(child, crop.width, crop.height, 6);
  const edge = (x: number, y: number) => contract.boardEdges.some(e => e === "left" ? x < LOCAL_PATCH_RETURN_FEATHER : e === "top" ? y < LOCAL_PATCH_RETURN_FEATHER
    : e === "right" ? x >= source.width - LOCAL_PATCH_RETURN_FEATHER : y >= source.height - LOCAL_PATCH_RETURN_FEATHER);
  let bare = 0, restoredChild = 0, childArea = 0, inEnvelope = 0;
  for (let i = 0; i < size; i++) {
    const x = crop.left + i % crop.width, y = crop.top + Math.floor(i / crop.width);
    const solid = x >= opaque.left && x < opaque.right && y >= opaque.top && y < opaque.bottom;
    if (near[i] && !solid && !fixed[i] && !edge(x, y)) bare++;
    if (child[i]) {
      childArea++;
      if (fixed[i]) restoredChild++;
      if (x >= envelope.left && x < right(envelope) && y >= envelope.top && y < bottom(envelope)) inEnvelope++;
    }
  }
  if (bare) faults.push(bare + " px within 20 px of the original child are neither opaque nor restored");
  if (restoredChild) faults.push(restoredChild + " px of the original child would be drawn back");
  if (inEnvelope < childArea / 2) faults.push("the new child stands beside the original one");

  const remaining = new Map([...tracedHeads].filter(([key]) => primary && key.startsWith(hide.id + "/")));
  for (const { sourceId, head } of neighbors) {
    if (sourceHeadIntersectsReturnBoundary(region, head)) { faults.push("the window cuts the face of " + sourceId); continue; }
    if (sourceId.startsWith("original-child") || !rectanglesIntersect(region, head)) continue;
    if (rectanglesIntersect(envelope, head)) faults.push("the new child is drawn over " + sourceId);
    const key = hide.id + "/" + sourceId;
    const pin = remaining.get(key);
    const { left, top, width, height } = head;
    const pixels = pin && Buffer.alloc(width * height);
    let lost = 0, central = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (top + y - crop.top) * crop.width + left + x - crop.left;
      if (pixels) pixels[y * width + x] = alpha[i]!;
      if (fixed[i] || beside[i]) continue;
      lost++;
      // Pixel centres, normalized to a 67% ellipse. At 68% the wing workshop
      // includes background. The same 6 px child margin applies throughout.
      if (pin && Math.hypot((2 * x + 1 - width) / width, (2 * y + 1 - height) / height) <= 0.67) central++;
    }
    if (pin && pixels) {
      remaining.delete(key);
      const digest = createHash("sha256").update(JSON.stringify([left, top, width, height])).update(pixels).digest("hex");
      if (digest !== pin.digest) faults.push("restored pixels changed for " + key);
      if (lost !== pin.missing) faults.push("missing pixel count changed for " + key + ": " + lost);
      if (central) faults.push(central + " missing central pixels for " + key);
    } else if (lost) faults.push(lost + " px of the face of " + sourceId + " are not drawn back");
  }
  for (const key of remaining.keys()) faults.push("missing reviewed face " + key);
  const words = hide.placement?.occlusion ?? "";
  if (/existing limbs|editing window/i.test(words)) faults.push("the painter is still told to keep parts of the original child");
  for (const thing of [...contract.stays, ...(contract.fixedScenery?.regions.map(r => r.what) ?? [])])
    if (!words.includes(thing)) faults.push("the painter is not told to keep " + thing);
  return faults;
}

/** Pixels at most `limit` steps (up, down, left, right) away from a covered one; `limit + 1` for the rest. */
function stepsFrom(covered: ArrayLike<number>, width: number, limit: number): Uint8Array {
  const size = covered.length, out = new Uint8Array(size).fill(limit + 1);
  let front: number[] = [];
  for (let i = 0; i < size; i++) if (covered[i]) { out[i] = 0; front.push(i); }
  for (let step = 1; step <= limit && front.length; step++) {
    const next: number[] = [];
    for (const i of front) for (const to of [i % width ? i - 1 : -1, (i + 1) % width ? i + 1 : -1, i - width, i + width])
      if (to >= 0 && to < size && out[to]! > step) { out[to] = step; next.push(to); }
    front = next;
  }
  return out;
}

/**
 * Strips of the original child that the restored neighbours bring back because the outline runs inside the real edge.
 * The child's colour is followed from well inside the outline over it. What it reaches in a restored area is a leftover when
 * the patch ends close to the child and does not look like the rest of the restored neighbour. An ink line stops the walk.
 * It cannot see a strip behind an ink line or in the neighbour's own colour: the contact sheets are still looked at.
 */
function leftoversOfChild(rgb: Uint8Array, width: number, child: ArrayLike<number>, restored: ArrayLike<number>): { pixels: number; box: [number, number, number, number] }[] {
  const STEP = 20, NEAR = 50, INSIDE = 7, REACH = 16, STRIP = 24, FOLLOW = 30, LEAST = 16, LIKE_NEIGHBOUR = 0.3;
  const size = child.length, height = size / width, colour = new Float32Array(size * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
      sum += rgb[(Math.min(height - 1, Math.max(0, y + dy)) * width + Math.min(width - 1, Math.max(0, x + dx))) * 3 + c]!;
    colour[(y * width + x) * 3 + c] = sum / 9;
  }
  const apart = (a: number, b: number) => Math.abs(colour[a * 3]! - colour[b * 3]!) + Math.abs(colour[a * 3 + 1]! - colour[b * 3 + 1]!) + Math.abs(colour[a * 3 + 2]! - colour[b * 3 + 2]!);
  const outside = stepsFrom(child, width, FOLLOW), depth = stepsFrom(Uint8Array.from(child, v => v ? 0 : 1), width, INSIDE), toRestored = stepsFrom(restored, width, REACH);
  const inner = (i: number) => child[i] && depth[i]! > INSIDE;
  const from = new Int32Array(size).fill(-1), queue: number[] = [], hit = new Uint8Array(size);
  for (let i = 0; i < size; i++) if (inner(i) && toRestored[i]! <= REACH) { from[i] = i; queue.push(i); }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!, x = i % width, start = from[i]!;
    for (const to of [x + 1 < width ? i + 1 : -1, i + width, x ? i - 1 : -1, i - width]) {
      if (to < 0 || to >= size || from[to]! >= 0 || inner(to) || outside[to]! > FOLLOW || (!restored[to] && outside[to]! > REACH)) continue;
      if (apart(to, i) > STEP || apart(to, start) > NEAR) continue;
      from[to] = start; queue.push(to);
      if (restored[to] && !child[to]) hit[to] = 1;
    }
  }
  const found: { pixels: number; box: [number, number, number, number] }[] = [];
  for (let first = 0; first < size; first++) {
    if (!hit[first]) continue;
    const patch = [first]; hit[first] = 0;
    for (let q = 0; q < patch.length; q++) {
      const x = patch[q]! % width, y = Math.floor(patch[q]! / width);
      for (let b = Math.max(0, y - 1); b <= Math.min(height - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(width - 1, x + 1); a++)
        if (hit[b * width + a]) { hit[b * width + a] = 0; patch.push(b * width + a); }
    }
    if (patch.length < LEAST || patch.some(i => outside[i]! > STRIP)) continue;
    const middle = [0, 1, 2].map(c => patch.map(i => colour[i * 3 + c]!).sort((a, b) => a - b)[patch.length >> 1]!);
    const inPatch = new Uint8Array(size); for (const i of patch) inPatch[i] = 1;
    const away = stepsFrom(inPatch, width, STRIP);
    let around = 0, alike = 0;
    for (let i = 0; i < size; i++) if (restored[i] && !child[i] && away[i]! >= 4 && away[i]! <= STRIP) {
      around++;
      if (middle.reduce((sum, v, c) => sum + Math.abs(colour[i * 3 + c]! - v), 0) <= NEAR) alike++;
    }
    if (around && alike / around > LIKE_NEIGHBOUR) continue;
    const xs = patch.map(i => i % width), ys = patch.map(i => Math.floor(i / width));
    found.push({ pixels: patch.length, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
  }
  return found;
}

type SpareFile = { place: { replaces: string | null; bodyShown: number; why: string }; windowContract: WindowContract; records: unknown[]; omitted: unknown[] };
const spareFile = async (level: string, board: string) =>
  JSON.parse(await readFile(join(root, "spares", level, board + ".json"), "utf8")) as SpareFile;
const contractsOf = (board: object) => (board as { windowContracts?: WindowContract[] }).windowContracts ?? [];

describe("Time Travel v1 offline placement package", () => {
  it("binds all 14 traced faces to a unique primary hide and neighbour", () => {
    const ids = [explorers, detectives].flatMap(pack => pack.boards.flatMap(b =>
      b.definition.hides.flatMap((h, i) => b.sourceNeighbors[i]!.neighbors.map(n => h.id + "/" + n.sourceId))));
    expect(tracedHeads.size).toBe(14);
    for (const key of tracedHeads.keys()) expect(ids.filter(id => id === key)).toHaveLength(1);
  });

  describe("reviewed head contours", () => {
    const b = explorers.boards.find(board => board.board === "time-mammoth")!;
    const hide = LocalPatchBoardSchema.parse(b.definition).hides[0]!;
    const contract = contractsOf(b)[0]!, scenery = contract.fixedScenery!;
    const neighbors = b.sourceNeighbors[0]!.neighbors;
    const check = (fixedScenery: LocalPatchFixedScenery | null, faces = neighbors) =>
      windowFaults(hide, { ...contract, fixedScenery }, faces, b.source, true);
    const key = "time-mammoth-explorers-hide-1/bystander-2";

    it("rejects shifting a reviewed polygon one pixel", () => {
      const region = scenery.regions[0]!;
      // The polygon spans the crop width. Move up to stay within its bounds.
      const shifted = region.polygons[0]!.map(([x, y]): ForegroundPoint => [x, y - 1]);
      expect(check({ ...scenery, regions: [{ ...region, polygons: [shifted] }] }))
        .toContain("restored pixels changed for " + key);
    });

    it("rejects dropping the only polygon even within a reviewed head box", () => {
      expect(scenery.regions).toHaveLength(1);
      expect(scenery.regions[0]!.polygons).toHaveLength(1);
      const faults = check(null);
      expect(faults.some(f => f.startsWith("missing pixel count changed for " + key))).toBe(true);
      expect(faults.some(f => f.endsWith("missing central pixels for " + key))).toBe(true);
    });

    it("requires the full head box for an additional face in the same spot", () => {
      const face = neighbors.find(n => n.sourceId === "bystander-2")!;
      expect(check(scenery, [...neighbors, { ...face, sourceId: "bystander-4" }]))
        .toEqual(["524 px of the face of bystander-4 are not drawn back"]);
    });
  });

  it("keeps both levels separate and outside the playable catalogs", () => {
    expect(manifest).toMatchObject({ active: false, worldSlug: "time-travel", status: "authoring-only" });
    expect(manifest.levels.map(l => l.level)).toEqual(["explorers", "detectives"]);
    const all = [...explorers.boards, ...detectives.boards];
    expect(new Set(all.map(b => b.source.sha256)).size).toBe(18);
    expect(new Set(all.flatMap(b => b.definition.hides.map(h => h.id))).size).toBe(54);
  });

  for (const [i, pack] of [explorers, detectives].entries()) {
    const entry = manifest.levels[i];
    if (!entry) throw new Error("Missing level " + i);
    const { level, sceneVersion } = entry;
    it(level + " has nine complete boards, 27 hides and 54 discoveries", async () => {
      expect(pack.active).toBe(false);
      expect(manifest.levels[i]).toMatchObject({ sceneVersion: 12 + i, bundle: level + ".json", boards: 9, hides: 27, discoveries: 54 });
      expect(pack.sceneVersion).toBe(sceneVersion);
      expect(pack.boards.map(b => b.board)).toEqual(expected);
      expect(localPatchBoardsForVersion(sceneVersion).filter(b => expected.includes(b.board))).toEqual([]);
      const catalog = AdventureCatalogSchema.parse({ version: 1, releaseId: "time-travel-" + level + "-draft-v1",
        boards: pack.boards.map(b => b.adventure) });
      expect(await validateAdventureAssets(catalog, join(process.cwd(), "public"))).toEqual({ planned: 0, ready: 9 });
    });
    it.each(pack.boards)(level + " / $board binds the source, mask, guides and collection", async b => {
      const d = LocalPatchBoardSchema.parse(b.definition);
      const s = b.source;
      expect(s).toMatchObject({ width: 3840, height: 2160, path: "public/scenes/" + b.board + "-" + level + "-v1/base.webp" });
      expect(d.board).toBe(b.board);
      expect(d.art).toBe(s.path);
      expect(b.sceneFile).toBe(level + "/" + b.board + "/scene.json");
      const result = validateSceneDefinition(JSON.parse(await readFile(join(root, b.sceneFile), "utf8")));
      expect(result.ok).toBe(true);
      expect(result.scene).toMatchObject({ active: false, slug: b.board, version: sceneVersion,
        appearancesPerBoard: 3, findsRequiredToAdvance: 3, art: { sha256: s.sha256, base: s.path.slice(6) } });
      assertPlaceable(d, s);
      expect(d.hides).toHaveLength(3);
      expect(b.targets).toHaveLength(3);
      expect(b.sourceNeighbors).toHaveLength(3);
      expect(b.adventure.discoveries).toHaveLength(6);
      expect(b.adventure.art.sha256).toBe(s.sha256);
      const image = await readFile(join(process.cwd(), s.path));
      expect(hash(image)).toBe(s.sha256);
      for (const [j, hide] of d.hides.entries()) {
        const target = b.targets[j], crop = cropOf(hide), mask = maskForHide(hide);
        const placement = result.scene?.targets[j], neighbors = b.sourceNeighbors[j];
        if (!target || !placement || !neighbors?.neighbors[0] || !hide.placement) throw new Error(hide.id);
        const region = localPatchReturnRegion(crop, mask, hide.returnRect).region;
        expect(hide.id).toBe(b.board + "-" + level + "-hide-" + (j + 1));
        expect(target).toMatchObject({ hideId: hide.id, id: hide.targetId, crop, returnRegion: region,
          mask: { ...mask, left: crop.left + mask.left, top: crop.top + mask.top } });
        expect(placement.action).toBe(hide.placement.support);
        for (const slot of placement.slots) expect(slot.hintText).toEqual(hide.hint);
        expect(b.adventure.personalZones[j]).toEqual({ x: crop.left / s.width, y: crop.top / s.height, w: crop.width / s.width, h: crop.height / s.height });
        const { hitRect: hit, anchor, head } = target;
        expect(anchor).toEqual({ x: (head.left + head.width / 2) / s.width, y: (head.top + head.height / 2) / s.height });
        expect(anchor.x >= hit.x && anchor.x <= hit.x + hit.w && anchor.y >= hit.y && anchor.y <= hit.y + hit.h).toBe(true);
        const ctx = { boardId: b.board, hideId: hide.id, crop, returnRect: hide.returnRect,
          source: { art: s.path, sha256: s.sha256, width: s.width, height: s.height } };
        expect(prepareSourceNeighborContract({ version: SOURCE_NEIGHBOR_CONTRACT_VERSION, ...ctx, ...neighbors }, ctx).ok).toBe(true);
        expect(neighbors.neighbors[0].head).toEqual(head);
        for (const [k, person] of neighbors.neighbors.entries()) {
          expect(sourceHeadIntersectsReturnBoundary(region, person.head)).toBe(false);
          if (k) expect(rectanglesIntersect(target.mask, person.head)).toBe(false);
        }
        for (const other of b.targets) if (other.id !== target.id) expect(rectanglesIntersect(region, other.crop)).toBe(false);
        for (const { cardCrop: c } of b.adventure.discoveries) {
          expect(rectanglesIntersect(crop, { left: Math.round(s.width*c.x), top: Math.round(s.height*c.y),
            width: Math.round(s.width*c.w), height: Math.round(s.height*c.h) })).toBe(false);
        }
        const stem = "patches/" + level + "/" + b.board + "/" + target.id;
        expect(target.maskFile).toBe(stem + ".mask.png");
        expect(target.cropFile).toBe(stem + ".source.png");
        const png = await readFile(join(root, target.maskFile));
        expect(hash(png)).toBe(target.maskSha256);
        expect(hash(await sharp(image).extract(crop).png().toBuffer())).toBe(target.sourceCropSha256);
        const alpha = await sharp(png).extractChannel(3).raw().toBuffer();
        const expectedMask = Buffer.alloc(crop.width * crop.height, 255);
        for (let y = mask.top; y < mask.top + mask.height; y++) {
          const offset = y * crop.width + mask.left;
          expectedMask.fill(0, offset, offset + mask.width);
        }
        expect(alpha.equals(expectedMask)).toBe(true);
      }
    });
    it.each(pack.boards)(level + " / $board removes each original child whole and keeps every neighbour", b => {
      const hides = LocalPatchBoardSchema.parse(b.definition).hides, contracts = contractsOf(b);
      expect(hides.map((hide, j) => ({ hide: hide.id,
        faults: windowFaults(hide, contracts[j], b.sourceNeighbors[j]?.neighbors ?? [], b.source, true) })))
        .toEqual(hides.map(hide => ({ hide: hide.id, faults: [] })));
    });
    it.each(pack.boards)(level + " / $board brings back no strip of an original child", async b => {
      const image = await readFile(join(process.cwd(), b.source.path)), file = await spareFile(level, b.board);
      const hides = LocalPatchBoardSchema.parse(b.definition).hides, first = spareProfileSchema.parse(file.records[0]);
      const places = [...hides.map((hide, j) => ({ hide, contract: contractsOf(b)[j]! })),
        { hide: LocalPatchHideSchema.parse({ id: file.windowContract.hideId, targetId: "spare", ...first.replacement }), contract: file.windowContract }];
      const faults: string[] = [];
      for (const { hide, contract } of places) {
        if (!contract.fixedScenery) continue;
        const crop = cropOf(hide), region = localPatchReturnRegion(crop, maskForHide(hide), hide.returnRect).local;
        const rgb = await sharp(image).extract(crop).removeAlpha().toColourspace("srgb").raw().toBuffer();
        const outline = contract.childOutline.map(([x, y]): ForegroundPoint => [x - crop.left, y - crop.top]);
        const child = localPatchForegroundAlpha({ hideId: hide.id, what: "original child", polygons: [outline] }).map(v => v >= 128 ? 1 : 0);
        const restored = assertLocalPatchFixedScenery(hide, contract.fixedScenery).map((v, i) => {
          const x = i % crop.width, y = Math.floor(i / crop.width);
          return v >= 128 && x >= region.left && x < right(region) && y >= region.top && y < bottom(region) ? 1 : 0;
        });
        for (const { pixels, box: [l, t, r, d] } of leftoversOfChild(rgb, crop.width, child, restored))
          faults.push(hide.id + ": " + pixels + " px of the original child near x " + (crop.left + l) + "-" + (crop.left + r) + ", y " + (crop.top + t) + "-" + (crop.top + d));
      }
      expect(faults).toEqual([]);
    }, 60_000);
    it.each(pack.boards)(level + " / $board has one spare that serves all three missions", async b => {
      const board = LocalPatchBoardSchema.parse(b.definition), file = await spareFile(level, b.board);
      const catalog = AdventureCatalogSchema.parse({ version: 1, releaseId: "time-travel-" + level + "-draft-v1", boards: pack.boards.map(x => x.adventure) });
      const source = { art: b.source.path, sha256: b.source.sha256, width: b.source.width, height: b.source.height };
      const profiles = file.records.map(r => spareProfileSchema.parse(r));
      expect(file.omitted).toEqual([]);
      expect(file.place.bodyShown).toBe(profiles[0]?.visibleFraction);
      expect(profiles.map(p => p.targetId)).toEqual(["hide-1", "hide-2", "hide-3"]);
      expect(new Set(profiles.map(p => p.placementId)).size).toBe(3);
      for (const [j, profile] of profiles.entries()) {
        const primary = board.hides[j];
        if (!primary) throw new Error(profile.hideId);
        const geometry = { crop: cropOf(primary), child: maskForHide(primary),
          returnRect: localPatchReturnRegion(cropOf(primary), maskForHide(primary), primary.returnRect).local };
        const original = { boardId: b.board, hideId: primary.id, sceneVersion, source,
          basePlacementSha256: sourcePlacementSha256({ sceneVersion, source, board: { ...board, hides: undefined }, hide: primary }),
          base: geometry, effective: geometry, sourceNeighbors: null,
          recovery: { version: "source-placement-recovery/v1", crop: "fixed", childEnvelope: "within-authored",
            returnWindow: "within-authored", minimumFeather: 12, sourceHeads: "not-annotated" } } as SourcePlacementHideContract;
        const release = { profile, sha256: sourcePlacementSha256(profile) };
        const { hide } = sparePlacement(board, original, release);
        const moved = spareAdventure(catalog, release).boards.find(x => x.boardSlug === b.board);
        expect(moved?.status).toBe("ready");
        // One painted child, three missions: only the mission binding differs.
        expect(profile.replacement).toEqual(profiles[0]?.replacement);
        expect(profile.neighbors).toEqual(profiles[0]?.neighbors);
        expect(profile.neighbors[0]?.sourceId).toBe("original-child-spare");
        const bound = LocalPatchHideSchema.parse({ ...hide, id: file.windowContract.hideId });
        expect(windowFaults(bound, file.windowContract, profile.neighbors, b.source)).toEqual([]);
      }
    });
    it.each(pack.boards)(level + " / $board keeps hides, spare, finds and faces apart", async b => {
      const board = LocalPatchBoardSchema.parse(b.definition), file = await spareFile(level, b.board);
      const first = spareProfileSchema.parse(file.records[0]);
      const places = [...board.hides.map((hide, j) => ({ hide, neighbors: b.sourceNeighbors[j]?.neighbors ?? [] })),
        { hide: LocalPatchHideSchema.parse({ id: file.windowContract.hideId, targetId: "spare", ...first.replacement }), neighbors: first.neighbors }]
        .map(p => ({ ...p, crop: cropOf(p.hide), region: localPatchReturnRegion(cropOf(p.hide), maskForHide(p.hide), p.hide.returnRect).region }));
      const faces = places.flatMap(p => p.neighbors.map(n => ({ ...n, of: p.hide.id })));
      const faults: string[] = [];
      for (const [i, place] of places.entries()) {
        for (const other of places.slice(i + 1)) if (rectanglesIntersect(place.region, other.region)) faults.push(place.hide.id + " meets " + other.hide.id);
        for (const { id, cardCrop: c } of b.adventure.discoveries) if (rectanglesIntersect(place.crop, { left: Math.round(b.source.width * c.x),
          top: Math.round(b.source.height * c.y), width: Math.round(b.source.width * c.w), height: Math.round(b.source.height * c.h) })) faults.push(place.hide.id + " covers " + id);
        for (const face of faces) {
          if (!rectanglesIntersect(place.region, face.head)) continue;
          if (sourceHeadIntersectsReturnBoundary(place.region, face.head)) faults.push(place.hide.id + " cuts " + face.sourceId + " of " + face.of);
          // A face known to one hide must be known to every window it enters.
          if (!place.neighbors.some(n => rectanglesIntersect(n.head, face.head))) faults.push(place.hide.id + " does not list " + face.sourceId + " of " + face.of);
        }
      }
      expect(faults).toEqual([]);
    });
  }

  it("notices a cut child, a thin margin, a lost face and a repainted neighbour", () => {
    const outline: ForegroundPoint[] = [[1150, 1200], [1250, 1200], [1260, 1300], [1260, 1500], [1250, 1600], [1150, 1600], [1140, 1500], [1140, 1300]];
    const hide = LocalPatchHideSchema.parse({ id: "sample", targetId: "hide-1", left: 1000, top: 1000, pose: "standing",
      mask: { left: 140, top: 200, width: 120, height: 400 }, returnRect: { left: 108, top: 168, width: 184, height: 464 } });
    const contract: WindowContract = { hideId: "sample", childOutline: outline, fixedScenery: null, stays: [], boardEdges: [] };
    const board = { width: 3840, height: 2160 };
    const check = (h: Partial<LocalPatchHide>, c: Partial<WindowContract> = {}, n: Neighbor[] = []) => windowFaults({ ...hide, ...h }, { ...contract, ...c }, n, board).join("; ");
    expect(check({})).toBe("");
    expect(check({ returnRect: { left: 108, top: 168, width: 184, height: 450 } })).toMatch(/cuts the original child|opaque px around/);
    expect(check({}, { childOutline: outline.map(([x, y]): ForegroundPoint => [x === 1260 ? 1285 : x, y]) })).toMatch(/cuts the original child at/);
    expect(check({}, { childOutline: outline.map(([x, y]): ForegroundPoint => [x === 1260 ? 1270 : x, y]) })).toMatch(/neither opaque nor restored/);
    const wide = { returnRect: { left: 20, top: 168, width: 272, height: 464 } }, head = { left: 1040, top: 1200, width: 60, height: 60 };
    expect(check(wide, {}, [{ sourceId: "bystander-1", head: { ...head, left: 1000 } }])).toMatch(/cuts the face of bystander-1/);
    expect(check(wide, {}, [{ sourceId: "bystander-1", head }])).toMatch(/3600 px of the face of bystander-1 are not drawn back/);
    const region = (to: number) => ({ hideId: "sample", regions: [{ what: "a neighbour", role: "fixed" as const, polygons: [[[0, 190], [to, 190], [to, 270], [0, 270]] as ForegroundPoint[]] }] });
    const told = { placement: { depth: "near" as const, standingHeightPx: 400, support: "Stand here.", lighting: "Daylight.", occlusion: "Keep a neighbour.", comparators: "As before." } };
    expect(check({ ...wide, ...told }, { fixedScenery: region(110) }, [{ sourceId: "bystander-1", head }])).toBe("");
    expect(check(wide, { fixedScenery: region(110) }, [{ sourceId: "bystander-1", head }])).toBe("the painter is not told to keep a neighbour");
    expect(() => check(wide, { fixedScenery: region(150) })).toThrow(/covers the authored envelope/);
  });

  it("notices a strip of the original child behind a neighbour, and leaves a neighbour alone", () => {
    const width = 120, height = 120, coat = [40, 130, 140], hair = [60, 45, 35], ink = [15, 15, 15];
    // The coat really ends at x 60. Hair starts there; an ink line may part the two. Averaging blurs the last column, x 59.
    const scene = (line: boolean, neighbour = hair) => Uint8Array.from({ length: width * height * 3 }, (_, i) => {
      const x = Math.floor(i / 3) % width;
      return (x < 60 ? coat : line && x < 63 ? ink : neighbour)[i % 3]!;
    });
    const upTo = (edge: number) => Uint8Array.from({ length: width * height }, (_, i) => i % width < edge ? 1 : 0);
    const after = (edge: number) => upTo(edge).map(v => 1 - v);
    expect(leftoversOfChild(scene(false), width, upTo(52), after(54))).toEqual([{ pixels: 5 * height, box: [54, 0, 58, height - 1] }]);
    expect(leftoversOfChild(scene(false), width, upTo(60), after(62))).toEqual([]);
    // The neighbour wears the very same coat: behind an ink line it is still the neighbour's.
    expect(leftoversOfChild(scene(true, coat), width, upTo(62), after(63))).toEqual([]);
    expect(leftoversOfChild(scene(false), width, upTo(52), new Uint8Array(width * height))).toEqual([]);
  });
});
