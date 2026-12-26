import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { detectivePlacementFamily } from "../../../../content/detectives/family-releases";
import { GIZA_SPARES_V2, gizaSpareFixedScenery } from "../../../../content/detectives/giza-spares-v2";
import { sparePlacement } from "../../../domain/scene/spare-placement";
import { AUTHORED_BOARD_SPARES } from "../board-spare-release";
import { foregroundForPinnedPrompt, occludeLocalPatch } from "../local-patch-foreground";
import { readShippedBoardArt } from "../local-patch-hide";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { composeBoundedLocalPatch } from "../local-patch-seam";

describe("Giza camel path on the shipped board", () => {
  // Board coordinates. Corrupt visible background and draw a synthetic part
  // of the child in front of it, then exercise both the restoration and join.
  it.each([
    { part: "camel leg", sourcePixels: [[184, 675], [189, 717], [181, 712], [172, 735], [178, 755]], childPixels: [[158, 712], [165, 735]] },
    { part: "travelers' legs and shoes", sourcePixels: [[16, 600], [14, 712]], childPixels: [[20, 686], [54, 697], [83, 698]] },
    { part: "canopy finial", sourcePixels: [[129, 776], [134, 778]], childPixels: [[129, 741], [129, 763]] },
  ])("restores the $part while allowing a natural child silhouette", async ({ sourcePixels, childPixels }) => {
    const family = detectivePlacementFamily("journey");
    const { board, source } = family.base.find(b => b.board.board === "giza")!;
    const release = GIZA_SPARES_V2[1]!;
    const entry = family.manifest.inventory.find(e => e.hideId === release.profile.hideId)!;
    const old = AUTHORED_BOARD_SPARES.find(r => r.profile.hideId === entry.hideId)!;
    expect(gizaSpareFixedScenery(sparePlacement(board, entry, old).hide)).toBeNull();
    const { hide, contract } = sparePlacement(board, entry, release);
    const { crop, child, returnRect } = contract.effective;
    const baseline = await readShippedBoardArt(source.art, source.sha256);
    const native = await sharp(baseline).extract(crop).png().toBuffer();
    const pixels = await sharp(native).removeAlpha().raw().toBuffer();
    const edited = Buffer.from(pixels), ink = Buffer.from([249, 17, 208]);
    const index = ([x, y]: number[]) => (y! - crop.top) * crop.width + x! - crop.left;
    const fg = foregroundForPinnedPrompt(hide, LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION)!;
    for (const pixel of sourcePixels.map(index)) expect(fg.alpha[pixel]).toBe(255);
    for (const pixel of childPixels.map(index)) expect(fg.alpha[pixel]).toBe(0);
    for (const pixel of [...sourcePixels, ...childPixels].map(index)) {
      expect(pixels.subarray(pixel * 3, pixel * 3 + 3)).not.toEqual(ink);
      ink.copy(edited, pixel * 3);
    }
    const patch = await sharp(edited, { raw: { width: crop.width, height: crop.height, channels: 3 } }).png().toBuffer();
    const restored = await occludeLocalPatch(patch, native, fg);
    const result = await composeBoundedLocalPatch(baseline, crop, restored.png, child, { playerReview: true, returnRect });
    expect(result.usable).toBe(true);
    const joined = await sharp(result.candidate).extract(crop).removeAlpha().raw().toBuffer();
    for (const i of sourcePixels.map(index)) expect(joined.subarray(i * 3, i * 3 + 3)).toEqual(pixels.subarray(i * 3, i * 3 + 3));
    for (const i of childPixels.map(index)) expect(joined.subarray(i * 3, i * 3 + 3)).toEqual(ink);
  }, 30_000);
});
