import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { RETAINED_PURCHASE_LIMITS } from "../../../infra/db/prisma-retained-purchase-store";
import { buyLocalPatch } from "../../../infra/generation/openai-local-patch";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { LOCAL_PATCH_CROP, POSE_MASK, cropOf, maskForHide, maskInCrop, type LocalPatchBoard, type LocalPatchHide } from "../../../domain/scene/local-patch-hides";
import { AGE_BODY_CONTRACT, LOCAL_PATCH_PROMPT_VERSION, LOCAL_PATCH_FIVE_PROMPT_VERSION, LOCAL_PATCH_AGE_PROMPT_VERSION, LOCAL_PATCH_AGE_BODY_PROMPT_VERSION, LOCAL_PATCH_BOARD_PAINT_PROMPT_VERSION, LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION, localPatchPrompt } from "../local-patch-prompt";
import { localPatchBoardsForVersion } from "../../../domain/scene/local-patch-catalog";
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest } from "../paid-operation";
import { LOCAL_PATCH_RESERVE, poseMask, renderLocalPatchHide, type LocalPatchRenderDeps } from "../local-patch-render";
import type { LocalPatchJudgeResult } from "../local-patch-judge";
import type { PurchaseLedger, RetainedPurchase, RetainedPurchaseStore } from "../paid-operation";
import { WorldBudgetError } from "../world-budget";
import type { WorldBudgetRequest, WorldChargeEvidence } from "../world-budget";
import { LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, LOCAL_PATCH_SUNBURST_IMAGE_POLICY, localPatchImagePolicyForVersion, localPatchRenderPolicySha256 } from "../../../infra/generation/openai-local-patch";
import type { SelfRepairDecision } from "../../../domain/scene/local-patch-self-repair";
import { SUBJECT_PAINTER_V2, subjectRenderDirectionV2 } from "../../../domain/generation/subject-painter";
import { subjectPlanFor, subjectRenderDirection } from "../../../domain/generation/subject-policy";
import { nativeDetailSubjectDirection } from "../native-detail-painter";
import { CasWorldBudgetRepository, type AtomicWorldBudgetStore } from "../../../infra/db/world-budget-repository";
import { boardWizardBudget } from "../board-wizard-budget";
import type { WorldBudgetSnapshot } from "../world-budget";

const BOARD = { width: 3072, height: 2048 };
const board: LocalPatchBoard = {
  board: "sydney", art: "public/scenes/sydney/x.webp", ground: "beach sand", sittable: true,
  hides: [
    { id: "sydney-1", left: 960, top: 1256, pose: "standing", targetId: "t1" },
    { id: "sydney-2", left: 1600, top: 1256, pose: "kneeling", targetId: "t2" },
    { id: "sydney-3", left: 2176, top: 1128, pose: "sitting-cross-legged", targetId: "t3" },
  ],
};
const hide: LocalPatchHide = board.hides[1]!;

const boardPng = () => sharp({ create: { width: BOARD.width, height: BOARD.height, channels: 4, background: { r: 210, g: 190, b: 150, alpha: 255 } } }).png().toBuffer();
const patchPng = () => sharp({ create: { width: 768, height: 1152, channels: 4, background: { r: 40, g: 90, b: 160, alpha: 255 } } }).png().toBuffer();
const small = () => sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 200, g: 160, b: 120, alpha: 255 } } }).png().toBuffer();

/** A complete receipt. No cast: a fixture missing a required field tests nothing. */
const evidence = (id: string, micro = 48_800): WorldChargeEvidence => ({
  providerNamespace: "openai:find-me-existing", providerRequestId: id, usageId: `usage-${id}`,
  rawUsage: { total: 1 }, model: "gpt-image-2", amountMicroUsd: micro, costBasis: "provider-billed",
});

const answer = (over: Record<string, unknown> = {}) => ({
  childPresent: "pass", childOnlyOnce: "pass", childComplete: "pass", pictureWhole: "pass",
  scaleRight: "pass", groundContact: "pass", styleMatch: "pass",
  verdict: "pass", reason: "She kneels on the sand at the right height.", faults: [], ...over,
});

const reply = (body: Record<string, unknown> = answer()): LocalPatchJudgeResult => ({
  verdict: null, raw: JSON.stringify(body), usage: { prompt_tokens: 900, completion_tokens: 120 },
  requestId: "req-judge", model: "gpt-5.6-sol", finishReason: "stop", wireFault: null, costUnknown: false,
});

/** Durable state across "processes": the maps are the disk. */
function world() {
  const rows = new Map<string, WorldBudgetRequest>();
  const retained = new Map<string, RetainedPurchase>();
  const at = (w: string, k: string) => `${w} ${k}`;

  const process = (over: Partial<LocalPatchRenderDeps> = {}, judged: LocalPatchJudgeResult = reply()) => {
    const dispatched: string[] = [];
    const ledger: PurchaseLedger = {
      readRequest: async (w, k) => rows.get(at(w, k)) ?? null,
      reserve: async (w, i) => {
        if (rows.has(at(w, i.requestKey))) return { acquired: false };
        rows.set(at(w, i.requestKey), { ...i, origin: "reserved", state: "pending", unknownReasons: [], conflicts: [] } as unknown as WorldBudgetRequest);
        return { acquired: true };
      },
      settle: async (w, k, ev) => {
        // Refuses what the real ledger refuses. A permissive fake is why every
        // judge receipt went out without a cost basis and the tests stayed green
        // while the real ledger would have stopped the hide dead.
        if (ev.costBasis !== "provider-billed" && ev.costBasis !== "conservative-upper-estimate") {
          throw new WorldBudgetError("invalid_input", "An explicit cost basis is required");
        }
        rows.set(at(w, k), { ...rows.get(at(w, k))!, state: "settled", evidence: ev } as WorldBudgetRequest);
      },
      markUnknown: async (w, k, reason) => {
        const existing = rows.get(at(w, k));
        if (existing) rows.set(at(w, k), { ...existing, state: "unknown", unknownReasons: [reason] } as WorldBudgetRequest);
      },
    };
    const store: RetainedPurchaseStore = {
      put: async (w, k, v) => { retained.set(at(w, k), v); },
      get: async (w, k) => retained.get(at(w, k)) ?? null,
    };
    const deps: LocalPatchRenderDeps = {
      ledger, store, renderPolicySha256: "p".repeat(64),
      render: async ({ requestKey }) => { dispatched.push(requestKey); return { png: await patchPng(), rejected: null, quarantined: null, evidence: evidence("req-render"), unknownReason: null }; },
      judge: async () => { dispatched.push("judge"); return judged; },
      ...over,
    };
    return { deps, dispatched };
  };
  return { process, rows, retained, at };
}

async function attempt(deps: LocalPatchRenderDeps, over: Record<string, unknown> = {}) {
  return renderLocalPatchHide(deps, {
    worldId: "game-1:local-patch", board, hide, composedPng: await boardPng(),
    identityPng: await small(), judgeIdentityPng: await small(),
    ageYears: 8, attempt: 1, apiKey: "test-only", ...over,
  });
}

describe("one paid attempt at one hide", () => {
  it.each([
    { extra: 0, billed: true },
    { extra: 1, billed: true },
    { extra: 1, billed: false },
  ])("retains an exact fit or holds a larger PNG across replay, extra=$extra billed=$billed", async ({ extra, billed }) => {
    const w = world(), limit = RETAINED_PURCHASE_LIMITS.payloadBytes;
    const meta = Buffer.byteLength(JSON.stringify({ version: "local-patch-render/v1", bytesBase64: "", rejected: null }));
    const size = 3 * Math.floor((limit - meta) / 4) + extra;
    // PNG dimensions alone cannot bound its encoded bytes. Add CRC-checked
    // ancillary chunks before IEND, leaving the entire raster untouched.
    const original = await patchPng(), chunks = [original.subarray(0, -12)];
    let left = size - original.length;
    for (let i = 0; i < 10; i++) {
      const n = Math.floor(left / (10 - i)), chunk = Buffer.alloc(n, 0x61);
      chunk.writeUInt32BE(n - 12, 0);
      chunk.write("tEXtField" + i + "\0", 4, "ascii");
      chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), n - 4);
      chunks.push(chunk);
      left -= n;
    }
    const png = Buffer.concat([...chunks, original.subarray(-12)]);
    expect(png.length).toBe(size);
    expect((await sharp(png, { failOn: "warning" }).raw().toBuffer()).equals(await sharp(original).raw().toBuffer())).toBe(true);
    const bill = billed ? evidence("req_size") : null;
    const render = vi.fn(async () => ({ png, rejected: null, quarantined: null, evidence: bill, unknownReason: billed ? null : "missing usage" }));
    const first = await attempt(w.process({ render }).deps, { contentVersion: 7 });
    const key = w.at("game-1:local-patch", `${hide.id}:${hide.pose}:render:1`);
    const kept = w.retained.get(key)!;
    expect(kept.evidence).toEqual(bill);
    expect(w.rows.get(key)).toMatchObject(billed ? { state: "settled", evidence: bill } : { state: "unknown", reserveMicroUsd: LOCAL_PATCH_RESERVE.renderMicroUsd });
    const next = w.process();
    const replay = await attempt(next.deps, { contentVersion: 7 });
    if (extra === 0) {
      expect(kept.bytes.length).toBe(limit);
      expect(first.accepted).toBe(true);
      expect(replay).toMatchObject({ accepted: true, replayed: true });
    } else {
      expect(kept.bytes.length).toBeLessThan(1024);
      expect(JSON.parse(kept.bytes.toString())).toMatchObject({ version: "local-patch-render-size-refusal/v1",
        payloadBytes: limit + 4, imageBytes: size, imageSha256: createHash("sha256").update(png).digest("hex"), bytesBase64: null });
      for (const result of [first, replay]) expect(result).toMatchObject({ accepted: false, needsOperator: true,
        refusedBecause: "stopped", patchPng: null, costUnknown: !billed, renderCents: billed ? 4.88 : 0 });
    }
    expect(next.dispatched).toEqual([]);
    expect(render).toHaveBeenCalledTimes(1);
    expect(w.rows.size).toBe(1);
  });

  it.each([true, false])("holds a provider safety refusal on first read and replay, known billing=%s", async billed => {
    const w = world(), png = await patchPng();
    const fetchOnce = vi.fn(async () => new Response(JSON.stringify({
      error: { code: "content_policy_violation", message: "private provider message" },
      data: [{ b64_json: png.toString("base64") }],
      ...(billed ? { usage: { input_tokens: 30, output_tokens: 196, input_tokens_details: { text_tokens: 10, image_tokens: 20 } } } : {}),
    }), { headers: { "x-request-id": "req_synthetic_policy" } }));
    const first = w.process({ render: input => buyLocalPatch("synthetic-never-live", input, { fetchOnce }) });
    const replay = w.process();
    for (const worker of [first, replay]) {
      expect(await attempt(worker.deps)).toMatchObject({ accepted: false, needsOperator: true, refusedBecause: "stopped",
        costUnknown: !billed, renderCents: billed ? 0.609 : 0, patchPng: null });
      expect(worker.dispatched).toEqual([]);
    }
    expect(fetchOnce).toHaveBeenCalledTimes(1);
    const kept = [...w.retained.values()][0]!;
    expect(kept.bytes.toString()).not.toContain("private provider message");
    expect(JSON.parse(kept.bytes.toString()).failureReceipt).toMatchObject({ imageContentPresent: true, providerErrorPresent: true });
    expect(w.rows.size).toBe(1);
  });
  it("refuses an owner render before reservation if the provider cannot bound the edit", async () => {
    const w = world(), render = vi.fn(async () => ({ png: null, quarantined: null, rejected: "synthetic paid refusal",
      evidence: evidence("synthetic-over-cap", 650_000), unknownReason: null }));
    const { deps } = w.process({ render });
    const result = await attempt(deps, { requireRenderChargeBound: true });
    expect(render).not.toHaveBeenCalled();
    expect(w.rows.size).toBe(0);
    expect(result.stoppedReason).toMatch(/no provider-backed charge bound/);
  });

  it.each([
    { name: "per-repair cap", ownerCap: 400_000, baseline: 3_300_000, admitted: false },
    { name: "world ceiling", ownerCap: 700_000, baseline: 3_380_000, admitted: false },
    { name: "room in both caps", ownerCap: 650_000, baseline: 3_350_000, admitted: true },
  ])("checks a 650,000-micro-dollar image bound against $name before dispatch", async ({ ownerCap, baseline, admitted }) => {
    const w = world(), worldId = "game-1:local-patch", requestKey = `${hide.id}:${hide.pose}:render:1`;
    let saved: { revision: number; snapshot: WorldBudgetSnapshot } | null = null;
    const budgetStore: AtomicWorldBudgetStore = {
      read: async () => structuredClone(saved),
      insertIfAbsent: async (_id, snapshot) => {
        if (saved) return false;
        saved = { revision: 0, snapshot: structuredClone(snapshot) };
        return true;
      },
      compareAndSwap: async (_id, revision, snapshot) => {
        if (saved?.revision !== revision) return false;
        saved = { revision: revision + 1, snapshot: structuredClone(snapshot) };
        return true;
      },
    };
    const ledger = boardWizardBudget(new CasWorldBudgetRepository(budgetStore), 1, {}, undefined, undefined,
      async () => ({ kind: "owner-repair", worldId, capMicroUsd: 4_000_000, authorizationSha256: "a".repeat(64),
        countedUnknownRequestKeys: new Set(), requests: [{ requestKey, scope: "image", reservationCapMicroUsd: baseline + ownerCap }] }));
    await ledger.importSettled(worldId, { scope: "image", operationFingerprint: "old", evidence: evidence("synthetic-baseline", baseline) });
    const dispatch = vi.fn(async () => ({ png: null, quarantined: null, rejected: "synthetic paid refusal",
      evidence: evidence("synthetic-within-bound", 650_000), unknownReason: null }));
    const render = vi.fn(async () => { throw Error("Unbounded renderer must not run for owner repair"); });
    const prepareBoundedRender = vi.fn(async () => ({ dispatch, usageCeiling: {
      textInputTokens: 800, imageInputTokens: 2_000, imageOutputTokens: 21_000,
    }, rateCard: { textInput: 5, imageInput: 8, imageOutput: 30 } }));
    const { deps } = w.process({ ledger, render, prepareBoundedRender });
    const result = attempt(deps, { requireRenderChargeBound: true });
    if (!admitted) {
      await expect(result).rejects.toMatchObject({ code: "cap_exceeded" });
      expect(render).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(await ledger.readRequest(worldId, requestKey)).toBeNull();
      return;
    }
    await expect(result).resolves.toMatchObject({ renderCents: 65 });
    expect(prepareBoundedRender).toHaveBeenCalledWith(expect.objectContaining({ worldId, requestKey,
      stylePng: expect.any(Buffer), identityPng: expect.any(Buffer), maskPng: expect.any(Buffer) }));
    expect(render).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await ledger.readRequest(worldId, requestKey)).toMatchObject({ reserveMicroUsd: 650_000, state: "settled" });
    const replay = w.process({ ledger, render });
    await expect(attempt(replay.deps, { requireRenderChargeBound: true })).resolves.toMatchObject({ renderCents: 65 });
    expect(render).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it.each(["settled", "unknown"] as const)("replays a %s legacy request unchanged under the new profile, and buys only Sunburst on a new key", async state => {
    const b = localPatchBoardsForVersion(12).find(b => b.board === "newyork")!, h = b.hides[0]!, w = world(), bytes = await small();
    const digest = (v: Buffer) => createHash("sha256").update(v).digest("hex");
    const photoSha256 = digest(bytes), text = "Synthetic planned child, preserve the source scene.";
    const direction = (quality: "medium" | "high") => {
      const policySha256 = localPatchRenderPolicySha256(quality === "high" ? LOCAL_PATCH_SUNBURST_IMAGE_POLICY : localPatchImagePolicyForVersion(12));
      return { text, quality, photoPng: bytes, photoSha256, policySha256,
        sha256: digest(Buffer.from(JSON.stringify([text, null, photoSha256, policySha256, quality]))) };
    };
    const old = direction("medium"), next = { ...direction("high"), legacy: [old] };
    const render = vi.fn(async (_input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({ png: null, quarantined: null,
      rejected: "Synthetic refusal, never semantic approval", evidence: evidence("req_synthetic_sunburst"), unknownReason: null }));
    const worker = w.process({ render, renderPolicySha256: old.policySha256 });
    const input = { worldId: "synthetic-sunburst-replay", board: b, hide: h,
      composedPng: await sharp({ create: { width: 3840, height: 2160, channels: 3, background: "#ccbbaa" } }).png().toBuffer(),
      identityPng: bytes, judgeIdentityPng: bytes, contentVersion: 12, paintRecipe: "scene-integration-v8" as const,
      referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, ageYears: 7, attempt: 2, apiKey: "synthetic-never-live" };
    await renderLocalPatchHide(worker.deps, { ...input, subjectDirection: old });
    const key = w.at(input.worldId, `${h.id}:${h.pose}:render:2`), first = w.rows.get(key)!;
    if (state === "unknown") { if (first.state !== "settled") throw Error("Expected the synthetic first purchase to settle");
      const { evidence: _bill, ...rest } = first;
      w.rows.set(key, { ...rest, state: "unknown", unknownReasons: ["Synthetic missing bill"] } as WorldBudgetRequest); w.retained.delete(key); }
    const before = structuredClone(w.rows.get(key));
    const upgraded = { ...worker.deps, renderPolicySha256: next.policySha256 };
    await renderLocalPatchHide(upgraded, { ...input, subjectDirection: next });
    expect(w.rows.get(key)).toEqual(before); expect(render).toHaveBeenCalledTimes(1);
    await renderLocalPatchHide(upgraded, { ...input, attempt: 3, subjectDirection: next });
    expect(render).toHaveBeenCalledTimes(2); expect(render.mock.calls[1]![0].subjectQuality).toBe("high");
    const bought = w.rows.get(w.at(input.worldId, `${h.id}:${h.pose}:render:3`))!;
    expect(bought.reserveMicroUsd).toBe(150_000); expect(bought.operationFingerprint).not.toBe(first.operationFingerprint);
    const fresh = world().process({ render, renderPolicySha256: next.policySha256 });
    await expect(renderLocalPatchHide(fresh.deps, { ...input, subjectDirection: old })).rejects.toThrow("requires its declared HIGH");
    expect(render).toHaveBeenCalledTimes(2);
  });
  it.each(['settled','unknown'] as const)('preserves an exact historical %s painting when native-detail directions are introduced',async state=>{
    const b=localPatchBoardsForVersion(12).find(b=>b.board==='newyork')!,h=b.hides[0]!,w=world(),bytes=await small();
    const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex'),photoSha256=digest(bytes),policySha256=localPatchRenderPolicySha256(localPatchImagePolicyForVersion(12)),quality='medium' as const;
    const text=subjectRenderDirectionV2(subjectPlanFor(b,h.id),7,[]),old={text,photoPng:bytes,photoSha256,policySha256,quality,painterVersion:SUBJECT_PAINTER_V2,
      sha256:digest(Buffer.from(JSON.stringify([text,null,photoSha256,policySha256,quality])))};
    const render=vi.fn(async(_input:Parameters<LocalPatchRenderDeps['render']>[0])=>({png:null,quarantined:null,rejected:'synthetic retained refusal',evidence:evidence('synthetic-native-detail-'+render.mock.calls.length),unknownReason:null}));
    const worker=w.process({render,renderPolicySha256:policySha256}),input={worldId:'synthetic-native-detail-replay',board:b,hide:h,composedPng:await sharp({create:{width:3840,height:2160,channels:3,background:'#ccbbaa'}}).png().toBuffer(),
      identityPng:bytes,judgeIdentityPng:bytes,contentVersion:12,paintRecipe:'scene-integration-v8' as const,referenceMode:LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE,ageYears:7,attempt:2,apiKey:'synthetic-never-live'};
    await renderLocalPatchHide(worker.deps,{...input,subjectDirection:old});
    const key=w.at(input.worldId,`${h.id}:${h.pose}:render:2`),stored=w.rows.get(key)!;
    if(state==='unknown'){if(stored.state!=='settled')throw Error('Expected settled synthetic fixture');const{evidence:_e,...rest}=stored;
      w.rows.set(key,{...rest,state:'unknown',unknownReasons:['Synthetic unavailable provider charge']});w.retained.delete(key);}
    const before=structuredClone(w.rows.get(key)!);
    await renderLocalPatchHide(worker.deps,{...input,subjectDirection:nativeDetailSubjectDirection(old)});
    expect(render).toHaveBeenCalledTimes(1);expect(w.rows.get(key)).toEqual(before);
    const fresh=world().process({render,renderPolicySha256:policySha256});
    await renderLocalPatchHide(fresh.deps,{...input,worldId:'synthetic-native-detail-new',subjectDirection:nativeDetailSubjectDirection(old)});
    expect(render).toHaveBeenCalledTimes(2);expect(render.mock.calls[1]![0].prompt).toContain('NATIVE DETAIL MATCH native-detail/v1');
  });
  it.each(["subject-v1", "before-enrollment", "subject-v2", "unknown-v1"] as const)("keeps %s purchases immutable and buys v2 only under new keys", async kind => {
    const b = localPatchBoardsForVersion(12).find(b => b.board === "newyork")!, h = b.hides[0]!;
    const w = world(), bytes = await small(), policySha256 = localPatchRenderPolicySha256(localPatchImagePolicyForVersion(12));
    const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const photoSha256 = digest(bytes), plan = subjectPlanFor(b, h.id), quality = "medium" as const;
    const direction = (text: string) => ({ text, photoPng: bytes, photoSha256, policySha256, quality,
      sha256: digest(Buffer.from(JSON.stringify([text, null, photoSha256, policySha256, quality]))) });
    const legacy = direction(subjectRenderDirection(plan, 7, ["plannedAction"]));
    const v2 = { ...direction(subjectRenderDirectionV2(plan, 7, ["plannedAction"])), painterVersion: SUBJECT_PAINTER_V2, legacy };
    const render = vi.fn(async (_input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({ png: null, quarantined: null, rejected: "synthetic paid rejection", evidence: evidence(`synthetic-versioned-render-${render.mock.calls.length}`), unknownReason: null }));
    const worker = w.process({ render, renderPolicySha256: policySha256 });
    const input = { worldId: "synthetic-subject-version", board: b, hide: h, composedPng: await sharp({ create: { width: 3840, height: 2160, channels: 3, background: "#ccbbaa" } }).png().toBuffer(),
      identityPng: bytes, judgeIdentityPng: bytes, contentVersion: 12, paintRecipe: "scene-integration-v8" as const,
      referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, ageYears: 7, attempt: 2, apiKey: "synthetic-never-live" };
    const first = kind === "before-enrollment" ? undefined : kind === "subject-v2" ? v2 : legacy;
    await renderLocalPatchHide(worker.deps, { ...input, subjectDirection: first });
    const rowKey = w.at(input.worldId, `${h.id}:${h.pose}:render:2`), original = structuredClone(w.rows.get(rowKey)!);
    if (kind === "unknown-v1") {
      if (original.state !== "settled") throw Error("Synthetic purchase did not settle");
      const { evidence: _receipt, ...unsettled } = original;
      w.rows.set(rowKey, { ...unsettled, state: "unknown", unknownReasons: ["synthetic uncertain bill"] });
      w.retained.delete(rowKey); // genuinely no retained supplier receipt is available
    }
    const before = structuredClone(w.rows.get(rowKey)!);
    await renderLocalPatchHide(worker.deps, { ...input, subjectDirection: v2 });
    expect(render).toHaveBeenCalledTimes(1);
    expect(w.rows.get(rowKey)).toEqual(before);
    expect(render.mock.calls[0]![0].prompt.includes(SUBJECT_PAINTER_V2)).toBe(kind === "subject-v2");
    await renderLocalPatchHide(worker.deps, { ...input, attempt: 3, subjectDirection: v2 });
    expect(render).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[1]![0].prompt).toContain(SUBJECT_PAINTER_V2);
    expect(render.mock.calls[1]![0].prompt).not.toContain("arms relaxed at their sides");
    const newRow = w.rows.get(w.at(input.worldId, `${h.id}:${h.pose}:render:3`))!;
    if (kind === "subject-v2") expect(newRow.operationFingerprint).toBe(original.operationFingerprint);
    else expect(newRow.operationFingerprint).not.toBe(original.operationFingerprint);
  });

  it("refuses unsafe authored windows before decoding pixels, reserving or dispatching", async () => {
    const worker=world().process();
    const reserve=vi.spyOn(worker.deps.ledger,"reserve");
    await expect(attempt(worker.deps,{contentVersion:12,composedPng:Buffer.alloc(0),hide:{...hide,returnRect:{left:0,top:0,width:513,height:768}}})).rejects.toThrow("invalid authored return window");
    expect(reserve).not.toHaveBeenCalled();
    expect(worker.dispatched).toEqual([]);
  });

  it("pins authored return geometry and never reuses its purchase for a different join", async () => {
    const w=world(), render=vi.fn(async (input: Parameters<LocalPatchRenderDeps["render"]>[0])=>({png:await sharp(input.stylePng).resize(768,1152).png().toBuffer(),rejected:null,quarantined:null,evidence:evidence("authored-return"),unknownReason:null}));
    const worker=w.process({render});
    const h={...hide,mask:maskForHide(hide),placement:{depth:"middle" as const,standingHeightPx:400,support:"Knees supported on the beach sand",lighting:"Soft local daylight matching nearby children",occlusion:"Own hands visible above the sand model",comparators:"Children playing at the same ground depth"},returnRect:{left:30,top:180,width:450,height:560}};
    const options={contentVersion:12,hide:h,authoredSource:{sha256:"a".repeat(64),...BOARD},referenceMode:LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE,paintRecipe:"scene-integration-v4"};
    expect(await attempt(worker.deps,options)).toMatchObject({accepted:true,compositionVersion:"bounded-return/v4-authored-source-boundaries"});
    expect(await attempt(worker.deps,options)).toMatchObject({accepted:true,replayed:true});
    expect(await attempt(worker.deps,{...options,hide:{...h,returnRect:{...h.returnRect,left:40,width:440}}})).toMatchObject({refusedBecause:"stopped"});
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("opts into a separate neutral recipe without replaying or rewriting the old curl-biased purchase", async () => {
    const b = localPatchBoardsForVersion(12)[0]!, h = { ...b.hides[0]!, wardrobe: "A neutral navy cotton jacket, child trousers and secure winter boots." };
    const w = world();
    const render = vi.fn(async (input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({ png: await sharp(input.stylePng).resize(768, 1152).png().toBuffer(), rejected: null, quarantined: null, evidence: evidence("neutral-recipe-receipt"), unknownReason: null }));
    const worker = w.process({ render });
    const input = { worldId: "synthetic-reference-neutral", board: b, hide: h,
      composedPng: await sharp({ create: { width: 3840, height: 2160, channels: 3, background: "#ccbbaa" } }).png().toBuffer(),
      identityPng: await small(), judgeIdentityPng: await small(), contentVersion: 12,
      referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, ageYears: 8, attempt: 1, apiKey: "synthetic" };
    const old = await renderLocalPatchHide(worker.deps, { ...input, paintRecipe: "scene-integration-v3" });
    expect(old.promptVersion).toBe("local-patch-prompt/v14-scene-integration");
    expect(render.mock.calls[0]![0].prompt).toContain("Keep the reference curl silhouette");
    const conflict = await renderLocalPatchHide(worker.deps, { ...input, paintRecipe: "scene-integration-v4" });
    expect(conflict.refusedBecause).toBe("stopped");
    expect(render).toHaveBeenCalledTimes(1);
    const fresh = await renderLocalPatchHide(worker.deps, { ...input, attempt: 2, paintRecipe: "scene-integration-v4" });
    expect(fresh.promptVersion).toBe(LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION);
    const prompt = render.mock.calls[1]![0].prompt;
    expect(prompt).toContain("Straight hair stays straight, short hair stays short");
    expect(prompt).not.toContain("Keep the reference curl silhouette");
    expect(prompt).not.toContain("curls form broad dark locks");
    expect(prompt).toContain("ACTUAL hairline, part, length, natural colour and texture");
  });

  it("sends the authored hide outfit and fences a changed outfit from its retained paid receipt", async () => {
    const b = localPatchBoardsForVersion(12)[0]!;
    const h = { ...b.hides[0]!, wardrobe: "A muted rust child cardigan with navy trousers and brown sneakers, only for this appearance." };
    const w = world();
    const render = vi.fn(async (_input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({ png: await sharp(_input.stylePng).resize(768, 1152).png().toBuffer(), rejected: null, quarantined: null, evidence: evidence("hide-wardrobe-receipt"), unknownReason: null }));
    const worker = w.process({ render });
    const input = { worldId: "synthetic-hide-wardrobe", board: b, hide: h,
      composedPng: await sharp({ create: { width: 3840, height: 2160, channels: 3, background: "#ccbbaa" } }).png().toBuffer(),
      identityPng: await small(), judgeIdentityPng: await small(), contentVersion: 12,
      paintRecipe: "scene-integration-v3" as const, referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE,
      ageYears: 8, attempt: 1, apiKey: "synthetic" };
    expect((await renderLocalPatchHide(worker.deps, input)).accepted).toBe(true);
    const bought = render.mock.calls[0]![0];
    expect(bought.prompt).toContain(h.wardrobe);
    expect(bought.prompt).not.toContain(b.wardrobe);
    expect(bought.prompt).toMatch(/BODY AGE CONTRACT:\s*8 years/);
    const changed = await renderLocalPatchHide(worker.deps, { ...input, hide: { ...h, wardrobe: "A muted teal child blouse with beige trousers and dark sneakers, only for this appearance." } });
    expect(changed.refusedBecause).toBe("stopped");
    expect(changed.stoppedReason).toMatch(/different operation/);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("asks the chosen v16 question for two synthetic identities, straight-short and curly, without replaying a v15 purchase", async () => {
    const b = localPatchBoardsForVersion(12).find(board => board.hides.some(h => h.id === "greatwall-v12-1"))!, h = b.hides.find(x => x.id === "greatwall-v12-1")!;
    const w = world();
    const render = vi.fn(async (input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({ png: await sharp(input.stylePng).resize(768, 1152).png().toBuffer(), rejected: null, quarantined: null, evidence: evidence(`v16-${input.requestKey}`), unknownReason: null }));
    const worker = w.process({ render });
    // Two synthetic references: only the image differs; no hair type is in the words.
    const straightShort = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 230, g: 205, b: 150, alpha: 255 } } }).png().toBuffer();
    const curlyLong = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 40, g: 28, b: 22, alpha: 255 } } }).png().toBuffer();
    const input = { worldId: "synthetic-age-body", board: b, hide: h,
      composedPng: await sharp({ create: { width: 3840, height: 2160, channels: 3, background: "#ccbbaa" } }).png().toBuffer(),
      judgeIdentityPng: await small(), contentVersion: 12, referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, ageYears: 5, apiKey: "synthetic" };
    const v15 = await renderLocalPatchHide(worker.deps, { ...input, identityPng: straightShort, attempt: 1, paintRecipe: "scene-integration-v4" });
    expect(v15.promptVersion).toBe(LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION);
    // A v15 row's stored question is never answered with v16 words.
    const conflict = await renderLocalPatchHide(worker.deps, { ...input, identityPng: straightShort, attempt: 1, paintRecipe: "scene-integration-v5" });
    expect(conflict.refusedBecause).toBe("stopped");
    await expect(renderLocalPatchHide(worker.deps, { ...input, identityPng: straightShort, attempt: 2, paintRecipe: "scene-integration-v5",
      expectedPromptVersion: LOCAL_PATCH_REFERENCE_NEUTRAL_PROMPT_VERSION })).rejects.toThrow("prompt provenance conflict");
    const straight = await renderLocalPatchHide(worker.deps, { ...input, identityPng: straightShort, attempt: 2, paintRecipe: "scene-integration-v5", expectedPromptVersion: LOCAL_PATCH_AGE_BODY_PROMPT_VERSION });
    const curly = await renderLocalPatchHide(w.process({ render }).deps, { ...input, worldId: "synthetic-age-body-2", identityPng: curlyLong, attempt: 2, paintRecipe: "scene-integration-v5" });
    expect([straight.promptVersion, curly.promptVersion]).toEqual([LOCAL_PATCH_AGE_BODY_PROMPT_VERSION, LOCAL_PATCH_AGE_BODY_PROMPT_VERSION]);
    const [first, second] = [render.mock.calls[1]![0], render.mock.calls[2]![0]];
    expect(first.prompt).toBe(second.prompt);
    expect(first.identityPng.equals(second.identityPng)).toBe(false);
    expect(first.prompt).toContain(AGE_BODY_CONTRACT); expect(first.prompt).toMatch(/BODY AGE CONTRACT: 5 years/);
    expect(first.prompt).toContain("The new child's hands hold the same sticks"); expect(first.prompt).not.toContain("His hands");
    expect(first.prompt).toContain("Straight hair stays straight, short hair stays short"); expect(first.prompt).not.toMatch(/dark curls|dark locks|curl silhouette/);
    expect(render.mock.calls[0]![0].prompt).not.toContain(AGE_BODY_CONTRACT);
    expect(render).toHaveBeenCalledTimes(3);
  });

  it.each(["scene-integration-v3", "scene-integration-v4", "scene-integration-v5"] as const)("surface repair %s respects pinned hair directions and refuses a swapped source before repurchasing", async (paintRecipe) => {
    const w = world(), source = await sharp({ create: { width: 512, height: 768, channels: 3, background: "#445566" } }).png().toBuffer();
    const b = localPatchBoardsForVersion(12)[0]!, h = b.hides[0]!;
    const composed = await sharp({ create: { width: 3840, height: 2160, channels: 3, background: "#ccbbaa" } }).png().toBuffer();
    const decision: SelfRepairDecision = { action: "restyle-retained", cause: "paint-style", explanation: "Retained figure is complete; only its surface is photographic.",
      sourceKey: `${h.id}:${h.pose}:render:2`, returnWindow: { left: 20, top: 20, width: 470, height: 730 },
      protectedCore: { left: 100, top: 160, width: 200, height: 400 }, faceRect: { left: 140, top: 180, width: 80, height: 90 } };
    // Captured and checked outside the provider stub: a failed expectation inside
    // it is treated as a provider failure and would not fail this test.
    const sent: { prompt: string; style: Buffer }[] = [];
    const render = vi.fn(async (input: Parameters<LocalPatchRenderDeps["render"]>[0]) => {
      sent.push({ prompt: input.prompt, style: await sharp(input.stylePng).raw().toBuffer() });
      return { png: source, rejected: null, quarantined: null, evidence: evidence("restyle-receipt"), unknownReason: null };
    });
    const worker = w.process({ render });
    const input = { worldId: "retained-style-test", board: b, hide: h, composedPng: composed, identityPng: await small(), judgeIdentityPng: await small(),
      contentVersion: 12, paintRecipe, referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, ageYears: 8, attempt: 2, apiKey: "synthetic",
      selfRepair: { cycle: 1, decision }, restyleSourcePng: source };
    await renderLocalPatchHide(worker.deps, input);
    await renderLocalPatchHide(worker.deps, input);
    expect(render).toHaveBeenCalledTimes(1);
    const [{ prompt, style }] = sent as [typeof sent[number]];
    expect(style).toEqual(await sharp(source).raw().toBuffer());
    expect(prompt).toContain("Edit the EXISTING target child");
    expect(prompt).not.toContain("adding exactly ONE");
    if (paintRecipe !== "scene-integration-v3") {
      expect(prompt).not.toMatch(/dark curls|dark locks|Group curls/);
      expect(prompt).toContain("reference's actual colour and texture");
    } else expect(prompt).toContain("large grouped dark curls");
    const changed = await sharp(source).modulate({ brightness: 1.1 }).png().toBuffer();
    expect((await renderLocalPatchHide(worker.deps, { ...input, restyleSourcePng: changed })).accepted).toBe(false);
    expect(render).toHaveBeenCalledTimes(1);
    await expect(renderLocalPatchHide(worker.deps, { ...input, contentVersion: 11 })).rejects.toThrow("v12 diagnosis");
  });
  it("rejects a recipe mismatch without reserving budget or calling providers", async () => {
    const w = world(), worker = w.process();
    await expect(attempt(worker.deps, { expectedPromptVersion: LOCAL_PATCH_AGE_PROMPT_VERSION })).rejects.toThrow("prompt provenance conflict");
    expect(w.rows.size).toBe(0); expect(w.retained.size).toBe(0);
    expect(worker.dispatched).toEqual([]);
  });
  it("binds board-paint wording to a distinct receipt and will not reinterpret a retained historical purchase", async () => {
    const w = world(), p = w.process();
    await attempt(p.deps);
    const before = p.dispatched.length;
    const refused = await attempt(p.deps, { paintRecipe: "board-paint-v1" });
    expect(refused.refusedBecause).toBe("stopped");
    expect(p.dispatched).toHaveLength(before);
    const fresh = world(), calls: string[] = [];
    const renderer = fresh.process({ render: async ({ prompt }) => {
      calls.push(prompt); return { png: await patchPng(), rejected: null, quarantined: null, evidence: evidence("new-paint"), unknownReason: null };
    } });
    const rendered = await attempt(renderer.deps, { paintRecipe: "board-paint-v1" });
    expect(rendered.promptVersion).toBe(LOCAL_PATCH_BOARD_PAINT_PROMPT_VERSION);
    expect(calls[0]).toContain("PAINT AUTHORITY");
    await attempt(renderer.deps, { paintRecipe: "board-paint-v1" });
    expect(calls).toHaveLength(1);
  });
  it("v9 cannot reserve with legacy competing references, or borrow its new reference mode into v8", async () => {
    const w = world(), p = w.process(), image = await small();
    await expect(attempt(p.deps, { contentVersion: 9, canonicalIdentityPng: image, boardPeoplePng: image })).rejects.toThrow(/portrait-only/);
    await expect(attempt(p.deps, { contentVersion: 9, referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, boardPeoplePng: image })).rejects.toThrow(/portrait-only/);
    await expect(attempt(p.deps, { contentVersion: 8, referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE })).rejects.toThrow(/legacy/);
    expect(w.rows.size).toBe(0); expect(p.dispatched).toEqual([]);
  });

  it("does not reinterpret an old v9 four-reference purchase; only the explicit next attempt buys the two-reference recipe", async () => {
    const w = world(), selectedBoard = localPatchBoardsForVersion(9)[0]!, selectedHide = selectedBoard.hides[0]!, crop = cropOf(selectedHide);
    const composedPng = await boardPng(), stylePng = await sharp(composedPng).extract(crop).png().toBuffer();
    const identityPng = await small(), maskPng = await poseMask(selectedHide), worldId = "game-1:local-patch";
    const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    // Captured from the actual v10 prompt before this recipe changed, for this
    // exact authored Sydney placement, age five and the four-reference inputs.
    const priorPromptSha = "f1d5545823e16ba98f8456380a659a47f12b0e711e96d5a32372a7f8eb8b2fa2";
    const previousFingerprint = digest(Buffer.from(JSON.stringify({
      version: "local-patch-prompt/v10-canonical-age", hide: selectedHide.id, pose: selectedHide.pose, crop,
      prompt: priorPromptSha, style: digest(stylePng), identity: digest(identityPng), mask: digest(maskPng),
      boardPeople: digest(identityPng), canonicalIdentity: digest(identityPng), composition: "bounded-return/v1",
      policy: "p".repeat(64), retained: "local-patch-render/v1",
    })));
    const key = `${selectedHide.id}:${selectedHide.pose}:render:1`, seed = w.process().deps;
    const bytes = Buffer.from(JSON.stringify({ version: "local-patch-render/v1", bytesBase64: stylePng.toString("base64"), rejected: null }));
    await seed.ledger.reserve(worldId, { requestKey: key, scope: "image", operationFingerprint: previousFingerprint, reserveMicroUsd: LOCAL_PATCH_RESERVE.renderMicroUsd });
    await seed.store.put(worldId, key, { version: RETAINED_PURCHASE_VERSION, worldId, requestKey: key, scope: "image",
      operationFingerprint: previousFingerprint, payloadSha256: retainedPayloadDigest(bytes), bytes, evidence: evidence("old-paid-v9"), unknownReason: null });
    await seed.ledger.settle(worldId, key, evidence("old-paid-v9"));
    const oldRow = structuredClone(w.rows.get(w.at(worldId, key))), oldRetained = w.retained.get(w.at(worldId, key));
    const render = vi.fn(async (input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({ png: input.stylePng, rejected: null, quarantined: null,
      evidence: evidence("new-two-reference"), unknownReason: null }));
    const refs = { contentVersion: 9, board: selectedBoard, hide: selectedHide, composedPng, identityPng, ageYears: 5,
      referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE };
    const p = w.process({ render });
    expect((await attempt(p.deps, refs)).refusedBecause).toBe("stopped");
    expect(render).not.toHaveBeenCalled();
    expect(w.rows.get(w.at(worldId, key))).toEqual(oldRow);
    expect(w.retained.get(w.at(worldId, key))).toBe(oldRetained);
    const result = await attempt(p.deps, { ...refs, attempt: 2 });
    expect(result).toMatchObject({ accepted: true, verdict: null, judgeCents: 0, promptVersion: LOCAL_PATCH_AGE_PROMPT_VERSION });
    expect(render).toHaveBeenCalledTimes(1);
    const sent = render.mock.calls[0]![0];
    expect(sent.referenceMode).toBe(LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE);
    expect(sent.canonicalIdentityPng).toBeUndefined(); expect(sent.boardPeoplePng).toBeUndefined();
    expect(sent.identityPng.equals(identityPng)).toBe(true);
    expect(sent.prompt).not.toMatch(/Image [34]/);
    const nextKey = `${selectedHide.id}:${selectedHide.pose}:render:2`;
    expect(w.rows.get(w.at(worldId, nextKey))?.operationFingerprint).toBe(digest(Buffer.from(JSON.stringify({
      version: LOCAL_PATCH_AGE_PROMPT_VERSION, hide: selectedHide.id, pose: selectedHide.pose, crop,
      prompt: digest(Buffer.from(sent.prompt)), style: digest(stylePng), identity: digest(identityPng), mask: digest(maskPng),
      referenceMode: LOCAL_PATCH_PORTRAIT_ONLY_REFERENCE_MODE, composition: "bounded-return/v1",
      policy: "p".repeat(64), retained: "local-patch-render/v1",
    }))));
    const replay = await attempt(w.process({ render }).deps, { ...refs, attempt: 2 });
    expect(replay.replayed).toBe(true); expect(render).toHaveBeenCalledTimes(1);
    expect(replay.shippingPng!.equals(result.shippingPng!)).toBe(true);
    expect(w.rows.size).toBe(2);
  });

  it("freely re-evaluates a retained v8 one-pixel boundary under its exact existing paid fingerprint, without claiming visual approval", async () => {
    const w = world(), strictBoard = localPatchBoardsForVersion(8)[0]!, strictHide = strictBoard.hides[0]!, crop = cropOf(strictHide);
    const width = crop.width + 1, height = crop.height, bytes = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, tone = Math.round(128 + 45 * Math.sin(x / 3) + 35 * Math.sin(y / 4));
      bytes[i] = tone; bytes[i + 1] = tone; bytes[i + 2] = tone; bytes[i + 3] = 255;
    }
    const texture = await sharp(bytes, { raw: { width, height, channels: 4 } }).png().toBuffer();
    const composed = await sharp(await boardPng()).composite([{ input: texture, left: crop.left, top: crop.top }]).png().toBuffer();
    const stylePng = await sharp(composed).extract(crop).png().toBuffer();
    const shifted = await sharp(composed).extract({ ...crop, left: crop.left + 1 }).png().toBuffer();
    const identityPng = await small(), boardPeoplePng = await small(), canonicalIdentityPng = await small(), maskPng = await poseMask(strictHide);
    const prompt = localPatchPrompt({ ground: strictBoard.ground, pose: strictHide.pose, ageYears: 8, boardPeopleReference: true,
      wardrobe: strictBoard.wardrobe, placement: strictHide.placement, mask: maskForHide(strictHide), contentVersion: 8 });
    const digest = (value: Buffer) => createHash("sha256").update(value).digest("hex");
    // The deployed pre-tolerance operation, computed independently. Post-render
    // qualification must not change this paid request or ask for a second image.
    const historicalFingerprint = digest(Buffer.from(JSON.stringify({
      version: "local-patch-prompt/v9-canonical-face", hide: strictHide.id, pose: strictHide.pose, crop,
      prompt: digest(Buffer.from(prompt)), style: digest(stylePng), identity: digest(identityPng), mask: digest(maskPng),
      boardPeople: digest(boardPeoplePng), canonicalIdentity: digest(canonicalIdentityPng), composition: "bounded-return/v1",
      policy: "p".repeat(64), retained: "local-patch-render/v1",
    })));
    const worldId = "game-1:local-patch", requestKey = `${strictHide.id}:${strictHide.pose}:render:1`;
    const payload = Buffer.from(JSON.stringify({ version: "local-patch-render/v1", bytesBase64: shifted.toString("base64"), rejected: null }));
    const seed = w.process().deps;
    await seed.ledger.reserve(worldId, { requestKey, scope: "image", operationFingerprint: historicalFingerprint, reserveMicroUsd: LOCAL_PATCH_RESERVE.renderMicroUsd });
    await seed.store.put(worldId, requestKey, { version: RETAINED_PURCHASE_VERSION, worldId, requestKey, scope: "image", operationFingerprint: historicalFingerprint,
      payloadSha256: retainedPayloadDigest(payload), evidence: evidence("retained-before-tolerance"), unknownReason: null, bytes: payload });
    expect(w.rows.get(w.at(worldId, requestKey))?.state).toBe("pending"); // Crash before settlement, not a fresh operation.
    const next = w.process(), refs = { contentVersion: 8, board: strictBoard, hide: strictHide, composedPng: composed, identityPng, boardPeoplePng, canonicalIdentityPng };
    const result = await attempt(next.deps, refs);
    expect(result).toMatchObject({ accepted: true, compositionPermission: "one-pixel-per-axis-tolerance", seam: { verdict: "misaligned", shift: { dx: -1, dy: 0 } },
      verdict: null, judgeCents: 0, renderCents: 4.88, replayed: true, costUnknown: false });
    expect(next.dispatched).toEqual([]);
    expect(w.rows.size).toBe(1); expect(w.rows.get(w.at(worldId, requestKey))?.state).toBe("settled");
    const fresh = w.process(), replay = await attempt(fresh.deps, refs);
    expect(fresh.dispatched).toEqual([]);
    expect(replay.shippingPng!.equals(result.shippingPng!)).toBe(true);
    expect(replay.compositionPermission).toBe("one-pixel-per-axis-tolerance");
  });

  it("v8 rejects a broken seam after keeping its billed image, without a judge or a duplicate purchase", async () => {
    const w = world(), p = w.process();
    const strictBoard = localPatchBoardsForVersion(8)[0]!;
    const refs = { contentVersion: 8, board: strictBoard, hide: strictBoard.hides[0]!, canonicalIdentityPng: await small(), boardPeoplePng: await small() };
    const first = await attempt(p.deps, refs);
    expect(first).toMatchObject({ accepted: false, refusedBecause: "render", costUnknown: false, judgeCents: 0 });
    expect(first.renderFault).toMatch(/^quality-seam:/);
    expect(first.shippingPng).toBeInstanceOf(Buffer);
    expect(first.judgedSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(p.dispatched).toHaveLength(1);
    const resumed = w.process();
    const replay = await attempt(resumed.deps, refs);
    expect(replay.renderFault).toBe(first.renderFault);
    expect(replay.shippingPng!.equals(first.shippingPng!)).toBe(true);
    expect(resumed.dispatched).toEqual([]);
  });

  it("v8 refuses missing canonical references before reserving or buying", async () => {
    const w = world(), p = w.process();
    await expect(attempt(p.deps, { contentVersion: 8 })).rejects.toThrow(/canonical identity/);
    expect(w.rows.size).toBe(0);
    expect(p.dispatched).toEqual([]);
  });

  it("v8 sends all references, preserves the rest of the board, and fingerprints the full sheet", async () => {
    const w = world();
    const render = vi.fn(async (input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({
      png: input.stylePng, rejected: null, quarantined: null, evidence: evidence("canonical"), unknownReason: null,
    }));
    const p = w.process({ render });
    const strictBoard = localPatchBoardsForVersion(8)[0]!;
    const refs = { contentVersion: 8, board: strictBoard, hide: strictBoard.hides[0]!, canonicalIdentityPng: await small(), boardPeoplePng: await small() };
    expect((await attempt(p.deps, refs)).accepted).toBe(true);
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ canonicalIdentityPng: refs.canonicalIdentityPng }));
    expect(render.mock.calls[0]![0].prompt).toContain("canonical");
    const changed = await sharp({ create: { width: 64, height: 64, channels: 4, background: "#445566" } }).png().toBuffer();
    const resumed = w.process({ render });
    expect((await attempt(resumed.deps, { ...refs, canonicalIdentityPng: changed })).refusedBecause).toBe("stopped");
    expect(render).toHaveBeenCalledTimes(1);
  });
  it("cannot replay a MEDIUM purchase as LOW under the same v7 hide key", async () => {
    const w = world();
    const medium = w.process({ renderPolicySha256: localPatchRenderPolicySha256(localPatchImagePolicyForVersion(6)) });
    expect((await attempt(medium.deps, { contentVersion: 7 })).accepted).toBe(true);
    const low = w.process({ renderPolicySha256: localPatchRenderPolicySha256(localPatchImagePolicyForVersion(7)) });
    const changed = await attempt(low.deps, { contentVersion: 7 });
    expect(changed.accepted).toBe(false);
    expect(changed.refusedBecause).toBe("stopped");
    expect(low.dispatched).toEqual([]);
    const unchanged = w.process({ renderPolicySha256: localPatchRenderPolicySha256(localPatchImagePolicyForVersion(6)) });
    expect((await attempt(unchanged.deps, { contentVersion: 7 })).accepted).toBe(true);
    expect(unchanged.dispatched).toEqual([]);
  });

  it("keeps a v7 render for grouped review, without a per-hide judge purchase or invented approval", async () => {
    const w = world(), judge = vi.fn(async () => { throw new Error("Per-hide judging must not run in v7"); }), p = w.process({ judge });
    const result = await attempt(p.deps, { contentVersion: 7 });
    expect(result.accepted).toBe(true);
    expect(result.promptVersion).toBe(LOCAL_PATCH_FIVE_PROMPT_VERSION);
    expect(result.verdict).toBeNull();
    expect(result.judgeCents).toBe(0);
    expect(judge).not.toHaveBeenCalled();
    expect(result.shippingPng).not.toBeNull();
    expect(result.composedPng).not.toBeNull();
    const next = w.process();
    const replay = await attempt(next.deps, { contentVersion: 7 });
    expect(replay.verdict).toEqual(result.verdict);
    expect(replay.accepted).toBe(true);
    expect(next.dispatched).toEqual([]);
  });

  it("sends the pinned v7 outfit, depth and custom editable window in the v8 purchase", async () => {
    const contextualBoard = localPatchBoardsForVersion(7)[0]!;
    const contextualHide = contextualBoard.hides[4]!;
    const render = vi.fn(async (_input: Parameters<LocalPatchRenderDeps["render"]>[0]) => ({ png: await patchPng(), rejected: null, quarantined: null, evidence: evidence("contextual"), unknownReason: null }));
    const result = await attempt(world().process({ render }).deps, { contentVersion: 7, board: contextualBoard, hide: contextualHide, boardPeoplePng: await small() });
    expect(result.accepted).toBe(true); expect(result.promptVersion).toBe(LOCAL_PATCH_FIVE_PROMPT_VERSION);
    const input = render.mock.calls[0]![0];
    expect(input.prompt).toContain(contextualBoard.wardrobe);
    expect(input.prompt).toContain(contextualHide.placement!.lighting);
    expect(input.prompt).toContain(`left=${contextualHide.mask!.left}`);
    expect(input.maskPng.equals(await poseMask(contextualHide))).toBe(true);
  });

  it("does not treat an unpriced v7 render as advisory visual criticism", async () => {
    const unknown = world().process({ render: async () => ({ png: await patchPng(), rejected: null, quarantined: null, evidence: null, unknownReason: "usage unavailable" }) });
    expect(await attempt(unknown.deps, { contentVersion: 7 })).toMatchObject({ accepted: false, refusedBecause: "stopped", costUnknown: true });
  });
  it("pins same-board style people in the actual purchase and refuses replay against changed people", async () => {
    const w = world(), people = await small();
    const render = vi.fn(async () => ({ png: await patchPng(), rejected: null, quarantined: null, evidence: evidence("req-render"), unknownReason: null }));
    const p = w.process({ render });
    const result = await attempt(p.deps, { boardPeoplePng: people });
    expect(result.accepted).toBe(true);
    expect(result.promptVersion).toBe("local-patch-prompt/v7-board-drawn");
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ boardPeoplePng: people, prompt: expect.stringContaining("Image 3 shows ORIGINAL drawn faces") }));
    const replay = w.process();
    expect((await attempt(replay.deps, { boardPeoplePng: people })).accepted).toBe(true);
    expect(replay.dispatched).toEqual([]);
    const changed = await sharp({ create: { width: 64, height: 64, channels: 4, background: "#204050" } }).png().toBuffer();
    expect((await attempt(replay.deps, { boardPeoplePng: changed })).refusedBecause).toBe("stopped");
    expect(replay.dispatched).toEqual([]);
  });

  it.each([6_000, 20_000])("dispatches after %i ms preparation within a real 270-second route window", async preparationMs => {
    const start = Date.now();
    let now = start + preparationMs;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const w = world();
      const timeouts: number[] = [];
      const p = w.process({
        render: async input => {
          timeouts.push(input.timeoutMs!);
          now += 50_000;
          return { png: await patchPng(), rejected: null, quarantined: null, evidence: evidence("render"), unknownReason: null };
        },
        judge: async input => { timeouts.push(input.timeoutMs!); return reply(); },
      });
      const result = await attempt(p.deps, { deadlineAt: start + 270_000 });
      expect(result.accepted).toBe(true);
      expect(timeouts).toEqual([245_000 - preparationMs, 195_000 - preparationMs]);
      expect([...w.rows.values()].map(row => row.state)).toEqual(["settled", "settled"]);
      const replay = w.process();
      expect((await attempt(replay.deps, { deadlineAt: start + 270_000 })).accepted).toBe(true);
      expect(replay.dispatched).toEqual([]);
    } finally { clock.mockRestore(); }
  });

  it("retains the render and defers only the judge when less than its useful window remains", async () => {
    const start = Date.now();
    let now = start + 20_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const w = world();
      const first = w.process({ render: async () => {
        now = start + 200_000;
        return { png: await patchPng(), rejected: null, quarantined: null, evidence: evidence("render"), unknownReason: null };
      } });
      const result = await attempt(first.deps, { deadlineAt: start + 270_000 });
      expect(result.refusedBecause).toBe("stopped");
      expect(result.needsOperator).toBe(false);
      expect(w.rows.size).toBe(1);
      expect(first.dispatched).toEqual([]);
      const replay = w.process();
      expect((await attempt(replay.deps, { deadlineAt: now + 270_000 })).accepted).toBe(true);
      expect(replay.dispatched).toEqual(["judge"]);
    } finally { clock.mockRestore(); }
  });

  it("cuts the mask the pose asks for, in the place the pose asks for", async () => {
    // The right number of clear pixels in the wrong place is a mask pointing the
    // painter somewhere else entirely, so every pixel is checked against the box.
    for (const pose of Object.keys(POSE_MASK) as (keyof typeof POSE_MASK)[]) {
      const mask = await poseMask({ ...hide, pose });
      const box = maskInCrop(pose);
      const { data, info } = await sharp(mask).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let misplaced = 0;
      for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
        const clear = data[(y * info.width + x) * info.channels + 3]! === 0;
        const inside = x >= box.left && x < box.left + box.width && y >= box.top && y < box.top + box.height;
        if (inside !== clear) misplaced++;
      }
      expect(misplaced, pose).toBe(0);
      expect(box.top + box.height).toBe(maskInCrop("standing").top + maskInCrop("standing").height);
    }
  }, 30_000);

  it("hands the painter that exact mask, not one built somewhere else", async () => {
    const w = world();
    let sent: Buffer | null = null;
    const p = w.process({ render: async ({ maskPng }) => { sent = maskPng; return { png: await patchPng(), rejected: null, quarantined: null, evidence: evidence("r"), unknownReason: null }; } });
    await attempt(p.deps);
    expect(Buffer.compare(sent!, await poseMask(hide))).toBe(0);
  });

  it("buys the render and the judgement through the same ledger", async () => {
    // The scripts budgeted the render and left the judgement outside, so a
    // ledger read 29.60c for a round that had cost 38.85c. Both are purchases.
    const w = world();
    const result = await attempt(w.process().deps);
    expect(result.accepted).toBe(true);
    const keys = [...w.rows.keys()].map(k => k.split(" ")[1]);
    expect(keys).toEqual(["sydney-2:kneeling:render:1", "sydney-2:kneeling:judge:1"]);
    expect([...w.rows.values()].every(r => r.state === "settled")).toBe(true);
    expect(w.rows.get(w.at("game-1:local-patch", "sydney-2:kneeling:judge:1")))
      .toMatchObject({ scope: "judge", reserveMicroUsd: LOCAL_PATCH_RESERVE.judgeMicroUsd });
    expect(result.renderCents).toBeCloseTo(4.88);
    expect(result.judgeCents).toBeGreaterThan(0);
  });

  it("keeps the bytes of both purchases, refusals included", async () => {
    const w = world();
    const refused = reply(answer({ pictureWhole: "fail", verdict: "fail", faults: [{ check: "pictureWhole", where: "a hard edge down the sand" }] }));
    const result = await attempt(w.process({}, refused).deps);
    expect(result).toMatchObject({ accepted: false, refusedBecause: "judge" });
    expect(result.composedPng).toBeNull();
    expect([...w.retained.keys()].map(k => k.split(" ")[1]))
      .toEqual(["sydney-2:kneeling:render:1", "sydney-2:kneeling:judge:1"]);
  });

  it("re-derives a replayed judgement instead of trusting a stored verdict", async () => {
    // The rules have been corrected more than once. Re-deriving is how those
    // corrections reach answers that were already paid for, without paying again.
    const w = world();
    const first = await attempt(w.process().deps);
    expect(first.accepted).toBe(true);

    const second = w.process();
    const replayed = await attempt(second.deps);
    expect(second.dispatched).toEqual([]);
    expect(replayed.replayed).toBe(true);
    expect(replayed.accepted).toBe(true);
    expect(replayed.judgedSha256).toBe(first.judgedSha256);
  });

  it("stops rather than guessing when a purchase cannot go ahead", async () => {
    // A reservation under this key that belongs to different inputs is not a
    // statement about the picture, and must not be answered with one.
    const w = world();
    w.rows.set(w.at("game-1:local-patch", "sydney-2:kneeling:render:1"), {
      requestKey: "sydney-2:kneeling:render:1", scope: "image", operationFingerprint: "z".repeat(64),
      reserveMicroUsd: 1, origin: "reserved", state: "pending", unknownReasons: [], conflicts: [],
    } as unknown as WorldBudgetRequest);
    const p = w.process();
    const result = await attempt(p.deps);
    expect(p.dispatched).toEqual([]);
    expect(result).toMatchObject({ accepted: false, refusedBecause: "stopped" });
    expect(result.stoppedReason).toMatch(/different operation/);
  });

  it("settles the judgement with a bill the real ledger will accept", async () => {
    // Every judge receipt used to go out with no cost basis, hidden behind an
    // `as unknown as` cast. The real ledger refuses that, so the hide stopped
    // dead after both providers had already answered - and the tests missed it
    // because their fake ledger accepted anything.
    const w = world();
    const result = await attempt(w.process().deps);
    expect(result.accepted).toBe(true);
    const judgeRow = w.rows.get(w.at("game-1:local-patch", "sydney-2:kneeling:judge:1")) as Extract<WorldBudgetRequest, { state: "settled" }>;
    expect(judgeRow.state).toBe("settled");
    // Computed from a rate card, so it is recorded as an estimate rather than
    // presented as the provider's own invoice.
    expect(judgeRow.evidence.costBasis).toBe("conservative-upper-estimate");
    expect(judgeRow.evidence.providerRequestId).toBe("req-judge");
  });

  it("keeps a judgement whose charge cannot be stated, and does not call it free", async () => {
    // No usage, an unpriced model, or no receipt: the answer was paid for and
    // the amount is unknown. Settling a computed zero would read as free.
    for (const [name, over] of [
      ["no usage", { usage: null }],
      ["a model with no rate", { model: "gpt-5.6-sol-experimental" }],
      ["no receipt", { requestId: null }],
    ] as const) {
      const w = world();
      const result = await attempt(w.process({}, { ...reply(), ...over }).deps);
      expect(result.refusedBecause, name).toBe("stopped");
      expect(result.costUnknown, name).toBe(true);
      const row = w.rows.get(w.at("game-1:local-patch", "sydney-2:kneeling:judge:1"));
      expect(row?.state, name).toBe("unknown");
      // The reply is kept: it was paid for, and somebody has to be able to look.
      expect(w.retained.has(w.at("game-1:local-patch", "sydney-2:kneeling:judge:1")), name).toBe(true);
      // And a restart does not buy it again.
      const again = w.process();
      const second = await attempt(again.deps);
      expect(again.dispatched, name).toEqual([]);
      expect(second.refusedBecause, name).toBe("stopped");
    }
  }, 30_000);

  it("will not read a render kept in the older shape as a bad picture", async () => {
    // The renderer retained the raw PNG and now retains an envelope. A record
    // written in the old shape lands under the SAME key, and reading it with the
    // new parser would call a good paid picture unreadable.
    //
    // So the shape is part of the fingerprint. This computes the fingerprint the
    // old code would have produced - the same inputs, without the retained shape
    // in them - and proves a record under it is refused as somebody else's
    // operation, before any parser sees it. Take the field out of the
    // implementation and the two fingerprints match and this fails.
    const w = world();
    const key = "sydney-2:kneeling:render:1";
    const crop = cropOf(hide);
    const composed = await boardPng();
    const stylePng = await sharp(composed, { limitInputPixels: 8_294_400 }).extract(crop).png().toBuffer();
    const maskPng = await poseMask(hide);
    const identityPng = await small();
    const prompt = localPatchPrompt({ ground: board.ground, pose: hide.pose, ageYears: 8 });
    const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    const before = createHash("sha256").update(JSON.stringify({
      version: LOCAL_PATCH_PROMPT_VERSION, hide: hide.id, pose: hide.pose, crop,
      prompt: digest(Buffer.from(prompt)), style: digest(stylePng), identity: digest(identityPng), mask: digest(maskPng),
      policy: "p".repeat(64),
    })).digest("hex");

    // Exactly what the old code left behind: raw PNG bytes, under that fingerprint.
    const png = await patchPng();
    const seed = w.process().deps;
    await seed.ledger.reserve("game-1:local-patch", { requestKey: key, scope: "image", operationFingerprint: before, reserveMicroUsd: LOCAL_PATCH_RESERVE.renderMicroUsd });
    await seed.store.put("game-1:local-patch", key, {
      version: RETAINED_PURCHASE_VERSION, worldId: "game-1:local-patch", requestKey: key, scope: "image",
      operationFingerprint: before, payloadSha256: retainedPayloadDigest(png),
      evidence: evidence("req-old"), unknownReason: null, bytes: png,
    });

    const now = w.process();
    const result = await attempt(now.deps);
    expect(now.dispatched, "a record nobody can interpret must not be bought over").toEqual([]);
    expect(result.refusedBecause).toBe("stopped");
    expect(result.stoppedReason).toMatch(/different operation/);
    expect(result.renderFault, "not a verdict about the picture").toBeNull();
  }, 30_000);

  it("will not replay an answer bought under different instructions", async () => {
    // Changing what the judge is ASKED is not the same as correcting how its
    // answer is read. The second stays free; the first is a new purchase.
    const w = world();
    await attempt(w.process().deps);
    const before = w.rows.get(w.at("game-1:local-patch", "sydney-2:kneeling:judge:1"))!.operationFingerprint;

    const other = await attempt(w.process().deps, { ageYears: 4 });
    expect(other.refusedBecause).toBe("stopped");
    expect(other.stoppedReason).toMatch(/different operation/);
    expect(before).toBeTruthy();
  });

  it("makes different image settings a different purchase", async () => {
    const w = world();
    await attempt(w.process().deps);
    const other = w.process({ renderPolicySha256: "q".repeat(64) });
    const result = await attempt(other.deps);
    expect(other.dispatched).toEqual([]);
    expect(result.stoppedReason).toMatch(/different operation/);
  });

  it("never accepts a picture on the strength of a reply it could not trust", async () => {
    const w = world();
    const result = await attempt(w.process({}, { ...reply(), wireFault: "wrong-model" }).deps);
    expect(result).toMatchObject({ accepted: false, refusedBecause: "wire", wireFault: "wrong-model" });
  });

  it("says the judge charge is unknown when there are no tokens to price it with", async () => {
    const w = world();
    const result = await attempt(w.process({}, { ...reply(), usage: null }).deps);
    expect(result.costUnknown).toBe(true);
    expect(result.judgeCents).toBe(0);
  });

  it("binds the verdict to the crop that would ship", async () => {
    const w = world();
    const result = await attempt(w.process().deps);
    const shipped = await sharp(result.composedPng!, { limitInputPixels: 8_294_400 })
      .extract({ left: hide.left, top: hide.top, ...LOCAL_PATCH_CROP }).png().toBuffer();
    expect(createHash("sha256").update(shipped).digest("hex")).toBe(result.judgedSha256);
  });

  it("changes the board only inside the rectangle it declared", async () => {
    const w = world();
    const result = await attempt(w.process().deps);
    const before = await boardPng(), after = result.composedPng!;
    const a = await sharp(before).raw().toBuffer({ resolveWithObject: true });
    const b = await sharp(after).raw().toBuffer({ resolveWithObject: true });
    let outside = 0;
    for (let y = 0; y < a.info.height; y += 8) for (let x = 0; x < a.info.width; x += 8) {
      if (x >= hide.left && x < hide.left + LOCAL_PATCH_CROP.width && y >= hide.top && y < hide.top + LOCAL_PATCH_CROP.height) continue;
      const i = (y * a.info.width + x) * a.info.channels;
      if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) outside++;
    }
    expect(outside).toBe(0);
  });

  it("makes a retry a different purchase, not the same one bought twice", async () => {
    const w = world();
    await attempt(w.process().deps);
    const retry = w.process();
    await attempt(retry.deps, { attempt: 2 });
    expect(retry.dispatched).toEqual(["sydney-2:kneeling:render:2", "judge"]);
    expect([...w.rows.keys()].map(k => k.split(" ")[1])).toContain("sydney-2:kneeling:render:2");
  });
});
