import { c, db, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { DETECTIVES_OPERATIONAL_RELEASE } from "@/domain/generation/detectives-operational-policy";
import { IDENTITY_FEATURES, SHEET_CHECKS, SOFT_IDENTITY_POLICY_V2, STORYBOOK_RESPONSE_FORMAT, STORYBOOK_REPAIR, STORYBOOK_REPAIR_RESPONSE_FORMAT } from "@/domain/generation/identity-sheet-decision";
import { PLAYER_ART_FINAL_CHOICE_V3 } from "@/domain/generation/player-art-faults";
import { IMAGE26 } from "@/domain/generation/planner/image26";
import { pinLocalPatchSourceFamily } from "../source-placement-release";
import { pinExplorersOperationalPolicy } from "../explorers-operational-policy";
import { EXPLORERS_OPERATIONAL_RELEASE } from "@/domain/generation/explorers-operational-policy";
import { TIME_RENDER_EXPLORERS_V2, EXPLORERS_PLATE_SHA256, STORYBOOK_PLATE_SHA256, TIME_RENDER_STORYBOOK_V2 } from "@/domain/generation/time-render";
import { OpenAiAvatarProvider } from "@/infra/generation/openai";
import { timeEntry } from "../../../../content/time-travel/registry";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { pinBoardSpareRelease } from "../board-spare-release";
import { IDENTITY_SELECTION_POLICY, identityGateReceiptOf, identityReceiptReadyForPublication, validateIdentityGateBill } from "../board-wizard-identity-gate";
import { sha256Bytes } from "../fixed-sprite";
import { pinIdentitySourceRelease } from "../identity-source-release";
import { sealImage26 } from "../image26-enrollment";
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from "../lean-release";
import { pinPaintWidth } from "../paint-width-release";
import { LOCAL_PATCH_SUNBURST_PAINTER, pinLocalPatchPainter } from "../painter-release";
import { runGenerationPipeline } from "../pipeline";
import { pinDetectiveSourceScope } from "../source-family-scope";
import { installReleasedTimeTravel } from "../time-travel-bootstrap";
import { pinTimelineOption, sealSelectedSource } from "../time-travel-scope";
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from "../visual-review-release";
import { WORLD_COST_RULE, pinWorldCostRule } from "../world-cost-rule";
import { syntheticImage26Wire } from "./image26-complete-wire";
import { seedApprovedGame } from "./local-patch-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function paidDraft(gameId: string, version: 12 | 13) {
  const level = version === 12 ? "explorers" : "detectives";
  vi.stubEnv("TIME_TRAVEL_OFFER", "v1");
  vi.stubEnv("TIME_TRAVEL_RENDER", "storybook-v2");
  installReleasedTimeTravel();
  const source = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
  state.source = sha256Bytes(source);
  state.face = true;
  state.review = "soft-v2";
  state.spareSpots = "v3";
  state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
  const scenes = timeEntry(version)!.family.boards.map(b => ({ slug: b.board, version }));
  const f = await seedApprovedGame(c, db, { gameId, scenes, status: "DRAFT", approved: false, styleVersion: "local-patch-world-v1" });
  state.testers.push(f.email);
  const child = { id: "chl-" + gameId }, photo = "ast-photo-" + gameId;
  await db.game.update({ where: { id: gameId }, data: { searchLevel: level } });
  await db.childProfile.update({ where: child, data: { originalPhotoAssetId: null, identityAssetId: null } });
  await db.$transaction(async tx => {
    await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
    await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
    await pinIdentitySourceRelease(tx, gameId);
    await pinPaintWidth(tx, gameId);
    await pinBoardSpareRelease(tx, gameId, level);
    if (version === 12) {
      await pinLocalPatchSourceFamily(tx, gameId, { sceneVersion: version, searchLevel: level });
      await pinExplorersOperationalPolicy(tx, gameId, EXPLORERS_OPERATIONAL_RELEASE, c.storage.id);
    } else await pinDetectiveSourceScope(tx, gameId, DETECTIVES_OPERATIONAL_RELEASE, c.storage.id);
    await pinWorldCostRule(tx, gameId, WORLD_COST_RULE);
    await pinLocalPatchPainter(tx, gameId, LOCAL_PATCH_SUNBURST_PAINTER);
    await pinTimelineOption(tx, gameId, version);
  });
  vi.stubEnv("TIME_TRAVEL_RENDER", undefined); // subsequent turns must respect the pinned version
  await db.fileBlob.update({ where: { key: "private/photo-" + gameId + ".jpg" }, data: { data: new Uint8Array(source) } });
  await db.asset.update({ where: { id: photo }, data: { bytes: source.length } });
  await db.childProfile.update({ where: child, data: { originalPhotoAssetId: photo, photoCropJson: JSON.stringify({ x: .25, y: .25, w: .5, h: .5 }) } });
  await db.game.update({ where: { id: gameId }, data: { status: "PACKAGE_SELECTED" } });
  await db.$transaction(async tx => {
    await sealSelectedSource(tx, gameId, await tx.gameScene.findMany({ where: { gameId } }));
    await sealImage26(tx, gameId, "mock");
  });
  await db.order.create({ data: { id: gameId, gameId, userId: f.userId, provider: "mock", packageTier: "ONE_WORLD",
    paymentStatus: "PAID", paidAt: new Date(), amountAgorot: 2900,
    events: { create: { id: gameId, providerEventId: gameId, provider: "mock", kind: "PAID", payloadJson: "{}" } } } });
  await db.game.update({ where: { id: gameId }, data: { status: "PAID", paidAt: new Date() } });
  await db.generationJob.create({ data: { id: "job_" + gameId, gameId, status: "QUEUED" } });
}

it.each([
  [1, 13, "style-too-detailed"], [2, 13, "style-too-flat"],
  [1, 12, "style-too-flat"], [2, 12, "style-too-detailed"],
  [2, 12, "likeness"], [2, 13, "likeness"], [1, 13, "legacy"],
] as const)("storybook-v2: keeps sheet %i and its own paid review v%i after %s", async (winner, version, defect) => {
  const gameId = "storybook-sheet-" + version + "-" + winner + "-" + defect;
  const likeness = defect === "likeness";
  const prompts: string[] = [];
  await paidDraft(gameId, version);
  const legacy = defect === "legacy";
  if (legacy) {
    // Recreate an interrupted pre-upgrade worker just after saving its first sheet.
    const selection = await import("../identity-best-of-two");
    const select = selection.selectBestIdentity;
    vi.spyOn(selection, "selectBestIdentity").mockImplementationOnce(async (container, claim, options) => {
      const where = { id: claim.jobId };
      const job = await db.generationJob.findUniqueOrThrow({ where });
      const first = { identityAssetId: claim.identityAssetId, avatarAssetId: claim.avatarAssetId };
      const identityBestOfTwo = { policy: IDENTITY_SELECTION_POLICY, first,
        soft: { policy: SOFT_IDENTITY_POLICY_V2, sheets: [first] } };
      await db.generationJob.update({ where, data: {
        stepsJson: JSON.stringify({ ...JSON.parse(job.stepsJson), identityBestOfTwo }),
      } });
      return select(container, claim, options);
    });
  }
  const wire = syntheticImage26Wire(version);
  let sheets = 0, reviews = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/images/edits") && ++sheets <= 2) {
      const form = init!.body as FormData;
      prompts.push(String(form.get("prompt")));
      expect(form.getAll("image[]")).toHaveLength(2);
      return wire.send(url, init);
    }
    if (!String(url).endsWith("/chat/completions") || ++reviews > 2) throw Error("Unexpected operation");
    const body = JSON.parse(String(init?.body));
    expect(body.response_format).toEqual(legacy ? STORYBOOK_RESPONSE_FORMAT : STORYBOOK_REPAIR_RESPONSE_FORMAT);
    const verdict = {
      faceRendering: "illustrated", styleDistance: likeness ? 0 : reviews === winner ? 3 : 4,
      ...(!legacy ? { styleCorrection: likeness ? "none" : defect } : {}),
      sourcePhoto: { visibility: "clear", note: "Synthetic." },
      features: Object.fromEntries(IDENTITY_FEATURES.map(k => [k, { source: "PRIVATE_SOURCE", sheet: "PRIVATE_SHEET",
        match: likeness && reviews === 1 && k === "hairColour" ? "different" : "same" }])),
      checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: !likeness && k === "paintedStyle" ? "major" : "none", note: "PRIVATE_NOTE" }])),
      fixes: ["PRIVATE_FIX", "style-too-flat"], reason: "PRIVATE_REASON",
    };
    return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(verdict) } }] },
      { headers: { "x-request-id": "req_storybook_" + reviews } });
  }));
  for (let turn = 0; turn < 5; turn++) {
    const avatars = new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" });
    await runGenerationPipeline({ ...c, avatars }, gameId, { hardDeadlineAt: Date.now() + 290_000 });
    if ((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status !== "AVATAR_GENERATING") break;
  }
  const game = await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
  const job = await db.generationJob.findUniqueOrThrow({ where: { id: "job_" + gameId } });
  expect({ status: game.status, lastError: job.lastError, sheets, reviews }).toEqual({
    status: "TARGETS_GENERATING", lastError: null, sheets: 2, reviews: 2,
  });
  const checkpoint = JSON.parse(job.stepsJson).identityBestOfTwo;
  expect(checkpoint.soft.feedback).toBe(legacy ? undefined : STORYBOOK_REPAIR);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]!.startsWith(prompts[0]! + "\n")).toBe(true);
  const correction = prompts[1]!.slice(prompts[0]!.length);
  expect(correction).not.toMatch(/PRIVATE_|style-too-/);
  expect(correction.includes("likeness-correction attempt")).toBe(legacy);
  expect(correction.includes("Simplify the face")).toBe(defect === "style-too-detailed");
  expect(correction.includes("Restore the rounded forms")).toBe(defect === "style-too-flat");
  expect(correction.includes("Match these features to Image 1: hair colour.")).toBe(likeness);
  expect(checkpoint.soft.sheets).toHaveLength(2);
  expect(checkpoint.soft.sheets[0].identityAssetId).not.toBe(checkpoint.soft.sheets[1].identityAssetId);
  expect(checkpoint.selected).toEqual(checkpoint.soft.sheets[winner - 1]);
  expect(game.childProfile).toMatchObject(checkpoint.selected);
  const receipt = await identityGateReceiptOf(db, game.childProfile!.identityAssetId!);
  expect(receipt).toMatchObject({ approved: true, soft: { attempt: winner },
    provenance: { style: { render: version === 12 ? TIME_RENDER_EXPLORERS_V2 : TIME_RENDER_STORYBOOK_V2,
      atlasSha256: version === 12 ? EXPLORERS_PLATE_SHA256 : STORYBOOK_PLATE_SHA256 } },
    automaticSelection: { selectedIdentityAssetId: checkpoint.selected.identityAssetId } });
  expect(identityReceiptReadyForPublication(receipt!, version)).toBe(true);
  expect(identityReceiptReadyForPublication(receipt!, version === 12 ? 13 : 12)).toBe(false);
  const mixed = structuredClone(receipt!);
  mixed.provenance.style.atlasSha256 = version === 12 ? STORYBOOK_PLATE_SHA256 : EXPLORERS_PLATE_SHA256;
  expect(identityReceiptReadyForPublication(mixed, version)).toBe(false);
  const budget = boardWizardBudgetOf(c);
  await validateIdentityGateBill(budget, gameId, receipt!);
  expect(await budget.audit(boardWizardWorldId(gameId))).toMatchObject({ held: false, pendingRequestKeys: [], unknownRequestKeys: [] });
}, 120_000);
