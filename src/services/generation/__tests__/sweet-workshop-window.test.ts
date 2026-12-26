import sharp from "sharp";
import { expect, it } from "vitest";
import { detectivePlacementFamily } from "../../../../content/detectives/family-releases";
import { SWEET_BAKER, SWEET_SPARES_V2, sweetBakerPlacement, sweetFixedScenery } from "../../../../content/detectives/kingdom/sweet-workshop-v3";
import { sparePlacement } from "../../../domain/scene/spare-placement";
import { LOCAL_PATCH_RETURN_FEATHER } from "../../../domain/scene/local-patch-return-region";
import { readShippedBoardArt } from "../local-patch-hide";
import { foregroundForPinnedPrompt, occludeLocalPatch } from "../local-patch-foreground";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { composeBoundedLocalPatch } from "../local-patch-seam";

it.each([
  { kind: "primary", source: [[822,1520],[835,1630],[885,1598],[917,1756],[1004,1780],[1172,1825],[1218,1740]],
    // Fork tip and lowest finger, then the old apron and sash.
    open: [[1020,1500],[946,1738],[963,1716],[1076,1751],[1152,1794],[1185,1801]] },
  { kind: "spare", source: [[2385,1142],[2559,1174],[2455,1205],[2417,1220],[2616,963]],
    open: [[2440,1000],[2420,1152],[2548,1189]] },
])("restores the original bystanders and scenery while returning the Sweet Workshop $kind", async test => {
  const family = detectivePlacementFamily("kingdom");
  const { board, source } = family.base.find(x => x.board.board === SWEET_BAKER.boardId)!;
  const entry = family.manifest.inventory.find(x => x.hideId === SWEET_BAKER.hideId)!;
  const baker = sweetBakerPlacement(board, entry);
  const revised = test.kind === "primary" ? baker : sparePlacement(baker.board, baker.contract, SWEET_SPARES_V2[1]!);
  const hide = revised.board.hides.find(h => h.id === SWEET_BAKER.hideId)!;
  expect(sweetFixedScenery(board.hides[1]!)).toBeNull();
  expect(() => sweetBakerPlacement(baker.board, baker.contract)).toThrow("incompatible source");
  const { crop, child, returnRect: rect } = revised.contract.effective;
  const fg = foregroundForPinnedPrompt(hide, LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION)!;
  expect(Math.min(child.left - rect.left, child.top - rect.top, rect.left + rect.width - child.left - child.width,
    rect.top + rect.height - child.top - child.height) - LOCAL_PATCH_RETURN_FEATHER).toBeGreaterThanOrEqual(20);
  for (let y = child.top - 20; y < child.top + child.height + 20; y++)
    expect(fg.alpha.subarray(y * crop.width + child.left - 20, y * crop.width + child.left + child.width + 20).some(Boolean)).toBe(false);
  const original = await readShippedBoardArt(source.art, source.sha256);
  const native = await sharp(original).extract(crop).png().toBuffer();
  const before = await sharp(native).removeAlpha().raw().toBuffer(), edited = Buffer.from(before);
  const at = ([x, y]: number[]) => (y! - crop.top) * crop.width + x! - crop.left;
  const ink = Buffer.from([249,17,208]);
  for (const i of [...test.source, ...test.open].map(at)) ink.copy(edited, 3*i);
  const image = await sharp(edited, { raw: { width: crop.width, height: crop.height, channels: 3 } }).png().toBuffer();
  const restored = await occludeLocalPatch(image, native, fg);
  const result = await composeBoundedLocalPatch(original, crop, restored.png, child, { playerReview: true, returnRect: rect });
  expect(result.usable).toBe(true);
  const after = await sharp(result.candidate).extract(crop).removeAlpha().raw().toBuffer();
  for (const i of test.source.map(at)) {
    expect(fg.alpha[i]).toBe(255);
    expect(after.subarray(i*3, i*3+3)).toEqual(before.subarray(i*3, i*3+3));
  }
  for (const i of test.open.map(at)) expect(after.subarray(i*3, i*3+3)).toEqual(ink);
}, 30_000);
