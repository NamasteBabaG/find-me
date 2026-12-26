import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { detectivePlacementFamily } from "../../../../content/detectives/family-releases";
import { detectiveFamilyForBoard } from "../../../../content/detectives/families";
import { correctedTokyoSpare, tokyoSpareFixedScenery, TOKYO_SPARE_HIDE, TOKYO_SPARE_PARENT_SHA256,
  TOKYO_SPARE_WINDOW_RETURN } from "../../../../content/detectives/tokyo-spare-window-v1";
import tokyo from "../../../../content/spares/journey-v13/tokyo.json";
import { LOCAL_PATCH_RETURN_FEATHER } from "../../../domain/scene/local-patch-return-region";
import { sourcePlacementSha256 } from "../../../domain/scene/source-placement-release";
import { spareAdventure, sparePlacement, spareProfileSchema } from "../../../domain/scene/spare-placement";
import { foregroundForPinnedPrompt, occludeLocalPatch } from "../local-patch-foreground";
import { readShippedBoardArt } from "../local-patch-hide";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { composeBoundedLocalPatch } from "../local-patch-seam";

describe("Tokyo spare's protected source and opaque margin", () => {
  it("keeps the old profile and neighbor zones and blends an elbow and shoe twenty pixels outside the new nominal envelope", async () => {
    const original = spareProfileSchema.parse(tokyo.records.find(row => row.hideId === TOKYO_SPARE_HIDE));
    const parent = { profile: original, sha256: sourcePlacementSha256(original) };
    expect(parent.sha256).toBe(TOKYO_SPARE_PARENT_SHA256);
    const effective = correctedTokyoSpare(parent)!;
    expect(effective.profile.placementId).toBe(original.placementId);
    const family = detectivePlacementFamily("journey");
    const sourceBoard = family.base.find(entry => entry.board.board === "tokyo")!.board;
    const contract = family.manifest.inventory.find(entry => entry.hideId === TOKYO_SPARE_HIDE)!;
    const old = sparePlacement(sourceBoard, contract, parent);
    const corrected = sparePlacement(sourceBoard, contract, effective);
    const oldAdventure = spareAdventure(detectiveFamilyForBoard("tokyo").adventure, parent);
    const newAdventure = spareAdventure(detectiveFamilyForBoard("tokyo").adventure, effective);
    expect(newAdventure).toEqual(oldAdventure);
    expect(corrected.contract.sourceNeighbors?.contract.neighbors).toEqual(old.contract.sourceNeighbors?.contract.neighbors);
    expect(tokyoSpareFixedScenery(old.hide)).toBeNull();
    const { child, crop, returnRect } = corrected.contract.effective;
    expect(returnRect).toEqual(TOKYO_SPARE_WINDOW_RETURN);
    expect(crop).toEqual(old.contract.effective.crop);
    expect(child.left - returnRect.left - LOCAL_PATCH_RETURN_FEATHER).toBe(24);

    const source = await readShippedBoardArt(contract.source.art, contract.source.sha256);
    const publicCrop = await sharp(source).extract(crop).removeAlpha().raw().toBuffer();
    const painted = Buffer.from(publicCrop), colour = Buffer.from([228, 30, 131]);
    const foreground = foregroundForPinnedPrompt(corrected.hide, LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION)!;
    const pixels: number[] = [];
    for (const top of [child.top + 128, child.top + child.height - 11]) {
      for (let y = top; y < top + 7; y++) for (let x = child.left - 20; x < child.left + 10; x++) {
        const pixel = y * crop.width + x;
        expect(foreground.alpha[pixel]).toBe(0);
        pixels.push(pixel);
        colour.copy(painted, pixel * 3);
      }
    }
    const patch = await sharp(painted, { raw: { width: crop.width, height: crop.height, channels: 3 } }).png().toBuffer();
    const baseline = await sharp(source).extract(crop).png().toBuffer();
    const occluded = await occludeLocalPatch(patch, baseline, foreground);
    const result = await composeBoundedLocalPatch(source, crop, occluded.png, child, { playerReview: true, returnRect });
    expect(result.usable).toBe(true);
    const joined = await sharp(result.candidate).extract(crop).removeAlpha().raw().toBuffer();
    for (const pixel of pixels) expect(joined.subarray(pixel * 3, pixel * 3 + 3)).toEqual(colour);
  });
});
