import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { PLAYER_ART_GAME_VIEW } from "../../../domain/generation/player-art-faults";
import { analysePatchSeam, applyLocalPatch, boundedCompositionPermission, composeBoundedLocalPatch, LOCAL_PATCH_COMPOSITION_VERSION, type PatchRegion, type SeamReport } from "../local-patch-seam";

const REGION: PatchRegion = { left: 300, top: 200, width: 220, height: 320 };

/** Vertical stripes, like the surfboards a patch would be cut from. */
async function board() {
  const bars = Array.from({ length: 16 }, (_, i) => ({
    input: Buffer.from(`<svg width="40" height="900"><rect width="40" height="900" fill="rgb(${40 + i * 12},${150 - i * 6},${90 + i * 8})"/></svg>`),
    left: i * 45, top: 0,
  }));
  return sharp({ create: { width: 800, height: 900, channels: 4, background: { r: 220, g: 200, b: 150, alpha: 255 } } })
    .composite(bars).png().toBuffer();
}
const cut = (png: Buffer, region: PatchRegion = REGION) => sharp(png).extract(region).png().toBuffer();
/** Declared BEFORE any render: where the child and her shadow may appear. */
const ALLOWED: PatchRegion = { left: 60, top: 75, width: 100, height: 185 };
const NEIGHBOUR_SHIFTS = [-1, 0, 1].flatMap(dx => [-1, 0, 1].filter(dy => dx !== 0 || dy !== 0).map(dy => ({ dx, dy })));
const seam = (b: Buffer, patch: Buffer, region: PatchRegion = REGION) =>
  analysePatchSeam(b, region, patch, { allowedRect: ALLOWED });
async function texturedBoard() {
  const width = 800, height = 900, bytes = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, tone = Math.round(128 + 45 * Math.sin(x / 3) + 35 * Math.sin(y / 4));
    bytes[i] = tone; bytes[i + 1] = tone; bytes[i + 2] = tone; bytes[i + 3] = 255;
  }
  return sharp(bytes, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** A low-contrast, non-periodic field with independently controlled return
 * boundary and interior. Neither the changed pixels nor their best offset
 * declare which region the compositor is allowed to return. */
async function boundaryFixture(input: {
  borderShift?: { dx: number; dy: number };
  interiorShift?: { dx: number; dy: number };
}) {
  const crop = { left: 0, top: 0, width: 512, height: 768 };
  const child = { left: 206, top: 380, width: 100, height: 180 };
  const returned = { left: 86, top: 260, width: 340, height: 420 };
  const bytes = Buffer.alloc(crop.width * crop.height * 4);
  for (let y = 0; y < crop.height; y++) for (let x = 0; x < crop.width; x++) {
    const i = (y * crop.width + x) * 4, tone = 100 + (x * 37 + y * 71 + (x * y % 53) * 11) % 48;
    bytes[i] = tone; bytes[i + 1] = tone; bytes[i + 2] = tone; bytes[i + 3] = 255;
  }
  const painted = Buffer.from(bytes);
  for (let y = 0; y < returned.height; y++) for (let x = 0; x < returned.width; x++) {
    const boundary = x < 12 || y < 12 || x >= returned.width - 12 || y >= returned.height - 12;
    const shift = boundary ? input.borderShift : input.interiorShift;
    if (!shift) continue;
    const target = ((returned.top + y) * crop.width + returned.left + x) * 4;
    const source = ((returned.top + y + shift.dy) * crop.width + returned.left + x + shift.dx) * 4;
    bytes.copy(painted, target, source, source + 4);
  }
  const png = (data: Buffer) => sharp(data, { raw: { width: crop.width, height: crop.height, channels: 4 } }).png().toBuffer();
  return { crop, child, returned, original: bytes, painted, board: await png(bytes), patch: await png(painted) };
}

describe("returning a locally rendered rectangle to the board", () => {
  it("composes exactly the authored window, including its extra context, leaving all outside pixels intact", async () => {
    const f=await boundaryFixture({});
    const returnRect={left:40,top:220,width:440,height:500};
    const patch=await sharp(f.board).composite([20,450].map(left=>({left,top:350,input:Buffer.from('<svg width="10" height="10"><rect width="10" height="10" fill="#ee8844"/></svg>')}))).png().toBuffer();
    const result=await composeBoundedLocalPatch(f.board,f.crop,patch,f.child,{returnRect});
    expect(result).toMatchObject({usable:true,region:returnRect});
    const pixels=await sharp(result.candidate).ensureAlpha().raw().toBuffer();
    const painted=await sharp(patch).ensureAlpha().raw().toBuffer();
    const inside=(350*f.crop.width+450)*4;
    expect(pixels.subarray(inside,inside+4)).toEqual(painted.subarray(inside,inside+4));
    expect(pixels.subarray(inside,inside+4)).not.toEqual(f.original.subarray(inside,inside+4));
    for(let y=0;y<f.crop.height;y++)for(let x=0;x<f.crop.width;x++){
      if(x>=40&&x<480&&y>=220&&y<720)continue;
      const i=(y*f.crop.width+x)*4;
      if(!pixels.subarray(i,i+4).equals(f.original.subarray(i,i+4)))throw new Error(`Changed outside authored return at ${x},${y}`);
    }
  });
  it("routes small registration differences to visual review without shifting the child or touching the outer board", async () => {
    const f = await boundaryFixture({ borderShift: { dx: 2, dy: 1 } });
    const old = await composeBoundedLocalPatch(f.board, f.crop, f.patch, f.child, { requireAligned: true });
    const candidate = await composeBoundedLocalPatch(f.board, f.crop, f.patch, f.child, { playerReview: true });
    expect(old.usable).toBe(false);
    expect(candidate).toMatchObject({ usable: true, compositionPermission: "two-pixel-player-review", report: old.report });
    const pixels = await sharp(candidate.candidate).ensureAlpha().raw().toBuffer();
    for (let y = 0; y < f.crop.height; y++) for (let x = 0; x < f.crop.width; x++) {
      const r = f.returned, i = (y * f.crop.width + x) * 4;
      if (x < r.left || y < r.top || x >= r.left + r.width || y >= r.top + r.height)
        expect(pixels.subarray(i, i + 4)).toEqual(f.original.subarray(i, i + 4));
      if (x >= f.child.left && x < f.child.left + f.child.width && y >= f.child.top && y < f.child.top + f.child.height)
        expect(pixels.subarray(i, i + 4)).toEqual(f.painted.subarray(i, i + 4));
    }
    expect(boundedCompositionPermission({ ...old.report, shift: { dx: 3, dy: 0 } }, true)).toBe("refused");
    expect(boundedCompositionPermission({ ...old.report, borderMeanDiff: 25 }, true)).toBe("refused");
  }, 20000);
  it("v12 sends even a one-pixel misregistered return to diagnosis, preserving the raw refusal", async () => {
    const f = await boundaryFixture({ borderShift: { dx: 1, dy: 0 } });
    const legacy = await composeBoundedLocalPatch(f.board, f.crop, f.patch, f.child);
    const strict = await composeBoundedLocalPatch(f.board, f.crop, f.patch, f.child, { requireAligned: true });
    expect(legacy).toMatchObject({ usable: true, compositionPermission: "one-pixel-per-axis-tolerance" });
    expect(strict).toMatchObject({ usable: false, compositionPermission: "refused" });
    expect(strict.report).toEqual(legacy.report);
    const clean = await boundaryFixture({});
    expect((await composeBoundedLocalPatch(clean.board, clean.crop, clean.patch, clean.child, { requireAligned: true })).usable).toBe(true);
  });
  it("does not infer a border shift from changed interior when the entire returned border band is unchanged", async () => {
    const fixture = await boundaryFixture({ interiorShift: { dx: -2, dy: 0 } });
    const result = await composeBoundedLocalPatch(fixture.board, fixture.crop, fixture.patch, fixture.child);
    expect(result.region).toEqual(fixture.returned);
    expect(result.report).toMatchObject({ borderMeanDiff: 0, borderMaxDiff: 0,
      shift: { dx: 0, dy: 0 }, changedTouchesBorder: false, verdict: "clean" });
    expect(result.report.changedFraction).toBeGreaterThan(.1);
    expect(result).toMatchObject({ usable: true, compositionPermission: "aligned" });
    const composed = await sharp(result.candidate).ensureAlpha().raw().toBuffer();
    // A candidate is not a visual approval. This proves only that the exact
    // outer join was untouched; a later visual review still owns the interior.
    for (let y = 0; y < fixture.crop.height; y++) for (let x = 0; x < fixture.crop.width; x++) {
      const r = fixture.returned;
      const interior = x >= r.left + 12 && y >= r.top + 12
        && x < r.left + r.width - 12 && y < r.top + r.height - 12;
      const i = (y * fixture.crop.width + x) * 4;
      const expected = interior ? fixture.painted : fixture.original;
      if (!composed.subarray(i, i + 4).equals(expected.subarray(i, i + 4))) throw new Error(`wrong pixels at ${x},${y}`);
    }
  });

  it.each([
    { label: "unchanged interior", interiorShift: undefined },
    { label: "oppositely shifted interior", interiorShift: { dx: -2, dy: 0 } },
    { label: "matching shifted interior", interiorShift: { dx: 2, dy: 1 } },
  ])("still refuses a genuinely shifted returned border with $label", async ({ interiorShift }) => {
    const fixture = await boundaryFixture({ borderShift: { dx: 2, dy: 1 }, interiorShift });
    const result = await composeBoundedLocalPatch(fixture.board, fixture.crop, fixture.patch, fixture.child);
    expect(result.report).toMatchObject({ shift: { dx: -2, dy: -1 }, verdict: "misaligned" });
    expect(result.report.borderMeanDiff).toBeGreaterThan(2);
    expect(result.report.borderMeanDiff).toBeLessThanOrEqual(24);
    expect(result).toMatchObject({ usable: false, compositionPermission: "refused" });
  });

  it("refuses a return painted in a wider framing (the 2026-11-01 Tokyo shape) at the unchanged limit", async () => {
    const board = await texturedBoard(), crop = { left: 100, top: 60, width: 512, height: 768 };
    // Tokyo hide 3's authored geometry: the window is nearly the whole crop.
    const child = { left: 18, top: 108, width: 228, height: 365 }, returnRect = { left: 0, top: 10, width: 511, height: 738 };
    const wide = await sharp(board).extract({ left: 20, top: 0, width: 672, height: 900 }).resize(512, 768, { fit: "fill" }).png().toBuffer();
    const result = await composeBoundedLocalPatch(board, crop, wide, child, { returnRect });
    expect(["misaligned", "background-rewritten"]).toContain(result.report.verdict);
    expect(result).toMatchObject({ usable: false, compositionPermission: "refused" });
    const same = await composeBoundedLocalPatch(board, crop, await sharp(board).extract(crop).png().toBuffer(), child, { returnRect });
    expect(same).toMatchObject({ usable: true, report: { verdict: "clean", borderMeanDiff: 0 } });
  });

  it("still rejects unauthorized interior repainting even with an exactly unchanged border", async () => {
    const fixture = await boundaryFixture({ interiorShift: { dx: -2, dy: 0 } });
    const returnedPatch = await sharp(fixture.patch).extract(fixture.returned).png().toBuffer();
    const allowedRect = { ...fixture.child, left: fixture.child.left - fixture.returned.left,
      top: fixture.child.top - fixture.returned.top };
    const report = await analysePatchSeam(fixture.board, fixture.returned, returnedPatch, { allowedRect });
    expect(report).toMatchObject({ borderMeanDiff: 0, borderMaxDiff: 0,
      shift: { dx: 0, dy: 0 }, verdict: "background-rewritten" });
    expect(report.strayChangedFraction).toBeGreaterThan(.03);
    await expect(applyLocalPatch(fixture.board, fixture.returned, returnedPatch, { fade: true, report }))
      .rejects.toThrow(/fade is refused/);
  });

  it("preserves a complete head rendered above the mask instead of amputating it at the old32px guard", async () => {
    const crop = { left: 100, top: 80, width: 512, height: 768 };
    const child = { left: 190, top: 335, width: 110, height: 240 };
    const background = await sharp({ create: { width: 800, height: 900, channels: 4, background: "#e3c892" } }).png().toBuffer();
    const painted = await sharp(background).extract(crop).composite([{
      input: Buffer.from('<svg width="110" height="330"><ellipse cx="55" cy="46" rx="45" ry="45" fill="#493422"/><rect x="15" y="70" width="80" height="260" fill="#dd804a"/></svg>'),
      left: 190, top: 237,
    }]).png().toBuffer();
    const result = await composeBoundedLocalPatch(background, crop, painted, child);
    expect(result.usable).toBe(true);
    const head = { left: 190, top: 237, width: 110, height: 92 };
    const expected = await sharp(painted).extract(head).raw().toBuffer();
    const actual = await sharp(result.candidate).extract({ ...head, left: crop.left + head.left, top: crop.top + head.top }).raw().toBuffer();
    expect(actual.equals(expected)).toBe(true);
    expect(crop.top + head.top - result.region.top).toBeGreaterThanOrEqual(12);
  });
  it.each(NEIGHBOUR_SHIFTS)("v8 fades native shift $dx,$dy without moving pixels or changing its raw alignment report", async ({ dx, dy }) => {
    const region = { left: 100, top: 80, width: 512, height: 768 };
    const allowed = { left: 190, top: 335, width: 110, height: 240 };
    const b = await texturedBoard(), shifted = await cut(b, { ...region, left: region.left + dx, top: region.top + dy });
    const result = await composeBoundedLocalPatch(b, region, shifted, allowed);
    expect(LOCAL_PATCH_COMPOSITION_VERSION).toBe("bounded-return/v3-head-safe-axis");
    expect(result).toMatchObject({ usable: true, compositionPermission: "one-pixel-per-axis-tolerance", report: { verdict: "misaligned", shift: { dx: dx === 0 ? 0 : -dx, dy: dy === 0 ? 0 : -dy } } });
    expect(result.report.borderMeanDiff).toBeLessThanOrEqual(24);
    const local = { ...result.region, left: result.region.left - region.left, top: result.region.top - region.top };
    const returnedPatch = await sharp(shifted).extract(local).png().toBuffer();
    const rawReport = await analysePatchSeam(b, result.region, returnedPatch, { allowedRect: { left: 0, top: 0, width: local.width, height: local.height } });
    expect(result.report).toEqual(rawReport);
    // Legacy composition still refuses the very same raw report.
    await expect(applyLocalPatch(b, result.region, returnedPatch, { fade: true, report: rawReport })).rejects.toThrow(/fade is refused/);
    const original = await sharp(b).extract(result.region).ensureAlpha().raw().toBuffer();
    const painted = await sharp(returnedPatch).ensureAlpha().raw().toBuffer();
    const composed = await sharp(result.candidate).extract(result.region).ensureAlpha().raw().toBuffer();
    let differingEdgePixels = 0;
    for (let x = 0; x < local.width; x++) {
      const weight = .5 / 12, i = x * 4;
      for (let channel = 0; channel < 3; channel++) {
        expect(composed[i + channel]).toBe(Math.round(painted[i + channel]! * weight + original[i + channel]! * (1 - weight)));
        if (painted[i + channel] !== original[i + channel]) differingEdgePixels++;
      }
    }
    expect(differingEdgePixels).toBeGreaterThan(0); // Exact narrow blend, not a hard paste.
    // The entire opaque interior is byte-exact at the provider's original coordinates.
    // This catches a hidden one-pixel translation, not just damage to the face box.
    const interior = { left: local.left + 12, top: local.top + 12, width: local.width - 24, height: local.height - 24 };
    const protectedPixels = await sharp(result.candidate).extract({ ...interior, left: region.left + interior.left, top: region.top + interior.top }).raw().toBuffer();
    expect(protectedPixels.equals(await sharp(shifted).extract(interior).raw().toBuffer())).toBe(true);
    const wholeOriginal = await sharp(b).ensureAlpha().raw().toBuffer();
    const wholeCandidate = await sharp(result.candidate).ensureAlpha().raw().toBuffer();
    for (let y = 0; y < 900; y++) for (let x = 0; x < 800; x++) {
      const r = result.region;
      if (x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height) continue;
      const i = (y * 800 + x) * 4;
      if (!wholeCandidate.subarray(i, i + 4).equals(wholeOriginal.subarray(i, i + 4))) throw new Error(`context changed at ${x},${y}`);
    }
  });

  it("v8 tolerance has exact per-axis one-pixel and mean24 bounds; corrupt metrics cannot permit composition", () => {
    const report: SeamReport = { verdict: "misaligned", reason: "Raw measured shift, not a visual pass", shift: { dx: -1, dy: 0 },
      borderMeanDiff: 24, borderMaxDiff: 90, changedFraction: .1, changedTouchesBorder: true, strayChangedFraction: 0 };
    for (const shift of NEIGHBOUR_SHIFTS) {
      expect(boundedCompositionPermission({ ...report, shift })).toBe("one-pixel-per-axis-tolerance");
    }
    for (const shift of [{ dx: 2, dy: 0 }, { dx: -2, dy: 0 }, { dx: 0, dy: 2 }, { dx: 0, dy: -2 },
      { dx: 2, dy: 1 }, { dx: -1, dy: -2 }, { dx: .5, dy: 0 }, { dx: 0, dy: -.5 },
      { dx: NaN, dy: 0 }, { dx: 0, dy: NaN }, { dx: Infinity, dy: 0 }, { dx: 0, dy: -Infinity }, { dx: 0, dy: 0 }]) {
      expect(boundedCompositionPermission({ ...report, shift })).toBe("refused");
    }
    for (const borderMeanDiff of [24.0001, Infinity, NaN, -1]) {
      expect(boundedCompositionPermission({ ...report, borderMeanDiff })).toBe("refused");
    }
    expect(boundedCompositionPermission({ ...report, verdict: "background-rewritten" })).toBe("refused");
  });

  it.each(["one-pixel shift", "border mean above 24"] as const)(
    "sends the same locally refused pixels for game-view review when there is a %s", async variation => {
      const shifted = variation === "one-pixel shift";
      const { board, crop, patch, child, returned } = await boundaryFixture(shifted ? { borderShift: { dx: 1, dy: 0 } } : {});
      const painted = shifted ? patch : await sharp(patch).linear(1, 26).png().toBuffer();
      const options = { requireAligned: true, returnRect: returned };
      const refused = await composeBoundedLocalPatch(board, crop, painted, child, options);
      expect(refused).toMatchObject({ usable: false, compositionPermission: "refused" });
      if (shifted) expect(refused.report).toMatchObject({ verdict: "misaligned", shift: { dx: -1, dy: 0 } });
      else expect(refused.report.borderMeanDiff).toBeGreaterThan(24);

      const pending = await composeBoundedLocalPatch(board, crop, painted, child, { ...options, playerArtContext: PLAYER_ART_GAME_VIEW });
      expect(pending).toMatchObject({ usable: true, compositionPermission: "pending-game-view-review", report: refused.report });
      expect(pending.candidate.equals(refused.candidate)).toBe(true);
    });

  it("v8 preserves all context outside its predeclared return window, even if the model repaints it", async () => {
    const b = await board();
    const region = { left: 100, top: 100, width: 512, height: 768 };
    const allowed = { left: 180, top: 240, width: 100, height: 185 };
    const c = await cut(b, region);
    const patch = await sharp(c).composite([
      { input: Buffer.from('<svg width="512" height="20"><rect width="512" height="20" fill="red"/></svg>'), left: 0, top: 0 },
      { input: Buffer.from('<svg width="70" height="150"><rect width="70" height="150" fill="#204090"/></svg>'), left: 195, top: 255 },
    ]).png().toBuffer();
    const result = await composeBoundedLocalPatch(b, region, patch, allowed);
    expect(result.usable).toBe(true);
    const original = await sharp(b).ensureAlpha().raw().toBuffer();
    const candidate = await sharp(result.candidate).ensureAlpha().raw().toBuffer();
    for (let y = 0; y < 900; y++) for (let x = 0; x < 800; x++) {
      const r = result.region;
      if (x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height) continue;
      const i = (y * 800 + x) * 4;
      if (!candidate.subarray(i, i + 4).equals(original.subarray(i, i + 4))) throw new Error(`context changed at ${x},${y}`);
    }
    // No feather crosses the protected face/body box.
    const protectedPixels = await sharp(result.candidate).extract({ ...allowed, left: region.left + allowed.left, top: region.top + allowed.top }).raw().toBuffer();
    expect(protectedPixels.equals(await sharp(patch).extract(allowed).raw().toBuffer())).toBe(true);
  });

  it("v8 does not call an invented or shifted return-boundary usable", async () => {
    const b = await board();
    const shifted = await cut(b, { ...REGION, left: REGION.left + 2 });
    expect((await composeBoundedLocalPatch(b, REGION, shifted, ALLOWED)).usable).toBe(false);
    const unrelated = await sharp({ create: { width: REGION.width, height: REGION.height, channels: 4, background: "#00ffff" } }).png().toBuffer();
    expect((await composeBoundedLocalPatch(b, REGION, unrelated, ALLOWED)).usable).toBe(false);
  });

  it("v8 refuses unsafe authored windows instead of fading the child's head", async () => {
    const b = await board();
    await expect(composeBoundedLocalPatch(b, REGION, await cut(b), { ...ALLOWED, top: 0 })).rejects.toThrow(/safe seam margin/);
  });
  it("accepts a patch that kept the board's own pixels", async () => {
    const b = await board();
    const report = await seam(b, await cut(b));
    expect(report.verdict).toBe("clean");
    expect(report.shift).toEqual({ dx: 0, dy: 0 });
    expect(report.borderMeanDiff).toBeLessThan(1);
  });

  it("offers a fade for the same scene at a different exposure", async () => {
    const b = await board();
    // The scene is unchanged; only its tone moved, which a narrow fade carries.
    const warmer = await sharp(await cut(b)).modulate({ brightness: 1.06 }).png().toBuffer();
    const report = await seam(b, warmer);
    expect(report.verdict).toBe("fade-recommended");
    expect(report.shift).toEqual({ dx: 0, dy: 0 });
  });

  it("diagnoses a moved scene rather than calling it a tone difference", async () => {
    const b = await board();
    // Same stripes, shifted two pixels: exactly the case a fade makes worse.
    const shifted = await cut(b, { ...REGION, left: REGION.left + 2 });
    const report = await seam(b, shifted);
    expect(report.verdict).toBe("misaligned");
    expect(report.shift.dx).not.toBe(0);
    expect(report.reason).toMatch(/moved/);
  });

  it("calls out a border that is no longer the same background at all", async () => {
    const b = await board();
    const invented = await sharp({ create: { width: REGION.width, height: REGION.height, channels: 4, background: { r: 10, g: 200, b: 240, alpha: 255 } } }).png().toBuffer();
    const report = await seam(b, invented);
    expect(["background-rewritten", "misaligned"]).toContain(report.verdict);
  });

  it("sees a figure added in the middle without disturbing the border", async () => {
    const b = await board();
    const withChild = await sharp(await cut(b))
      .composite([{ input: Buffer.from('<svg width="70" height="150"><ellipse cx="35" cy="75" rx="35" ry="75" fill="rgb(240,180,150)"/></svg>'), left: 75, top: 90 }])
      .png().toBuffer();
    const report = await seam(b, withChild);
    expect(report.verdict).toBe("clean");
    expect(report.changedTouchesBorder).toBe(false);
    expect(report.changedFraction).toBeGreaterThan(0.05);
  });

  it("puts the patch back in place, and a fade only ever touches the border", async () => {
    const b = await board();
    const patch = await sharp(await cut(b))
      .composite([{ input: Buffer.from('<svg width="70" height="150"><ellipse cx="35" cy="75" rx="35" ry="75" fill="rgb(240,180,150)"/></svg>'), left: 75, top: 90 }])
      .png().toBuffer();
    const report = await seam(b, patch);
    for (const fade of [false, true]) {
      const composed = await applyLocalPatch(b, REGION, patch, { fade, report });
      const back = await sharp(composed).extract(REGION).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const source = await sharp(patch).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      // The middle is the render itself, fade or not: the child is never washed out.
      const centre = ((REGION.height / 2) * REGION.width + REGION.width / 2) * 4;
      expect(back.data[centre]).toBe(source.data[centre]);
      // Outside the region the board is untouched.
      const outside = await sharp(composed).extract({ left: 0, top: 0, width: 40, height: 40 }).raw().toBuffer();
      const originalOutside = await sharp(b).extract({ left: 0, top: 0, width: 40, height: 40 }).raw().toBuffer();
      expect(outside.equals(originalOutside)).toBe(true);
    }
  });

  it("refuses a region or patch that does not line up with the board", async () => {
    const b = await board();
    await expect(seam(b, await cut(b, { ...REGION, width: 100 }))).rejects.toThrow(/but the region is/);
    const clean = await seam(b, await cut(b));
    await expect(applyLocalPatch(b, { left: 700, top: 800, width: 220, height: 320 }, await cut(b), { fade: false, report: clean })).rejects.toThrow(/outside the board/);
  });

  it("actually stops the composition when a fade is asked for a moved patch", async () => {
    // The previous test only checked the diagnosis. This one checks that the
    // decision is enforced where it matters: a caller cannot read "misaligned"
    // and blend anyway.
    const b = await board();
    const shifted = await cut(b, { ...REGION, left: REGION.left + 2 });
    const report = await seam(b, shifted);
    expect(report.verdict).toBe("misaligned");
    await expect(applyLocalPatch(b, REGION, shifted, { fade: true, report })).rejects.toThrow(/fade is refused/);
    // A hard placement is still allowed, so the patch can be looked at.
    await expect(applyLocalPatch(b, REGION, shifted, { fade: false, report })).resolves.toBeInstanceOf(Buffer);
  });

  it("catches a neighbour repainted inside the crop, which a quiet border hides", async () => {
    const b = await board();
    // The added figure, plus a second change well away from it: exactly the case
    // a border-only check cannot see.
    const meddled = await sharp(await cut(b))
      .composite([
        { input: Buffer.from('<svg width="70" height="150"><ellipse cx="35" cy="75" rx="35" ry="75" fill="rgb(240,180,150)"/></svg>'), left: 75, top: 90 },
        { input: Buffer.from('<svg width="40" height="60"><rect width="40" height="60" fill="rgb(10,10,200)"/></svg>'), left: 20, top: 240 },
      ]).png().toBuffer();
    const report = await seam(b, meddled);
    expect(report.strayChangedFraction).toBeGreaterThan(0);
    expect(report.verdict).toBe("background-rewritten");
    await expect(applyLocalPatch(b, REGION, meddled, { fade: true, report })).rejects.toThrow(/fade is refused/);
  });

  it("catches a crop whose middle was replaced wholesale, with no child at all", async () => {
    // The counter-test that broke the previous version: 71.6% of the interior
    // replaced by a flat rectangle, no figure, borders left untouched. Inferring
    // the child's area from what changed read that rectangle AS the child and
    // exempted it. A rectangle declared beforehand cannot be talked around.
    const b = await board();
    const gutted = await sharp(await cut(b))
      .composite([{ input: Buffer.from('<svg width="180" height="280"><rect width="180" height="280" fill="rgb(10,10,200)"/></svg>'), left: 20, top: 20 }])
      .png().toBuffer();
    const report = await seam(b, gutted);
    expect(report.changedFraction).toBeGreaterThan(0.7);
    expect(report.strayChangedFraction).toBeGreaterThan(0.3);
    expect(report.verdict).toBe("background-rewritten");
    await expect(applyLocalPatch(b, REGION, gutted, { fade: true, report })).rejects.toThrow(/fade is refused/);
  });

  it("requires the allowed rectangle to sit inside the region", async () => {
    const b = await board();
    await expect(analysePatchSeam(b, REGION, await cut(b), { allowedRect: { left: 0, top: 0, width: 999, height: 10 } }))
      .rejects.toThrow(/must sit inside the region/);
  });
});
