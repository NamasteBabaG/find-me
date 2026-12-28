import { createHash } from "node:crypto";
import { nativeDetailPaintDirection, nativeDetailRepairDirection, nativeDetailReviewDirection, NATIVE_DETAIL_VERSION } from "@/domain/generation/native-detail";
import { nativeDetailSubjectDirection } from "../native-detail-painter";
import { withNativeDetailRepair } from "../local-patch-render";
import { installReleasedTimeTravel } from "../time-travel-bootstrap";
import { timeEntry } from "../../../../content/time-travel/registry";
import { TIME_RENDER_EXPLORERS_V2, EXPLORERS_PLATE_SHA256, explorersPaint, STORYBOOK_PLATE_SHA256, TIME_RENDER_STORYBOOK_V2, storybookPaint, storybookStyle, TIME_RENDER, timePaint, timeStyleReview, timeSheetReview } from "@/domain/generation/time-render";
import { retainedRestylePrompt } from "../local-patch-restyle";
import { wholeSourceContextPrompt } from "../whole-source-context-prompt";
import { planWholeSourceContext } from "@/domain/scene/whole-source-context";
import { timelinePinOf, timelineReceipt, timeAction } from "../time-travel-runtime";
import { sourcePlacementCanonical, sourcePlacementSha256 } from "@/domain/scene/source-placement-release";
import { it, expect } from "vitest";
import { localPatchBoardsForVersion } from "@/domain/scene/local-patch-catalog";
import { subjectPlanFor } from "@/domain/generation/subject-policy";
import { subjectRenderDirectionV4, SUBJECT_PAINTER_V4 } from "@/domain/generation/subject-painter";
import { SOFT_IDENTITY_POLICY_V2, softIdentityPrompt } from "@/domain/generation/identity-sheet-decision";
import { characterPrompt } from "@/infra/generation/character-prompt";
import { localPatchPrompt } from "../local-patch-prompt";
import { localPatchBoardJudgePrompt, localPatchJudgePrompt } from "../local-patch-judge";
import { PLAYER_REVIEW_MODE } from "../local-patch-player-review";
import { RETURN_EDGES } from "../local-patch-integration-evidence";
import { prepareVisualReview } from "../visual-review";

const pixel = Buffer.from("fixed synthetic evidence");
const request = (boardId: string, hideId: string, contentVersion: number) => ({
  boardId, contentVersion, assessmentMode: PLAYER_REVIEW_MODE, reviewScope: "ready-only/v1" as const,
  qualityQuestion: "object-joins-lean/v1" as const,
  hides: [{ hideId, expectation: { ageYears: 8 }, beforePng: pixel, afterPng: pixel,
    joinDetails: RETURN_EDGES.map(edge => ({ edge, band: { left: 0, top: 0, width: 1, height: 1 }, png: pixel, joinOffset: 4, scale: 2 as const })) }],
});
const fingerprint = (prompt: string) => prepareVisualReview({ role: "scene-quality", effort: "high",
  prompt, images: [pixel], labels: ["SYNTHETIC"] }).fingerprint;

// Complete receipt hashes recorded before the in-place pre-sale correction at 307ad544.
// Keep this fixture independent of the current catalogue, including the original style pin.
const previousOutlineSeals = {
  12: {
    digest: "b3c75b8519c4df368aa5b0e50f0a5d71ad4a9e875aedf4596a1a82442f920cbf",
    original: "bc18d17bd351599f97e5650ecf6f6e7a0afdbd9d4747ecc35ca4c98c7ff2fdc1",
    modelled: "52efcd15f5f97b29f427f8f6d9514fc3ad564d0cf4f57cb5e6d70dd91124ea7e",
  },
  13: {
    digest: "f00727e92fdb5950c5821c69bf67a6824b8ce5bddebf5b75e473f72b76e89a2d",
    original: "a96f6e1b6ea32741c38eb59aa0384cfa70454bba2f0b0e59ad09cd8ebf449ae0",
    modelled: "6811b2416f33a1c51a2b1baa1f824039b2511221fe1720cefd98946f532e63d9",
  },
} as const;

it.each([12, 13] as const)("refuses superseded outlines and accepts the current catalogue with either render pin v%i", version => {
  installReleasedTimeTravel();
  const gameId = "outline-revision-" + version;
  const prior = previousOutlineSeals[version];
  const read = (receipt: unknown) => timelinePinOf({
    actorType: "SYSTEM", actorId: null, entityType: "Game", entityId: gameId,
    action: timeAction, metaJson: sourcePlacementCanonical(receipt),
  }, gameId);
  for (const style of [undefined, TIME_RENDER]) {
    const current = timelineReceipt(gameId, version, style);
    const old = { ...current, sha256: prior.digest, manifestSha256: prior.digest };
    expect(sourcePlacementSha256(old)).toBe(style ? prior.modelled : prior.original);
    expect(() => read(old)).toThrow("TIMELINE: mismatched family");
    expect(read(current)).toEqual(current);
    expect(() => read({ ...current, manifestSha256: prior.digest })).toThrow("TIMELINE: mismatched family");
  }
});

it("keeps the neighbour opaque and releases the adjacent painted pixels in the corrected primary outlines", () => {
  installReleasedTimeTravel();
  const primaries = [12, 13].flatMap(version => timeEntry(version)!.base.rows);
  // Local 512 x 768 coordinates, protected neighbour followed by formerly occluded ground.
  const points = [
    ["time-mammoth-explorers-hide-1", 190, 501, 256, 526],
    ["time-flying-sandals-explorers-hide-1", 244, 565, 271, 547],
    ["time-wing-workshop-explorers-hide-3", 156, 533, 243, 519],
    ["time-steam-sheep-explorers-hide-1", 173, 403, 184, 505],
    ["time-dinovalley-detectives-hide-1", 174, 391, 190, 353],
    ["time-mammoth-detectives-hide-3", 108, 571, 155, 540],
    ["time-cave-paintings-detectives-hide-3", 422, 282, 386, 238],
    ["time-flying-sandals-detectives-hide-1", 84, 558, 140, 524],
    ["time-flying-sandals-detectives-hide-3", 92, 424, 86, 399],
    ["time-snail-knights-detectives-hide-1", 137, 226, 154, 268],
    ["time-snail-knights-detectives-hide-3", 51, 282, 119, 333],
    ["time-wing-workshop-detectives-hide-2", 385, 502, 320, 478],
    ["time-turtle-island-detectives-hide-1", 98, 135, 121, 116],
    ["time-turtle-island-detectives-hide-2", 391, 478, 329, 430],
    ["time-turtle-island-detectives-hide-3", 114, 526, 187, 496],
    ["time-steam-sheep-detectives-hide-1", 263, 539, 215, 517],
  ] as const;
  for (const [id, x, y, u, v] of points) {
    const row = primaries.find(r => r.hide.id === id)!;
    const layer = row.foreground()!;
    expect(layer.alpha[y * 512 + x], id).toBe(255);
    expect(layer.alpha[v * 512 + u], id).toBe(0);
  }
});

// Captured independently from the unmodified 759024b8 checkout.
it("preserves both legacy worlds, both levels, sheet, paint, repairs, questions and review fingerprints", () => {
  for (const contentVersion of [12, 13]) {
    const hash = createHash("sha256");
    for (const v of ["board-matched-identity/v5", "board-matched-identity/v6"] as const)
      hash.update(characterPrompt({ styled: true, ageYears: 8, qaStyleContractVersion: v }));
    hash.update(softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2));
    const boards = localPatchBoardsForVersion(contentVersion).filter(b => !b.board.startsWith("time-"));
    for (const b of boards) for (const h of b.hides) {
      const input = { paintRecipe: "scene-integration-v8" as const, ground: b.ground, pose: h.pose, ageYears: 8,
        contentVersion, wardrobe: h.wardrobe ?? b.wardrobe, placement: h.placement, mask: h.mask,
        hideId: h.id, subjectPainter: SUBJECT_PAINTER_V4 };
      const question = localPatchBoardJudgePrompt(request(b.board, h.id, contentVersion));
      hash.update(JSON.stringify([b.board, h.id, localPatchPrompt(input),
        localPatchPrompt({ ...input, repairChecks: ["styleMatch"] }),
        localPatchJudgePrompt(h.id, { ageYears: 8 }, contentVersion), question, fingerprint(question)]));
    }
    const digest = hash.digest("hex");
    expect(boards).toHaveLength(18);
    expect(digest).toBe(contentVersion === 12
      ? "21cdf828798a799a0d7ec5dd8ebf462387104c97a3db128aab5cff81fdf25f60"
      : "8d45ad8d899e9871fd1ed93cedd6a42c09f723f30704d5620cd4f8fa663fc17c");
  }
});

const oldStyle = /ink[- ]and[- ]gouache|visible ink|bold economical|separated flat|flat gouache|flat-painted|not fine strands|sparse painted accents|purposeful ink|discrete matte|economical painted|grouped dark locks|discrete shadow|no fine strand|simple ink marks|simplified brushwork|micro-hairs|grouped painted shapes|matte planes|group the paint and hair strokes|matte paint shapes/i;
const render = TIME_RENDER;

it("preserves the three native-detail texts of 759024b8 without the modelled pin", () => {
  const digest = (text: string) => createHash("sha256").update(text).digest("hex");
  expect(digest(nativeDetailPaintDirection())).toBe("806535cbf3751243cb8dc81b0b4645f178a62c760dc9c9b5889db06fd6232774");
  expect(digest(nativeDetailRepairDirection())).toBe("e7b4647927ff90e73fa7d6f99fe91a9f474dcee7becd9d8808a239949da1bf50");
  expect(digest(nativeDetailReviewDirection())).toBe("5eeda1d6b9dcc0cdf2e11ff24768dd93056a3dabb03f8cef1f2c7c586ef51f90");
  for (const text of [nativeDetailPaintDirection(render), nativeDetailRepairDirection(render), nativeDetailReviewDirection(render)]) {
    expect(text).toContain("fine painted hair");
    expect(text).toContain("photographic");
    expect(text).toContain("oversharpened");
    expect(text).not.toMatch(oldStyle);
  }
});

it("applies the new surface to the crop-only and full source while keeping their image roles", () => {
  for (const full of [false, true]) {
    const sheet = characterPrompt({ styled: true, ageYears: 8, render,
      qaStyleContractVersion: full ? "board-matched-identity/v6" : "board-matched-identity/v5" });
    expect(sheet).toContain("soft continuous tonal transitions");
    expect(sheet.includes("COMPLETE original photograph")).toBe(full);
    const review = softIdentityPrompt(8, full ? "full-photo" : "face-crop", SOFT_IDENTITY_POLICY_V2, render);
    expect(review).toContain(timeSheetReview);
    expect(sheet + review).not.toMatch(oldStyle);
    expect(review).toContain("Image3 is original board art");
  }
});

it.each([[12, TIME_RENDER], [13, TIME_RENDER], [13, TIME_RENDER_STORYBOOK_V2], [12, TIME_RENDER_EXPLORERS_V2]] as const)(
  "checks every primary, alternate, repair and question v%i %s", (contentVersion, render) => {
  installReleasedTimeTravel();
  const { family } = timeEntry(contentVersion)!;
  const gameId = "synthetic-time-render";
  const row = (value: unknown) => ({ actorType: "SYSTEM", actorId: null, entityType: "Game", entityId: gameId,
    action: timeAction, metaJson: sourcePlacementCanonical(value) });
  const old = timelineReceipt(gameId, contentVersion);
  expect(timelinePinOf(row(old), gameId).render).toBeUndefined();
  const v2 = render !== TIME_RENDER;
  const seal = timelineReceipt(gameId, contentVersion, render);
  expect(timelinePinOf(row(seal), gameId).render).toBe(render);
  if (v2) {
    expect(seal.plateSha256).toBe(contentVersion === 12 ? EXPLORERS_PLATE_SHA256 : STORYBOOK_PLATE_SHA256);
    const swapped = contentVersion === 12 ? TIME_RENDER_STORYBOOK_V2 : TIME_RENDER_EXPLORERS_V2;
    const otherHash = contentVersion === 12 ? STORYBOOK_PLATE_SHA256 : EXPLORERS_PLATE_SHA256;
    expect(() => timelinePinOf(row({ ...seal, plateSha256: otherHash }), gameId)).toThrow();
    expect(() => timelinePinOf(row({ ...seal, render: swapped, plateSha256: otherHash }), gameId)).toThrow();
    expect(() => timelinePinOf(row({ ...seal, plateSha256: "0".repeat(64) }), gameId)).toThrow();
    expect(() => timelineReceipt(gameId, contentVersion === 12 ? 13 : 12, render)).toThrow();
  } else expect(timelinePinOf(row({ ...old, render }), gameId).render).toBe(render);
  expect(() => timelinePinOf(row({ ...old, render: "invented" }), gameId)).toThrow();
  let count = 0, contexts = 0, tooWide = 0;
  for (const target of [null, "hide-1", "hide-2", "hide-3"]) {
    const picks = family.spares.filter(s => s.profile.targetId === target)
      .map(s => ({ hideId: s.profile.hideId, sha256: s.sha256 }));
    for (const r of family.project(picks).rows.filter(r => r.isSpare === !!target)) {
      const h = r.hide, board = family.boards.find(b => b.board === r.boardId)!;
      const input = { ground: board.ground, pose: h.pose, ageYears: 8, hideId: h.id,
        paintRecipe: "scene-integration-v8" as const, contentVersion, subjectPainter: SUBJECT_PAINTER_V4,
        wardrobe: h.wardrobe ?? board.wardrobe, placement: h.placement, mask: r.contract.effective.child };
      const subject = subjectRenderDirectionV4(subjectPlanFor(board, h.id), 8);
      const first = localPatchPrompt({ ...input, render });
      const second = localPatchPrompt({ ...input, render, repairChecks: ["styleMatch", "faceLikeness"] });
      const restyle = retainedRestylePrompt({ action: "restyle-retained", cause: "paint-style",
        protectedCore: input.mask } as Parameters<typeof retainedRestylePrompt>[0], render);
      const q = request(r.boardId, h.id, contentVersion);
      const question = localPatchBoardJudgePrompt({ ...q, render });
      expect(question).toContain(v2 ? storybookStyle : timeStyleReview);
      expect(fingerprint(question)).not.toBe(fingerprint(localPatchBoardJudgePrompt(q)));
      expect(localPatchJudgePrompt(h.id, { ageYears: 8, render }, contentVersion)).toContain(v2 ? storybookStyle : timeStyleReview);
      expect(localPatchPrompt(input)).toContain("INK-AND-GOUACHE");
      const direction = nativeDetailSubjectDirection({ text: subject, photoPng: pixel, photoSha256: "1".repeat(64),
        quality: "high", policySha256: "2".repeat(64), sha256: "3".repeat(64) }, render)!;
      const evidence = { version: NATIVE_DETAIL_VERSION, sourceCropSha256: "4".repeat(64),
        rawSha256: "5".repeat(64), shippingSha256: "6".repeat(64), width: 512, height: 768 } as const;
      const repaired = withNativeDetailRepair(second + "\n\n" + direction.text, evidence, render);
      expect(repaired).toContain(nativeDetailRepairDirection(render));
      expect(repaired).toContain(JSON.stringify(evidence));
      expect(direction.text).toContain(nativeDetailPaintDirection(render));
      const texts = [first + "\n\n" + direction.text, repaired, restyle];
      const contract = r.contract.sourceNeighbors!.contract;
      const { crop } = contract;
      if (contract.neighbors.some(({ head }) => head.left < crop.left || head.top < crop.top ||
          head.left + head.width > crop.left + crop.width || head.top + head.height > crop.top + crop.height)) {
        // This legacy repair has a finite native canvas. Do not authorize it
        // or expand that canvas merely to exercise the wording.
        const rects = [crop, ...contract.neighbors.map(n => n.head)];
        const width = Math.max(...rects.map(b => b.left+b.width))-Math.min(...rects.map(b => b.left));
        const height = Math.max(...rects.map(b => b.top+b.height))-Math.min(...rects.map(b => b.top));
        if (width > 768 || height > 1024) {
          expect(() => planWholeSourceContext(contract, input.mask)).toThrow(/cannot fit/);
          tooWide++;
        } else {
          const plan = planWholeSourceContext(contract, input.mask);
          texts.push(wholeSourceContextPrompt({ plan, render, hide: h, ground: input.ground, ageYears: 8,
            wardrobe: input.wardrobe ?? "local clothing", subjectDirection: direction.text }));
          contexts++;
        }
      }
      for (const text of texts) {
        expect(text).toContain(v2 ? contentVersion === 12 ? explorersPaint : storybookPaint : timePaint);
        if (v2) expect(text).not.toContain(contentVersion === 12 ? storybookPaint : explorersPaint);
        if (v2) expect(text).not.toMatch(/style plate|fine painted hair|continuous tonal transitions/i);
      }
      expect([...texts, subject, question].join("\n"), h.id).not.toMatch(oldStyle);
      count++;
    }
  }
  expect(count).toBe(54);
  expect(contexts).toBeGreaterThan(0);
  expect(tooWide).toBeGreaterThan(0);
});

it.each([[13, TIME_RENDER_STORYBOOK_V2, STORYBOOK_PLATE_SHA256], [12, TIME_RENDER_EXPLORERS_V2, EXPLORERS_PLATE_SHA256]] as const)(
  "rebuilds nine verified plate crops for v%i and keeps crop-only roles", async (sceneVersion, render, atlas) => {
  installReleasedTimeTravel();
  const { buildBoardWizardIdentityStyle } = await import("../board-wizard-identity-style");
  const result = await buildBoardWizardIdentityStyle(undefined, "board-matched-identity/v6", "time-travel",
    undefined, { sceneVersion, render });
  expect(result.atlasSha256).toBe(atlas);
  await expect(buildBoardWizardIdentityStyle(undefined, "board-matched-identity/v6", "time-travel",
    undefined, { sceneVersion: sceneVersion === 12 ? 13 : 12, render })).rejects.toThrow(/plate/);
  expect(result.examples).toHaveLength(9);
  const sheet = characterPrompt({ styled: true, ageYears: 8, render, qaStyleContractVersion: "board-matched-identity/v5" });
  expect(sheet).toContain("Image 2 is the style plate");
  expect(sheet).toContain("from a person in the style plate.");
  expect(sheet).not.toContain("from a person in the scene.");
  const paint = sceneVersion === 12 ? explorersPaint : storybookPaint;
  expect(paint).toContain("from a person in the scene.");
  for (const text of [sheet, paint]) {
    expect(text.includes("A thin, soft warm-brown contour")).toBe(sceneVersion === 12);
  }
  expect(softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2, render))
    .toBe(softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2, TIME_RENDER_STORYBOOK_V2));
  expect(sheet).not.toContain("Image 3");
  expect(softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2, render)).toContain("faceRendering");
  await expect(buildBoardWizardIdentityStyle(undefined, "board-matched-identity/v6", "journey",
    undefined, { sceneVersion, render })).rejects.toThrow(/plate/);
}, 90000);
