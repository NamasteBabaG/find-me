import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient, type Prisma } from "@prisma/client";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { DETECTIVE_PATCH_BOARDS } from "../../../../content/detectives/runtime-release";
import { parallelHideWave } from "../../../domain/generation/parallel-hide-wave";
import { localPatchAttemptPlan, localPatchSettled } from "../../../domain/scene/local-patch-attempts";
import { cropOf, maskForHide } from "../../../domain/scene/local-patch-hides";
import { applyTestSchema } from "../../../lib/test-schema";
import { PrismaRetainedPurchaseStore } from "../../../infra/db/prisma-retained-purchase-store";
import { PrismaWorldBudgetStore } from "../../../infra/db/prisma-world-budget-store";
import { CasWorldBudgetRepository } from "../../../infra/db/world-budget-repository";
import { LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchRenderPolicySha256 } from "../../../infra/generation/openai-local-patch";
import { fixedSourceFailureReceipt } from "../../../infra/generation/fixed-source-diagnostics";
import { createBoundedSunburstEditAdapter } from "../../../infra/generation/bounded-local-patch-edit";
import type { Container } from "../../container";
import { boardWizardBudget } from "../board-wizard-budget";
import { pinIdentitySourceRelease } from "../identity-source-release";
import { LOCAL_PATCH_LEAN_RELEASE, pinLeanRelease } from "../lean-release";
import { readShippedBoardArt } from "../local-patch-hide";
import { LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION } from "../local-patch-prompt";
import { poseMask, renderLocalPatchHide, type LocalPatchRenderDeps } from "../local-patch-render";
import { ParallelHideSourceChanged, pinParallelHideInputs } from "../parallel-hide-inputs";
import { pinLocalPatchSourceFamily, resolveLocalPatchBoardsForGame, sourcePlacementForHide } from "../source-placement-release";
import { DUAL_VISUAL_REVIEW_V3, pinVisualReviewRelease } from "../visual-review-release";
import { bill, paintedCrop, paintedOk } from "./local-patch-fixtures";

vi.mock("../../../lib/env", () => ({
  env: () => ({ APP_ENV: "qa", LOCAL_PATCH_PROMPT_RELEASE: "v19", LOCAL_PATCH_IDENTITY_SOURCE: "full-source-v1", LOCAL_PATCH_PLAYER_REVIEW: "on" }),
  flag: () => false,
}));

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

it.each(["foreign failure receipts", "two swapped successes"])("binds concurrent v13 replies and quarantines %s", async failure => {
  const temporary = realpathSync(tmpdir());
  const directory = realpathSync(mkdtempSync(path.join(temporary, "findme-parallel-render-binding-")));
  const db = new PrismaClient({ datasources: { db: { url: "file:" + path.join(directory, "test.sqlite").replaceAll("\\", "/") } } });
  const arrived = [gate(), gate(), gate()], releases = [gate(), gate(), gate()];
  vi.stubGlobal("fetch", async () => { throw Error("This test cannot dispatch a live request"); });
  try {
    await applyTestSchema(db);
    const gameId = "game_synthetic_parallel_binding", worldId = `${gameId}:board-wizard`;
    await db.game.create({ data: { id: gameId, styleVersion: "local-patch-world-v1", searchLevel: "detectives", status: "DRAFT",
      scenes: { create: DETECTIVE_PATCH_BOARDS.map(({ board }, orderIndex) => ({ id: `${gameId}-${board}`, sceneSlug: board, sceneVersion: 13, orderIndex })) },
    } });
    await db.$transaction(async tx => {
      await pinVisualReviewRelease(tx, gameId, DUAL_VISUAL_REVIEW_V3);
      await pinLeanRelease(tx, gameId, LOCAL_PATCH_LEAN_RELEASE);
      await pinIdentitySourceRelease(tx, gameId);
      await pinLocalPatchSourceFamily(tx, gameId, { sceneVersion: 13, searchLevel: "detectives" });
    });

    const placementContext = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    const board = placementContext.boards.find(entry => entry.board === "tokyo")!;
    const source = sourcePlacementForHide(placementContext, board.hides[0]!.id)!.source;
    const composedPng = await readShippedBoardArt(board.art, source.sha256);
    const sourceSha256 = digest(composedPng);
    const identityPng = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#996644" } }).png().toBuffer();
    const photoPng = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#bd5e42" } }).png().toBuffer();
    const renderPolicySha256 = localPatchRenderPolicySha256(LOCAL_PATCH_SUNBURST_IMAGE_POLICY);
    const photoSha256 = digest(photoPng), quality = "high" as const;
    const subjectPlans = board.hides.map(hide => `Synthetic subject direction for ${hide.id}.`);
    const requestKeys = board.hides.map(hide => `${hide.id}:${hide.pose}:render:1`);
    const responses: string[] = [];
    const replies = new Map<string, string>();
    const ledger = boardWizardBudget(new CasWorldBudgetRepository(new PrismaWorldBudgetStore(db)));
    const store = new PrismaRetainedPurchaseStore(db);
    const render = vi.fn<LocalPatchRenderDeps["render"]>(async input => {
      const index = requestKeys.indexOf(input.requestKey);
      expect(index).toBeGreaterThanOrEqual(0);
      const hide = board.hides[index]!, crop = cropOf(hide);
      const placement = input.prompt.split("\n").find(line => line.startsWith("AUTHORITATIVE PLACEMENT DATA: "))!;
      expect(JSON.parse(placement.slice("AUTHORITATIVE PLACEMENT DATA: ".length, -1))).toMatchObject({
        source, crop, childEnvelope: maskForHide(hide), returnWindow: hide.returnRect,
      });
      for (const [other, text] of subjectPlans.entries()) expect(input.prompt.includes(text)).toBe(index === other);
      expect(input.worldId).toBe(worldId);
      expect(digest(input.stylePng)).toBe(digest(await sharp(composedPng).extract(crop).png().toBuffer()));
      expect(digest(input.maskPng)).toBe(digest(await poseMask(hide)));
      expect(digest(input.identityPng)).toBe(digest(identityPng));
      expect(digest(input.subjectPhotoPng!)).toBe(photoSha256);
      const png = await paintedCrop(input.stylePng, hide);
      replies.set(input.requestKey, digest(png));
      arrived[index]!.release();
      await releases[index]!.wait;
      responses.push(input.requestKey);
      return paintedOk(png, bill(`synthetic-${input.requestKey}`, 50_000));
    });
    const judge = vi.fn<NonNullable<LocalPatchRenderDeps["judge"]>>(async () => { throw Error("v13 reviews a retained appearance separately"); });
    const deps = { render, ledger, store, renderPolicySha256, judge };
    const inputs = board.hides.map((hide, index): Parameters<typeof renderLocalPatchHide>[1] => ({
      worldId, board, hide, composedPng, identityPng, judgeIdentityPng: identityPng, placementContext,
      contentVersion: 13, paintRecipe: "scene-integration-v8", expectedPromptVersion: LOCAL_PATCH_FIXED_SCENERY_PROMPT_VERSION,
      referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, ageYears: 8, attempt: 1, apiKey: "synthetic-never-live",
      subjectDirection: { text: subjectPlans[index]!, photoPng, photoSha256, quality, policySha256: renderPolicySha256,
        sha256: digest(JSON.stringify([subjectPlans[index], null, photoSha256, renderPolicySha256, quality])) },
    }));
    const attempts = inputs.map(input => renderLocalPatchHide(deps, input));
    try {
      await Promise.race([Promise.all(arrived.map(item => item.wait)), ...attempts.map(result => result.then(() => {
        throw Error("An attempt returned before all three paint requests arrived");
      }))]);
      for (const index of [2, 0, 1]) releases[index]!.release();
      const results = await Promise.all(attempts);
      expect(responses).toEqual([2, 0, 1].map(index => requestKeys[index]));
      expect(render).toHaveBeenCalledTimes(3);
      for (const [index, result] of results.entries()) {
        const requestKey = requestKeys[index]!, hideId = board.hides[index]!.id;
        expect(result).toMatchObject({ accepted: true, authoredReturn: { hideId }, renderCents: 5, judgeCents: 0 });
        expect(digest(result.patchPng!)).toBe(replies.get(requestKey));
        expect(result.judgedSha256).toBe(digest(result.shippingPng!));
        const receipt = await store.get(worldId, requestKey);
        expect(receipt).toMatchObject({ worldId, requestKey });
        const saved = JSON.parse(receipt!.bytes.toString("utf8"));
        expect(saved.authoredReturn.hideId).toBe(hideId);
        expect(digest(Buffer.from(saved.bytesBase64, "base64"))).toBe(replies.get(requestKey));
        await expect(store.put(worldId, requestKeys[(index + 1) % 3]!, receipt!)).rejects.toThrow(/own address/);
      }
      const first = inputs[0]!, second = inputs[1]!;
      await expect(renderLocalPatchHide(deps, { ...first, hide: { ...first.hide, id: second.hide.id } }))
        .rejects.toThrow(/authoritative effective placement/);
      await expect(renderLocalPatchHide(deps, { ...first, worldId: "game_other:board-wizard" })).rejects.toThrow(/another game/);
      expect(render).toHaveBeenCalledTimes(3);
      expect(judge).not.toHaveBeenCalled();
      expect(digest(composedPng)).toBe(sourceSha256);

      if (failure === "two swapped successes") {
        const ready = gate();
        const replies = new Map<string, Awaited<ReturnType<LocalPatchRenderDeps["render"]>>>();
        const prepareBoundedRender = createBoundedSunburstEditAdapter({
          certify: spec => ({ wireFingerprint: spec.wireFingerprint, textInputTokens: 100, imageInputTokens: spec.images.map(() => 100),
            maskTokens: 100, outputTokens: 4000 }),
          send: async ({ submission }) => {
            replies.set(submission.requestKey, { ...paintedOk(results[0]!.patchPng!, bill(`synthetic-${submission.requestKey}`, 50_000)), submission });
            if (replies.size === 2) ready.release();
            await ready.wait;
            const foreign = [...replies.entries()].find(([key]) => key !== submission.requestKey)![1];
            return { ...foreign, submission: foreign.submission! };
          },
        });
        const bound = { ...deps, prepareBoundedRender, requireSubmissionBinding: true };
        const next = inputs.slice(0, 2).map(input => ({ ...input, attempt: 2, requireRenderChargeBound: true }));
        const answers = await Promise.all(next.map(input => renderLocalPatchHide(bound, input)));
        for (const [index, answer] of answers.entries()) {
          expect(answer).toMatchObject({ accepted: false, costUnknown: true, renderCents: 0 });
          const key = requestKeys[index]!.replace(":render:1", ":render:2");
          const kept = await store.get(worldId, key);
          expect(kept?.evidence).toBeNull();
          expect(JSON.parse(kept!.bytes.toString())).toMatchObject({
            bytesBase64: null, unboundCharge: { submission: { requestKey: requestKeys[1 - index]!.replace(":render:1", ":render:2") },
              imageSha256: digest(results[0]!.patchPng!) },
          });
          expect(await ledger.readRequest(worldId, key)).toMatchObject({ state: "unknown" });
        }
        return;
      }
      const foreignArrivals = gate();
      let foreignCount = 0;
      const bad = [{ worldId: "game_other:board-wizard" }, { requestKey: requestKeys[0]! }, { fingerprint: "1".repeat(64) }];
      await Promise.all(bad.map(async (altered, index) => {
        const prepareBoundedRender: LocalPatchRenderDeps["prepareBoundedRender"] = async wire => {
          const failureReceipt = fixedSourceFailureReceipt({ worldId: wire.worldId, requestKey: wire.requestKey,
            fingerprint: wire.operationFingerprint, ...altered, quality: "high", model: "gpt-image-2.6-sunburst",
            reason: "image-data", billing: "settled", jsonStatus: "parsed" });
          return {
            usageCeiling: { textInputTokens: 0, imageInputTokens: 0, imageOutputTokens: 150_000 },
            rateCard: { textInput: 0, imageInput: 0, imageOutput: 1 },
            dispatch: async () => {
              if (++foreignCount === bad.length) foreignArrivals.release();
              await foreignArrivals.wait;
              return { png: results[index]!.patchPng!, quarantined: null, rejected: null,
                evidence: bill(`synthetic-foreign-diagnostic-${index}`, 50_000), unknownReason: null, failureReceipt };
            },
          };
        };
        const bounded = { ...deps, prepareBoundedRender };
        const next = { ...inputs[index]!, attempt: 2, requireRenderChargeBound: true };
        const failed = await renderLocalPatchHide(bounded, next);
        expect(failed).toMatchObject({ accepted: false, renderCents: 0, costUnknown: true });
        expect(failed.failureReceipt).toBeUndefined();
        const key = `${next.hide.id}:${next.hide.pose}:render:2`;
        expect(await ledger.readRequest(worldId, key)).toMatchObject({ state: "unknown", reserveMicroUsd: 150_000 });
        const kept = await store.get(worldId, key);
        expect(kept?.evidence).toBeNull();
        expect(JSON.parse(kept!.bytes.toString())).toMatchObject({ bytesBase64: null,
          unboundCharge: { evidence: { amountMicroUsd: 50_000 }, imageSha256: digest(results[index]!.patchPng!) } });
        expect(await renderLocalPatchHide(bounded, next)).toMatchObject({ accepted: false, renderCents: 0, costUnknown: true });
      }));
    } finally {
      releases.forEach(item => item.release());
      await Promise.allSettled(attempts);
    }
  } finally {
    vi.unstubAllGlobals();
    await db.$disconnect();
    if (path.dirname(directory) === temporary && path.basename(directory).startsWith("findme-parallel-render-binding-")) {
      rmSync(directory, { recursive: true });
    }
  }
}, 60_000);

async function pinnedInputs() {
  const sheet = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#996644" } }).png().toBuffer();
  let profile = { id: "synthetic-child", identityAssetId: "synthetic-v1", originalPhotoAssetId: "synthetic-photo",
    photoCropJson: null, ageYears: 8, deletedAt: null };
  const db = {
    game: { findUniqueOrThrow: async () => ({ childProfile: { ...profile } }) },
    auditLog: { findUnique: async () => null },
    asset: { findUniqueOrThrow: async () => ({ id: profile.identityAssetId, storagePath: "synthetic-local-sheet" }) },
  };
  const c = { db, storage: { get: async () => sheet } } as unknown as Container;
  const readArt = vi.fn(async (_path: string, sha: string) => Buffer.from(`synthetic cached art/${sha}`));
  const worldFence = vi.fn(async () => {});
  const pin = await pinParallelHideInputs(c, "game_synthetic_parallel_binding", worldFence, readArt, 1);
  const replaceIdentity = () => { profile = { ...profile, identityAssetId: "synthetic-v2" }; };
  return { pin, db: db as unknown as Prisma.TransactionClient, readArt, worldFence, replaceIdentity };
}

it("copies pinned art and identity buffers for each parallel caller", async () => {
  const { pin, readArt } = await pinnedInputs();
  const [first, sibling] = await Promise.all([pin.readArt("one-art", "one-hash"), pin.readArt("one-art", "one-hash")]);
  const firstRefs = pin.identityReferences(), siblingRefs = pin.identityReferences();
  const expectedArt = digest(sibling), expectedIdentity = digest(siblingRefs.identityPng), expectedJudge = digest(siblingRefs.judgeIdentityPng);
  const expectedSheet = digest(pin.identitySheet());
  first.fill(0);
  firstRefs.identityPng.fill(0);
  firstRefs.judgeIdentityPng.fill(0);
  pin.identitySheet().fill(0);
  expect(digest(sibling)).toBe(expectedArt);
  expect(digest(await pin.readArt("one-art", "one-hash"))).toBe(expectedArt);
  expect(readArt).toHaveBeenCalledTimes(1);
  expect(digest(await pin.readArt("one-art", "another-hash"))).not.toBe(expectedArt);
  expect(readArt).toHaveBeenCalledTimes(2);
  expect(digest(siblingRefs.identityPng)).toBe(expectedIdentity);
  expect(digest(siblingRefs.judgeIdentityPng)).toBe(expectedJudge);
  expect(digest(pin.identitySheet())).toBe(expectedSheet);
});

it("rejects a pinned paint after the world's identity changes", async () => {
  const { pin, db, worldFence, replaceIdentity } = await pinnedInputs();
  await expect(pin.fence(db)).resolves.toBeUndefined();
  replaceIdentity();
  await expect(pin.fence(db)).rejects.toBeInstanceOf(ParallelHideSourceChanged);
  expect(worldFence).toHaveBeenCalledTimes(2);
});

it("selects only the refused sibling and leaves existing approvals and a pending review out of a paint wave", () => {
  const work = [
    { hideId: "synthetic-1", sceneId: "scene-a", status: "APPROVED", attempts: 1 },
    { hideId: "synthetic-2", sceneId: "scene-a", status: "FAILED", attempts: 1 },
    { hideId: "synthetic-3", sceneId: "scene-a", status: "APPROVED", attempts: 1 },
    { hideId: "synthetic-4", sceneId: "scene-b", status: "GENERATED", attempts: 1 },
  ] as const;
  const plan = localPatchAttemptPlan(work, true);
  expect(plan).toEqual({ finalRepair: false, indices: [1] });
  expect(parallelHideWave(plan.indices.map(index => work[index]!), 6)).toEqual([work[1]]);
  expect(parallelHideWave(work.filter(row => !localPatchSettled(row, 3)), 6)).toEqual([work[1]]);
});
