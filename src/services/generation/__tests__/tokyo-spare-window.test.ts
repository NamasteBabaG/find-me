import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { detectivePlacementFamily } from "../../../../content/detectives/family-releases";
import { detectiveFamilyForBoard } from "../../../../content/detectives/families";
import { correctedTokyoSpare, tokyoSpareFixedScenery, TOKYO_SPARE_HIDE, TOKYO_SPARE_PARENT_SHA256,
  TOKYO_SPARE_WINDOW_RETURN } from "../../../../content/detectives/tokyo-spare-window-v1";
import tokyo from "../../../../content/spares/journey-v13/tokyo.json";
import { TOKYO_SPARES_V2 } from "../../../../content/detectives/tokyo-spares-v2";
import { GIZA_SPARES_V2 } from "../../../../content/detectives/giza-spares-v2";
import { SWEET_SPARES_V2, sweetBakerPlacement } from "../../../../content/detectives/kingdom/sweet-workshop-v3";
import { kingdomFallbackAdventure, kingdomFallbackPlacement } from "../../../domain/scene/kingdom-fallback-placement";
import { targetGeometry } from "../../../game/engine/target-geometry";
import type { SceneConfig, TargetConfig } from "../../../domain/game/config";
import { localPatchGeometry } from "../local-patch-geometry";
import { spareSlot } from "../../../domain/scene/spare-placement";
import { AUTHORED_BOARD_SPARES, BOARD_SPARES_V3, pinnedBoardSpareSubset } from "../board-spare-release";
import { LOCAL_PATCH_RETURN_FEATHER } from "../../../domain/scene/local-patch-return-region";
import { sourcePlacementSha256 } from "../../../domain/scene/source-placement-release";
import { spareAdventure, sparePlacement, spareProfileSchema } from "../../../domain/scene/spare-placement";
import { foregroundForPinnedPrompt, occludeLocalPatch } from "../local-patch-foreground";
import { readShippedBoardArt } from "../local-patch-hide";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { composeBoundedLocalPatch } from "../local-patch-seam";

describe("Detective spare windows", () => {
  it.each([...TOKYO_SPARES_V2, ...GIZA_SPARES_V2, ...SWEET_SPARES_V2])("pins $profile.hideId as a fresh placement with its own tap, hint and foreground", async release => {
    const p = release.profile;
    const old = AUTHORED_BOARD_SPARES.find(row => row.profile.hideId === p.hideId)!;
    expect(BOARD_SPARES_V3).toHaveLength(108);
    expect(new Set(BOARD_SPARES_V3.map(row => row.sha256)).size).toBe(108);
    expect(BOARD_SPARES_V3.filter(row => row.profile.hideId === p.hideId)).toEqual([release]);
    expect(() => pinnedBoardSpareSubset(AUTHORED_BOARD_SPARES, [release.sha256])).toThrow();
    expect(() => pinnedBoardSpareSubset(BOARD_SPARES_V3, [old.sha256])).toThrow();
    expect(correctedTokyoSpare(release)).toBeNull();
    expect(p.placementId).not.toBe(old.profile.placementId);
    if (p.boardId === "tokyo") expect(p.neighbors).toEqual(old.profile.neighbors);
    else if (p.boardId === "giza") expect(p.neighbors.map(n => n.sourceId)).toEqual(["green-shirt-traveler", "traveler-behind-camel", "orange-shirt-boy"]);
    else expect(p.neighbors.map(n => n.sourceId)).toContain("upper-blue-cap");
    expect(p.difficulty).toBe(old.profile.difficulty);
    const sweet = p.boardId === "sweetworkshop";
    const family = detectivePlacementFamily(sweet ? "kingdom" : "journey");
    const { board, source } = family.base.find(item => item.board.board === p.boardId)!;
    const entry = family.manifest.inventory.find(item => item.hideId === p.hideId)!;
    const third = sweet && kingdomFallbackPlacement(board, family.manifest.inventory.find(x => x.hideId === board.hides[2]!.id)!);
    const baker = third && sweetBakerPlacement(third.board, family.manifest.inventory.find(x => x.hideId === board.hides[1]!.id)!);
    const alt = third && baker ? sparePlacement(baker.board,
      p.targetId === "hide-3" ? third.contract : p.targetId === "hide-2" ? baker.contract : entry, release)
      : sparePlacement(board, entry, release);
    const adventure = detectiveFamilyForBoard(p.boardId).adventure;
    const updated = spareAdventure(sweet ? kingdomFallbackAdventure(adventure) : adventure, release);
    if (p.boardId === "tokyo") expect(updated).toEqual(spareAdventure(adventure, old));
    else if (sweet) expect(alt.hide.pose).toBe("crouching");
    else {
      expect(updated).not.toEqual(spareAdventure(adventure, old));
      expect(alt.hide.pose).toBe("kneeling");
      expect(alt.contract.effective.child.width).toBeGreaterThanOrEqual(0.4 * p.standingHeight * source.height);
    }
    const { child, crop, returnRect: rect } = alt.contract.effective;
    expect(Math.min(child.left - rect.left, child.top - rect.top,
      rect.left + rect.width - child.left - child.width,
      rect.top + rect.height - child.top - child.height) - LOCAL_PATCH_RETURN_FEATHER).toBe(sweet ? 20 : 24);
    const fg = foregroundForPinnedPrompt(alt.hide, LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION)!;
    expect(fg.scenery?.hideId).toBe(p.hideId);
    expect(fg.alpha[330 * crop.width + (p.boardId === "tokyo" ? 210 : 190)]).toBe(255);
    for (let y = child.top - 20; y < child.top + child.height + 20; y++)
      if (fg.alpha.subarray(y * crop.width + child.left - 20, y * crop.width + child.left + child.width + 20).some(Boolean))
        throw Error("Source restoration covers the 20px margin at row " + y);
    for (const [x, y] of [[child.left, child.top - 20], [child.left - 20, child.top + 128],
      [child.left + child.width + 19, child.top + 125], [child.left + 21, child.top + child.height + 19]] as const)
      expect(fg.alpha[y * crop.width + x]).toBe(0);
    const boardPng = await readShippedBoardArt(source.art, source.sha256);
    const body = await sharp({ create: { width: child.width, height: child.height, channels: 3, background: "#345674" } }).png().toBuffer();
    const patchPng = await sharp(boardPng).extract(crop).composite([{ input: body, left: child.left, top: child.top }]).png().toBuffer();
    const { geometry } = await localPatchGeometry({ hide: alt.hide, boardPng, patchPng, board: source, contentVersion: 13 });
    const slot = spareSlot(p);
    for (const locale of ["he", "en"] as const) {
      const placed = { ...slot, hintText: slot.hintText[locale] };
      const target = { id: p.targetId, slots: [placed, placed], sprite: { kind: "image", url: "/synthetic", ...geometry,
        width: crop.width, height: crop.height } } as unknown as TargetConfig;
      for (const variant of ["A", "B"] as const) {
        const g = targetGeometry({ art: source } as unknown as SceneConfig, target, variant);
        expect(g.isPatch).toBe(true);
        expect(g.hintZone).toEqual({ ...g.center, r: p.hintRadius });
        expect(g.slot.hintText).toBe(p.replacement.hint[locale]);
        expect(g.head).toEqual(geometry.anchor);
        const x = (crop.left + child.left + child.width / 2) / source.width;
        const y = (crop.top + child.top + child.height / 2) / source.height;
        expect(g.hitRect.x0 < x && x < g.hitRect.x1 && g.hitRect.y0 < y && y < g.hitRect.y1).toBe(true);
      }
    }
  }, 30_000);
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
