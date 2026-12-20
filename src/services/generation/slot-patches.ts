import sharp from "sharp";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Asset, TargetVariantAsset } from "@prisma/client";
import { confirmedWriteConflict, retryDatabaseWrite, withTransactionRetry } from "@/infra/db/retry-write-conflict";
import { throwStorageError } from "@/infra/db/private-storage-error";
import { DbStorage } from "@/infra/storage/db";
import { newId } from "@/lib/ids";
import type { SceneDefinition, Slot, Target as SceneTarget } from "@/domain/scene/schema";
import { BODY_TEMPLATES } from "../../../content/body-templates";
import type { Container } from "../container";
import { readAssetBuffer, reservePendingPhoto, settlePendingPhoto, storeAsset } from "../asset.service";
import type { JudgeRecipe, PatchJudgement, SlotPatchResponse } from "@/infra/generation/types";
import { childProblem, contractPx, matteHint, modelSpaceHeight, occlusionMode, paintMask, slotContext, expressionFor, slotPrompt, visibleGeometry, visibleFraction, PROMPT_VERSION, type PatchGeometry } from "./patch";
import { extractChild } from "./extract";
import { loadSceneArt } from "./scene-art";
import { boardComposite } from "./board-composite";
import { BOARD_JUDGE_VERSION, BOARD_CHECKS } from "@/infra/generation/board-verdict";
import { judgementForJson } from "@/infra/generation/judge";
import { MATTE_WIRE_VERSION, SLOT_WIRE_VERSION } from "@/infra/generation/openai";

/**
 * Generating the hiding spots of one world for one child.
 *
 * Each spot is its own unit of work with its own row, cost and status, because
 * a patch belongs to ONE hiding spot: regenerating "the sandcastle at spot B"
 * must not touch spot A, and QA has to be able to reject one of them.
 */

export type Variant = "A" | "B";

export interface PatchOutcome {
  sceneSlug: string;
  targetId: string;
  variant: Variant;
  status: "GENERATED" | "FAILED" | "SKIPPED";
  alreadyGenerated?: true;
  /** What this hiding spot has cost in total, across every tick. For display. */
  costCents: number;
  /**
   * What THIS call spent. Zero for a spot that was already done or is out of
   * attempts. The two are separate because the pipeline adds cost to a running
   * total every tick: handing back the lifetime figure made a spot that failed
   * repeatedly re-add its whole history each time, and a game's reported cost
   * grew without anyone spending anything.
   */
  newCostCents: number;
  attempts: number;
  durationMs: number;
  model?: string;
  error?: string;
  /** Out of attempts: a later tick must not retry this, a human has to look. */
  capped?: boolean;
  /**
   * The slice ran out of time after a paid pass. What was paid for is kept
   * (the render, or the render and its matte) and the next tick resumes from
   * it without buying it again. Not a failure and not an attempt spent.
   */
  deferred?: boolean;
}

/**
 * How many rolls one hiding spot may ever cost, across all ticks.
 *
 * Retrying is normal, but a slot the model simply cannot paint will fail
 * forever, and nothing stopped it: one spot spent thirteen rolls and a third
 * of a game's budget before this existed. Three is Guy's rule (7 September):
 * a spot that fails three times is hard from the root and is replaced, not
 * insisted on; the fourth to sixth attempts on the amazon canoe cost as much
 * as the first three and landed nowhere. A spot that hits the cap is left
 * FAILED for a human to look at, and the game goes on to the next one.
 */
export const MAX_ATTEMPTS_PER_SPOT = 3;

/**
 * Time a pass needs before it is started. The tick is one request with a hard
 * limit; a pass that cannot finish inside it is deferred with what came
 * before it kept, never started and killed. Painting has the provider's own
 * budget (150 s with retries); a matte answers in 15–60 s; the judges take
 * 15–45 s together and are not cut short.
 */
export const PASS_ONE_MIN_MS = 60_000;
export const PASS_TWO_MIN_MS = 45_000;
// 45s fast + 90s Sol (STRONG_TIMEOUT_MS) + local encoding/checkpoint allowance.
export const JUDGE_MIN_MS = 145_000;

/**
 * Above this, the board's foreground layer hides so much of the painted
 * child that nothing findable is left: no face to tap, no head for a bubble.
 */
export const HIDDEN_LIMIT = 0.85;

// The old slot provider has no request lookup. If the process dies between a
// purchase and its durable checkpoint, a fresh tick cannot assume it was free.
export const SLOT_PURCHASE_PENDING = "slot_purchase_pending_reconciliation";
export class SlotPersistenceError extends Error {
  constructor() { super(SLOT_PURCHASE_PENDING); }
}

async function retain<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) { throwStorageError(new SlotPersistenceError(), error); }
}

type SlotChange = Partial<TargetVariantAsset>;
type SlotAsset = Omit<Parameters<typeof storeAsset>[1], "id">;

/** The bytes, asset and its owner link commit together on DB storage. For
 * external storage the established pending note supplies the same key as
 * storeAsset. Upload once, outside any transaction or conflict retry. */
async function saveSlot(c: Container, row: TargetVariantAsset, change: SlotChange | {
  asset: SlotAsset; link: (id: string) => SlotChange;
}): Promise<TargetVariantAsset> {
  return retain(async () => {
    const input = "asset" in change ? change.asset : null;
    const note = input && c.storage.id !== "db"
      ? await retryDatabaseWrite(() => reservePendingPhoto(c, input.visibility, input.mimeType)) : null;
    const id = note?.id ?? (input ? newId("ast") : "");
    const data = "asset" in change ? change.link(id) : change;
    const where = { id: row.id, updatedAt: row.updatedAt, status: row.status, attempts: row.attempts, lastError: row.lastError, usageJson: row.usageJson };
    if (note && input) await c.storage.put(note.key, input.buffer, input.mimeType);
    let saved: Asset | undefined;
    let result: TargetVariantAsset | undefined;
    try {
      return await withTransactionRetry(c.db, async tx => {
        saved = result = undefined;
        if (input) {
          if (note && !await settlePendingPhoto(tx, id)) throw new SlotPersistenceError();
          const storage = note ? { ...c.storage, put: async (key: string) => {
            if (key !== note.key) throw new SlotPersistenceError();
          } } : new DbStorage(tx);
          saved = await storeAsset({ ...c, db: tx as Container["db"], storage }, { ...input, id });
        }
        result = await tx.targetVariantAsset.update({ where, data });
        return result;
      });
    } catch (error) {
      // A lost COMMIT acknowledgement is not permission to write again.
      // Only accept the exact returned row and any linked bytes on reread.
      if (!result || confirmedWriteConflict(error) || !isDeepStrictEqual(result, await c.db.targetVariantAsset.findUnique({ where: { id: row.id } }))) throw error;
      if (input && (!saved || !isDeepStrictEqual(saved, await c.db.asset.findUnique({ where: { id } }))
        || !(await c.storage.get(saved.storagePath)).equals(input.buffer))) throw error;
      return result;
    }
  });
}

// New slots bind the generated asset to the winning variant even after a
// restart. Earlier games have no stamp and keep their historical read path.
function spriteStamp(row: TargetVariantAsset, id: string, buffer: Buffer): string {
  return hash(Buffer.from(JSON.stringify([row.id, row.targetInstanceId, row.variant, row.slotId, id, hash(buffer)])));
}

export function slotOf(target: SceneTarget, variant: Variant) {
  return variant === "A" ? target.slots[0] : target.slots[1];
}

/**
 * What the judge is told a correct picture of this spot is.
 *
 * A slot with a placement recipe hands it over. One without (the seven
 * spots restored to their version-2 positions on 7 September: spices,
 * rocks, ice, canoe, roots, bench, tokyo/stall) still has a body template
 * and a mission, and those say whether she is meant to be hiding behind
 * something: judged without that, six good peeks between the spice cones
 * were refused for their missing feet (game 2, 8 September 2026). The
 * painter's prompt is not touched by this — only the judge's.
 */
export function recipeOf(slot: Slot, target?: Pick<SceneTarget, "bodyTemplate" | "item" | "mission">): JudgeRecipe | undefined {
  const p = slot.placement;
  if (p) return { pose: p.pose, support: p.support, occlusion: p.occlusion, occlusionMode: occlusionMode(slot), comparators: p.contract?.comparators, visibleFraction: visibleFraction(slot) };
  if (!target) return undefined;
  const body = BODY_TEMPLATES[target.bodyTemplate];
  const pose = body?.pose === "peeking" ? "peeking" : body?.pose === "sitting" || body?.pose === "riding" ? "seated" : body?.pose === "floating" ? "swimming" : "standing";
  const item = target.item.en;
  return {
    pose,
    support: pose === "swimming" ? "The water; she shows from about the waist or chest up." : pose === "seated" ? "A seat in the picture: the object the mission names." : "The ground or floor of the picture where she stands.",
    occlusion: pose === "peeking" ? `She hides behind ${item}: only the part of her that object leaves uncovered shows, and its edge is the cut-off.` : `None authored; whatever is naturally in front of her in the picture may overlap her.`,
    occlusionMode: "open",
  };
}

/**
 * Generate (or resume) one hiding spot. Idempotent: a row that is already
 * GENERATED or APPROVED is returned untouched, so re-running the pipeline after
 * a crash costs nothing.
 */
export async function generateSlotPatch(
  c: Container,
  input: {
    targetInstanceId: string;
    scene: SceneDefinition;
    target: SceneTarget;
    variant: Variant;
    /** The child's identity sheet — the same reference for every spot. */
    reference: Buffer;
    childName: string;
    ageYears?: number | null;
    ownerId: string | null;
    tries?: number;
    /** Overrides the provider's quality for this attempt. */
    quality?: string;
    /** The tick's hard limit: no pass starts that cannot finish before it. */
    deadlineAt?: number;
    /** Pass two's quality; the render's quality when unset. */
    matteQuality?: string;
  },
): Promise<PatchOutcome> {
  const { scene, target, variant } = input;
  const slot = slotOf(target, variant);
  const base: PatchOutcome = { sceneSlug: scene.slug, targetId: target.id, variant, status: "SKIPPED", costCents: 0, newCostCents: 0, attempts: 0, durationMs: 0 };
  if (!c.avatars.editSlotCrop) return { ...base, error: `${c.avatars.id} cannot paint slot patches` };

  const existing = await c.db.targetVariantAsset.findUnique({ where: { targetInstanceId_variant: { targetInstanceId: input.targetInstanceId, variant } } });
  const savedLedger = readLedger(existing?.usageJson, existing?.costCents ?? 0);
  if (existing && (existing.status === "GENERATED" || existing.status === "APPROVED")) {
    const stamp = savedLedger.attempts.at(-1)?.spriteStamp;
    if (stamp !== undefined) await retain(async () => {
      const id = existing.assetId;
      if (!id || existing.slotId !== slot.id) throw new SlotPersistenceError();
      const asset = await c.db.asset.findUniqueOrThrow({ where: { id, ownerId: input.ownerId, type: "TARGET_SPRITE",
        status: "READY", deletedAt: null, mimeType: "image/webp", visibility: "GAME" } });
      if (asset.storagePath !== `game/${id}.webp` || spriteStamp(existing, id, await c.storage.get(asset.storagePath)) !== stamp) throw new SlotPersistenceError();
    });
    return { ...base, alreadyGenerated: true, costCents: existing.costCents, attempts: existing.attempts };
  }
  if (existing?.lastError === SLOT_PURCHASE_PENDING) throw new SlotPersistenceError();
  const hasPending = savedLedger.attempts.some(a => a.outcome.startsWith("pending") && a.evidenceAssetId);
  if (savedLedger.unknownCost) return { ...base, costCents: existing?.costCents ?? 0, capped: true, error: "unknown charge requires reconciliation before another request" };
  if (existing && existing.attempts >= MAX_ATTEMPTS_PER_SPOT && !hasPending) {
    return { ...base, costCents: existing.costCents, attempts: existing.attempts, capped: true, error: `gave up after ${existing.attempts} attempts: ${existing.lastError ?? "no reason recorded"}` };
  }
  const rowId = existing?.id ?? newId("tva");
  let row =
    existing ??
    (await retryDatabaseWrite(() => c.db.targetVariantAsset.create({
      data: { id: rowId, targetInstanceId: input.targetInstanceId, variant, slotId: slot.id, provider: c.avatars.id, promptVersion: PROMPT_VERSION },
    })));

  const art = { width: scene.art.width, height: scene.art.height };
  const ctx = slotContext(art, slot);
  const sceneArt = await loadSceneArt(c.appUrl, scene.art.base, scene.art.sha256);
  const foreground = scene.art.foreground ? await loadSceneArt(c.appUrl, scene.art.foreground) : undefined;
  const crop = await sharp(sceneArt).extract({ left: ctx.rect.x, top: ctx.rect.y, width: ctx.rect.w, height: ctx.rect.h }).png().toBuffer();
  const mask = paintMask(ctx, art, slot);
  const body = BODY_TEMPLATES[target.bodyTemplate];
  // In the pixels the model sees, not the art's: the provider scales the window.
  const promptChildPx = modelSpaceHeight(ctx.childPx, ctx.rect.h, c.avatars.patchOutputPx);
  const prompt = slotPrompt({
    ageYears: input.ageYears,
    placement: slot.placement,
    mission: target.mission.en.replaceAll("{name}", "the child"),
    bodyLabel: body?.label.en,
    childPx: promptChildPx,
    // The place dresses and lights the child; the sheet only says who they are.
    place: scene.name.en,
    placeNote: scene.tagline.en,
    // The scene's art direction, when it has any; the body template's pose otherwise.
    wardrobe: scene.wardrobe,
    action: target.action,
    expression: target.expression ?? expressionFor(body?.pose),
    contractPx: contractPx(slot, art, promptChildPx / Math.max(1, ctx.childPx)),
    occlusion: occlusionMode(slot),
  }) + repairInstruction(existing?.judgeJson, slot.placement) + (existing?.lastError && /moved the object/.test(existing.lastError) ? " In the previous attempt the object in front of the child was moved or redrawn; this time it stays exactly as it is in the picture, and the child's hands rest on it where it is." : "");
  const label = `${scene.slug}/${target.id}/${variant}`;
  const recipe = recipeOf(slot, target);

  // Default to a single roll: inside a request with a deadline, three rolls of
  // ~55s each is enough to overrun it. A spot that fails is not marked done, so
  // the next tick tries it again — the retries happen across ticks, not inside one.
  const tries = Math.min(input.tries ?? 1, MAX_ATTEMPTS_PER_SPOT - (existing?.attempts ?? 0));
  // Fractions of a cent, because judging costs about a quarter of one and
  // dropping that per spot would hide roughly a quarter of a dollar per game.
  // Rounded once, at the point it is written to a whole-cent column.
  let spent = 0;
  let attempts = 0;
  let elapsed = 0;
  let model: string | undefined;
  let usage: Record<string, number> | undefined;
  let judged: PatchJudgement | null = null;
  let lastError = "";
  // Rejected renders are kept, not dropped. "Painted 40px tall" says a roll was
  // wrong; only the picture says HOW - the model painted an adult, or a second
  // child, or repainted the whole crop. Without them the only way to see a bad
  // spot was to pay for another roll.
  const rejected: string[] = existingRejected(existing?.rejectedAssetIdsJson) ?? [];
  // What this spot has really cost, to the hundredth of a cent, across every
  // tick. costCents is an integer column and used to be rounded on every tick:
  // a 2-cent roll plus a 0.26-cent judgement was written as 2, and over a
  // world's twenty-seven judgements about seven cents vanished. The exact
  // figure lives in the usage json; the column is rounded once, from it.
  const ledger = savedLedger;
  // The ledger's attempts carry over; a resumed attempt is completed in place.
  const attemptLog: LedgerAttempt[] = ledger.attempts.slice();
  // A slice that ran out of time after a paid pass left the attempt pending
  // with what it bought. It is finished here, from that, before anything new
  // is bought: the render is not painted again, and a kept matte is not
  // bought again either.
  const pendingIndex = attemptLog.findIndex((a) => a.outcome.startsWith("pending") && a.evidenceAssetId);
  const resume = pendingIndex >= 0 ? attemptLog[pendingIndex]! : null;
  const remaining = () => (input.deadlineAt === undefined ? Number.POSITIVE_INFINITY : input.deadlineAt - Date.now());
  const ledgerData = () => ({
    usageJson: JSON.stringify(withLedger(usage, ledger, spent, attemptLog, ledger.unknownCost)),
    costCents: Math.round(ledger.exactCents + spent),
    rejectedAssetIdsJson: rejected.length ? JSON.stringify(rejected) : null,
  });
  const checkpoint = async (release = false) => {
    row = await saveSlot(c, row, { ...ledgerData(), ...(release ? { lastError: null } : {}) });
  };
  const deferred = (): PatchOutcome => ({ ...base, status: "SKIPPED", deferred: true, costCents: (existing?.costCents ?? 0) + spent, newCostCents: spent, attempts, durationMs: elapsed, model });
  /**
   * Private evidence beside the attempt. A failed save holds this purchase.
   *
   * Every id is also appended to `evidenceAssetIds`, which nothing ever
   * overwrites, and the ledger is written before this returns. The pointers
   * (`patchAssetId`, `compositeAssetId`) name the LATEST picture of their
   * kind and are replaced when a deferred attempt resumes and re-extracts —
   * and until 8 September 2026 the picture they had named was then referenced
   * by nothing, so deletion of the game could not find it and a child's
   * image outlived her game (Codex's second QA, reproduced by its
   * `resume-privacy` test). The append-only list is what deletion and
   * retention walk, so an overwritten pointer or a crash between the store
   * and the next checkpoint can no longer orphan a picture.
   */
  const keepEvidence = async (attempt: LedgerAttempt, buffer: Buffer, mimeType: string, requestId?: string, link?: (id: string) => void): Promise<string> => {
    let assetId = "";
    row = await saveSlot(c, row, {
      asset: { ownerId: input.ownerId, type: "PATCH_EVIDENCE", visibility: "PRIVATE", buffer, mimeType, provider: c.avatars.id, providerRequestId: requestId, costCents: 0 },
      link(id) {
        assetId = id;
        attempt.evidenceAssetIds = [...(attempt.evidenceAssetIds ?? []), id];
        link?.(id);
        return ledgerData();
      },
    });
    return assetId;
  };

  for (let attempt = 1; attempt <= Math.max(tries, resume ? 1 : 0); attempt++) {
    const resuming = attempt === 1 && resume !== null;
    if (!resuming && remaining() < PASS_ONE_MIN_MS) {
      if (attempt > 1) await checkpoint(true);
      return deferred();
    }
    const before = row;
    if (!resuming) {
      row = await saveSlot(c, row, { lastError: SLOT_PURCHASE_PENDING, attempts: row.attempts + 1, promptVersion: PROMPT_VERSION });
      // Conflict backoff can consume the remaining dispatch window. No call
      // has left this process, so give the unused attempt back.
      if (remaining() < PASS_ONE_MIN_MS) {
        await saveSlot(c, row, { ...ledgerData(), attempts: before.attempts, lastError: null, promptVersion: before.promptVersion });
        return deferred();
      }
      // One roll, one attempt — counted here so every way out of this iteration
      // counts the same. Adding the provider's own retry count and then adding
      // another on the way through the catch charged two attempts for one call,
      // and quietly halved the budget a spot was allowed.
      attempts += 1;
    }
    try {
      let edit: SlotPatchResponse;
      let currentAttempt: LedgerAttempt;
      let priorMatte: Buffer | undefined;
      if (resuming && resume) {
        const saved = resume as LedgerAttempt & { cropHash?: string; referenceHash?: string; sceneHash?: string };
        if (saved.cropHash !== hash(crop) || saved.referenceHash !== hash(input.reference) || saved.sceneHash !== hash(Buffer.from(JSON.stringify(scene)))) {
          throw new SlotPersistenceError();
        }
        // The render that was paid for in an earlier slice, fitted back to the crop.
        const raw = await retain(() => readAssetBuffer(c, resume.evidenceAssetId!));
        if (resume.rawHash !== undefined && hash(raw) !== resume.rawHash) throw new SlotPersistenceError();
        const png = await retain(() => sharp(raw).resize(ctx.rect.w, ctx.rect.h, { kernel: "lanczos3" }).png().toBuffer());
        edit = { png, rawPng: raw, costCents: 0, model: resume.model ?? "resumed", durationMs: 0, attempts: 0, providerRequestId: resume.requestId ?? undefined };
        currentAttempt = resume;
        currentAttempt.resumedAt = new Date().toISOString();
        if (resume.matteEvidenceAssetId) priorMatte = await retain(() => readAssetBuffer(c, resume.matteEvidenceAssetId!));
        if (resume.matteRawHash !== undefined && (!priorMatte || hash(priorMatte) !== resume.matteRawHash)) throw new SlotPersistenceError();
        row = await saveSlot(c, row, { lastError: SLOT_PURCHASE_PENDING });
        model = model ?? resume.model ?? undefined;
      } else {
        edit = await c.avatars.editSlotCrop({ crop, paintMask: mask, reference: input.reference, prompt, label, quality: input.quality, deadlineAt: input.deadlineAt });
        spent += edit.costCents;
        if (edit.costUnknown) ledger.unknownCost = true;
        judged = null;
        elapsed += edit.durationMs;
        model = edit.model;
        usage = edit.usage ?? usage;
        attemptLog.push({ at: new Date().toISOString(), model: edit.model, rollCents: edit.costCents, judgeCents: 0, durationMs: edit.durationMs, requestId: edit.providerRequestId ?? null, outcome: "pending" });
        currentAttempt = attemptLog[attemptLog.length - 1]!;
        // Keep accepted inputs too. Otherwise a face hole cannot be re-extracted
        // without buying another render. Private; deletion + 14-day retention apply.
        const raw = edit.rawPng ?? edit.png;
        Object.assign(currentAttempt, { rawHash: hash(raw), fittedHash: hash(edit.png), cropHash: hash(crop), referenceHash: hash(input.reference), sceneHash: hash(Buffer.from(JSON.stringify(scene))), wireVersion: SLOT_WIRE_VERSION, promptSent: edit.promptSent ?? prompt });
        // The charge survives even if the storage backend cannot take the bytes.
        await checkpoint();
        await keepEvidence(currentAttempt, raw, "image/png", edit.providerRequestId, id => { currentAttempt.evidenceAssetId = id; });
      }
      // The child is cut out of the render by the provider's own matte when it
      // has one (pass two), and by the colour difference otherwise. Pass two is
      // a paid call: charged, checkpointed and kept like the roll itself — every
      // answer it gave, not only the last.
      const recordMatte = async (matte: import("@/infra/generation/types").SlotMatteResponse) => {
        const ids: string[] = currentAttempt.matteEvidenceAssetIds ?? [];
        const requestIds: Array<string | null> = currentAttempt.matteRequestIds ?? [];
        spent += matte.costCents;
        if (matte.costUnknown) ledger.unknownCost = true;
        elapsed += matte.durationMs ?? 0;
        // Book the known charge even if writing the image subsequently fails.
        currentAttempt.matteCents = (currentAttempt.matteCents ?? 0) + matte.costCents;
        requestIds.push(matte.providerRequestId ?? null);
        currentAttempt.matteRequestIds = requestIds;
        currentAttempt.matteCalls = [...currentAttempt.matteCalls ?? [], { requestId: matte.providerRequestId ?? null, costCents: matte.costCents, usage: matte.usage, problem: matte.problem }];
        await checkpoint();
        await keepEvidence(currentAttempt, matte.rawPng ?? matte.png, "image/png", matte.providerRequestId, id => {
          Object.assign(currentAttempt, {
            matteRequestId: matte.providerRequestId ?? null, matteRequestIds: requestIds,
            matteEvidenceAssetId: id, matteEvidenceAssetIds: [...ids, id],
            matteHash: hash(matte.png), matteRawHash: hash(matte.rawPng ?? matte.png), matteWireVersion: MATTE_WIRE_VERSION, mattePromptSent: matte.promptSent,
          });
        });
      };
      const extracted = await extractChild({ provider: c.avatars, originalCrop: crop, editedCrop: edit.png, ctx, art, slot, hint: matteHint(slot), label, reference: input.reference, quality: input.matteQuality ?? input.quality, deadlineAt: input.deadlineAt === undefined ? undefined : input.deadlineAt - 5000, minPassTwoMs: PASS_TWO_MIN_MS, priorMatte, onMatte: recordMatte, maxNewMatteAttempts: Math.max(0, 2 - (currentAttempt.matteRequestIds?.length ?? 0)) });
      const patch = extracted.patch;
      Object.assign(currentAttempt, { extraction: extracted.method, extractionVersion: extracted.version, diffLargest: extracted.diff.largest, occluderShift: extracted.occluder?.mean, occluderGap: patch.occluderGap, unchanged: patch.unchanged });
      if (extracted.method === "deferred") {
        // Out of time before pass two: the render is kept, the next tick cuts it.
        currentAttempt.outcome = "pending: pass two deferred (out of time)";
        currentAttempt.stage = "painted";
        await checkpoint(true);
        return deferred();
      }
      // Store WHY a roll was rejected, not a generic summary. "too small",
      // "wider than tall" and "painted somewhere else" need different fixes, and
      // the stored reason is the only way to tell them apart afterwards.
      // Shape first, because it is free; identity second, because it costs a
      // fraction of a cent and only patches that already look like a child are
      // worth asking about. A render that moved the occluder, or a pass two
      // that kept the wrong thing, is named as such so the retry knows what to
      // do differently. Each is a stage, and the stage is written down.
      let shape = extracted.renderProblem ?? (extracted.extractionProblem ? `extraction: ${extracted.extractionProblem}` : childProblem(patch));
      let failedAt: LedgerAttempt["failedAt"] = extracted.renderProblem ? "painter" : extracted.extractionProblem ? "matte" : shape ? "geometry" : undefined;
      if (extracted.renderProblem) currentAttempt.renderProblem = extracted.renderProblem;
      if (extracted.extractionProblem) currentAttempt.extractionProblem = extracted.extractionProblem;
      // What the player can tap once the board's foreground layer is drawn
      // over her: the visible part, not the painted one. A child the layer
      // hides almost entirely has nothing to find.
      let geometry: PatchGeometry = patch.geometry;
      if (!shape && slot.layer === "behindForeground" && foreground && patch.width > 0) {
        const px = { left: Math.round(patch.geometry.rect.x * art.width), top: Math.round(patch.geometry.rect.y * art.height) };
        const fgAtRect = await sharp(foreground).extract({ left: px.left, top: px.top, width: patch.width, height: patch.height }).png().toBuffer();
        const seen = await visibleGeometry(patch, fgAtRect, art);
        currentAttempt.hiddenFraction = Math.round(seen.hiddenFraction * 1000) / 1000;
        if (seen.hiddenFraction > HIDDEN_LIMIT) { shape = `the foreground layer hides ${Math.round(seen.hiddenFraction * 100)}% of the painted child; nothing findable is left`; failedAt = "geometry"; }
        else geometry = seen.geometry;
      }
      // The extracted patch itself, whatever happens next: the one picture that
      // says what was cut out, as opposed to what was painted.
      if (patch.width > 0) await keepEvidence(currentAttempt, patch.webp, "image/webp", edit.providerRequestId, id => { currentAttempt.patchAssetId = id; });
      if (!shape && remaining() < JUDGE_MIN_MS) {
        // Out of time before judging: the render and its matte are kept.
        currentAttempt.outcome = "pending: judging deferred (out of time)";
        currentAttempt.stage = "matted";
        await checkpoint(true);
        return deferred();
      }
      const boardCrop = shape ? undefined : await boardComposite({
        base: sceneArt, foreground,
        art, patch: patch.webp, rect: patch.geometry.rect, layer: slot.layer, flip: slot.flip,
      });
      if (boardCrop) await keepEvidence(currentAttempt, boardCrop, "image/png", edit.providerRequestId, id => { currentAttempt.compositeAssetId = id; });
      judged = shape ? null : await judgeOf(c, patch.webp, input, label, boardCrop!, recipe);
      if (judged) {
        spent += judged.costCents;
        if (judged.costUnknown) ledger.unknownCost = true;
        currentAttempt.judgeCents = judged.costCents;
        currentAttempt.judgement = judgementForJson(judged);
        await checkpoint();
        // The exact images the judge was shown, each with its own hash beside
        // it. Two parallel arrays cannot be trusted here: the judge sends
        // three images (board, patch, identity sheet) and only the first two
        // are stored — the sheet is the game's own asset — and a store that
        // fails shortens the id list without shortening the hashes. Read
        // positionally, id 0 could then belong to hash 1 (Codex's second QA,
        // 8 September 2026). One record per image says what it is.
        const wire = judged.wireImages ?? [];
        const roles: Array<JudgeImage["role"]> = ["board", "patch", "sheet"];
        const images: JudgeImage[] = [];
        for (const [i, sha256] of (judged.imageHashes ?? []).entries()) {
          const image = wire[i];
          images.push({ role: roles[i] ?? "unknown", sha256, assetId: image ? (await keepEvidence(currentAttempt, image, "image/png")) : null });
        }
        if (images.length) currentAttempt.judgeImages = images;
      }
      const last = currentAttempt;
      last.judgeCents = judged?.costCents ?? 0;
      const problem = shape ?? (judged?.verdict === "bad" ? `does not show the selected child: ${judged.reason}` : null);
      if (!shape && judged?.verdict === "bad") failedAt = "judge";
      last.outcome = problem ? `rejected: ${problem.slice(0, 80)}` : judged?.verdict === "unknown" ? "held: uncertain review" : "accepted";
      last.problem = problem ?? undefined;
      last.failedAt = problem ? failedAt : judged?.verdict === "unknown" ? "judge-unknown" : undefined;
      delete last.stage;
      if (problem) {
        lastError = problem;
        row = await saveSlot(c, row, { asset: {
          ownerId: input.ownerId,
          type: "REJECTED_PATCH",
          visibility: "PRIVATE",
          buffer: edit.png,
          mimeType: "image/png",
          provider: c.avatars.id,
          providerRequestId: edit.providerRequestId,
          costCents: edit.costCents,
        }, link(id) { rejected.push(id); return ledgerData(); } });
        if (ledger.unknownCost) break;
        continue;
      }
      await saveSlot(c, row, { asset: {
        ownerId: input.ownerId,
        type: "TARGET_SPRITE",
        visibility: "GAME",
        buffer: patch.webp,
        mimeType: "image/webp",
        width: patch.width,
        height: patch.height,
        provider: c.avatars.id,
        providerRequestId: edit.providerRequestId,
        costCents: edit.costCents,
      }, link(id) {
        last.spriteStamp = spriteStamp(row, id, patch.webp);
        return {
          ...ledgerData(),
          assetId: id,
          rectJson: JSON.stringify(geometry.rect),
          hitRectJson: JSON.stringify(geometry.hitRect),
          headAnchorJson: JSON.stringify(geometry.anchor),
          provider: c.avatars.id,
          model,
          promptVersion: PROMPT_VERSION,
          judgeJson: judged ? JSON.stringify(judgementForJson(judged)) : null,
          durationMs: row.durationMs + elapsed,
          status: "GENERATED",
          lastError: null,
        };
      } });
      return { ...base, status: "GENERATED", costCents: (existing?.costCents ?? 0) + spent, newCostCents: spent, attempts, durationMs: elapsed, model };
    } catch (err) {
      if (err instanceof SlotPersistenceError) throw err;
      lastError = err instanceof Error ? err.message : String(err);
      // A request that timed out may or may not have been billed. That is not
      // zero; it is unknown, and the ledger says so.
      if (/timed out|out of time/i.test(lastError)) ledger.unknownCost = true;
      const last = attemptLog[attemptLog.length - 1];
      if (last && last.outcome.startsWith("pending")) { last.outcome = `error: ${lastError.slice(0, 80)}`; last.problem = lastError; last.failedAt = "error"; }
      else attemptLog.push({ at: new Date().toISOString(), model: model ?? null, rollCents: 0, judgeCents: 0, durationMs: 0, requestId: null, outcome: `error: ${lastError.slice(0, 80)}`, problem: lastError, failedAt: "error" });
      if (ledger.unknownCost) break;
    }
  }

  const totalAttempts = (existing?.attempts ?? 0) + attempts;
  await saveSlot(c, row, {
    ...ledgerData(),
    status: "FAILED",
    lastError: lastError.slice(0, 500),
    judgeJson: judged ? JSON.stringify(judgementForJson(judged)) : null,
    durationMs: row.durationMs + elapsed,
    model,
  });
  return {
    ...base,
    status: "FAILED",
    costCents: (existing?.costCents ?? 0) + spent,
    newCostCents: spent,
    attempts,
    durationMs: elapsed,
    model,
    error: lastError,
    capped: totalAttempts >= MAX_ATTEMPTS_PER_SPOT,
  };
}

/**
 * Is the thing we painted actually this child, where and how the spot says?
 *
 * The shape checks accept a scooter, a horse's head and a pair of legs — over
 * one nine-board game, four of twenty-six patches that passed them were not the
 * child at all, and nothing further down could tell: the composer places what it
 * is given and automated QA measures rectangles. So the picture is looked at,
 * and since 8 September 2026 the judge is told the spot's recipe, so a peek
 * over a block is judged as a peek.
 *
 * Returns a rejection reason, or null to let the patch through. A judge that
 * cannot answer ("unknown") lets it through and says so on the row, because
 * refusing work over a misconfigured judge would be worse than the problem —
 * the pipeline turns those into a game a human has to approve.
 */
async function judgeOf(c: Container, webp: Buffer, input: { reference: Buffer; childName: string; ageYears?: number | null }, label: string, boardCrop: Buffer, recipe?: JudgeRecipe): Promise<PatchJudgement> {
  return c.judge.judge({ patchPng: webp, reference: input.reference, childName: input.childName, ageYears: input.ageYears, label, boardCrop, recipe }).catch(
    (err: unknown): PatchJudgement => ({ verdict: "unknown", reason: err instanceof Error ? err.message.slice(0, 120) : "judge failed", costCents: 0, costUnknown: true }),
  );
}

/**
 * One image as it went over the judge's wire. The identity sheet is the
 * game's own asset and is not stored a second time, so its `assetId` is null.
 */
export interface JudgeImage {
  role: "board" | "patch" | "sheet" | "unknown";
  sha256: string;
  assetId: string | null;
}

/** Where an attempt failed, as the ledger names it. */
export type FailedStage = "painter" | "matte" | "geometry" | "judge" | "judge-unknown" | "budget" | "error";

/** One roll, as the ledger remembers it. */
export interface LedgerAttempt {
  at: string;
  model: string | null;
  rollCents: number;
  judgeCents: number;
  durationMs: number;
  requestId: string | null;
  outcome: string;
  evidenceAssetId?: string;
  rawHash?: string;
  matteRawHash?: string;
  spriteStamp?: string;
  /** How the child was cut out of the render, and what pass two cost — over every answer it gave. */
  extraction?: "matte" | "diff" | "deferred";
  matteCents?: number;
  matteRequestId?: string | null;
  matteRequestIds?: Array<string | null>;
  matteCalls?: Array<{ requestId: string | null; costCents: number; usage?: Record<string, number>; problem?: string }>;
  /** The last pass-two answer, and all of them; each is a private PATCH_EVIDENCE asset. */
  matteEvidenceAssetId?: string;
  matteEvidenceAssetIds?: string[];
  /** Where a slice ran out of time: what this attempt has paid for and kept. */
  stage?: "painted" | "matted";
  resumedAt?: string;
  renderProblem?: string;
  extractionProblem?: string;
  /** The whole reason, where `outcome` keeps eighty characters. */
  problem?: string;
  /** The stage that rejected the attempt; absent on an accepted or pending one. */
  failedAt?: FailedStage;
  /**
   * Every private picture this attempt ever stored, in the order it stored
   * them, appended and never rewritten. Deletion and retention walk this;
   * the named pointers below are for display and may be replaced on a resume.
   */
  evidenceAssetIds?: string[];
  /** The patch cut from this render (PATCH_EVIDENCE) and the composite the judge saw. */
  patchAssetId?: string;
  compositeAssetId?: string;
  /** One record per image on the judge's wire: what it was, its hash, and the private copy if one was stored. */
  judgeImages?: JudgeImage[];
  /** Every check and reason of this attempt's review, not only the row's last one. */
  judgement?: PatchJudgement;
  /** Layer mode: how much of the painted child the board's foreground layer hides. */
  hiddenFraction?: number;
  occluderGap?: number;
  unchanged?: number;
}

const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * Retry advice is selected from fixed code, never interpolated from model
 * prose. It keeps to the spot's recipe: a peek that failed bodyPlacement is
 * asked for the same peek with its cut at the named object, never for "a
 * complete standing body" — that swap was what turned a hide into a child in
 * the open (game 2, 8 September 2026).
 */
export function repairInstruction(judgeJson: string | null | undefined, placement?: Slot["placement"] | null): string {
  try {
    const prior = JSON.parse(judgeJson ?? "{}") as PatchJudgement;
    if (prior.verdict !== "bad") return "";
    const checks = prior.checks;
    const hidden = placement ? occlusionMode({ placement, layer: undefined }) !== "open" || placement.pose === "peeking" : false;
    const instructions = [
      checks?.faceIntegrity === "fail" ? "Keep the entire face clear of occluders: both eyes, nose, mouth and continuous skin must be visible." : "",
      checks?.bodyPlacement === "fail"
        ? (placement
          ? `The previous placement was wrong. Keep exactly this recipe: pose ${placement.pose}; ${placement.support} ${hidden ? `The only thing that may hide any part of the child is the object the recipe names (${placement.occlusion}); the visible part ends at that object's edge and nowhere else.` : "The whole body is visible and supported as the recipe says."} Never a floating head, never a torso through the ground, never a different pose.`
          : "The previous placement was physically impossible. Draw a complete supported standing or seated body, with feet on a real visible surface; only existing foreground objects may hide it. Never use a floating head or a torso through the ground.")
        : "",
      checks?.relativeScale === "fail" ? `The previous child was the wrong size for the people at her depth${placement?.contract?.comparators ? ` (${placement.contract.comparators})` : ""}: draw her exactly the size of the children beside the spot, clearly smaller than the adults there, and keep that size for every part of her.` : "",
      checks?.identity === "fail" ? "Re-check the full reference sheet and preserve this child's face shape, curls or hairstyle, and skin tone." : "",
      checks?.ageProportions === "fail" ? "The previous child looked the wrong age or size. Preserve the stated age, youthful face, narrow shoulders, small hands and child-sized limbs. Do not reuse adult proportions from nearby people or age up the reference." : "",
      checks?.anatomy === "fail" ? "Repair the complete body with exactly two arms and two legs, coherent joints and each hand belonging to its own arm. Use a simple natural supported pose and preserve genuine occlusion." : "",
      checks?.style === "fail" ? "Match the neighbouring painted people: same line weight, flat shading, texture and palette, not glossy or photographic." : "",
    ].filter(Boolean);
    return instructions.length ? ` Repair requirements: ${instructions.join(" ")}` : "";
  } catch { return ""; }
}

/** The exact money so far, and whether any of it is unknown. */
interface Ledger {
  exactCents: number;
  unknownCost: boolean;
  attempts: LedgerAttempt[];
}

/**
 * The ledger lives inside usageJson, beside the provider's token counts, so no
 * column had to change. Rows written before it carry only the rounded column;
 * that is what they start from.
 */
export function readLedger(usageJson: string | null | undefined, costCents: number): Ledger {
  if (usageJson) {
    try {
      const raw = JSON.parse(usageJson) as { ledger?: Partial<Ledger> };
      if (raw.ledger && typeof raw.ledger.exactCents === "number") {
        return { exactCents: raw.ledger.exactCents, unknownCost: Boolean(raw.ledger.unknownCost), attempts: Array.isArray(raw.ledger.attempts) ? (raw.ledger.attempts as LedgerAttempt[]) : [] };
      }
    } catch {
      /* not ours */
    }
  }
  return { exactCents: costCents, unknownCost: false, attempts: [] };
}

function withLedger(usage: Record<string, number> | undefined, ledger: Ledger, spent: number, attempts: LedgerAttempt[], unknownCost: boolean): Record<string, unknown> {
  return {
    ...(usage ?? {}),
    ledger: { exactCents: Math.round((ledger.exactCents + spent) * 1_000_000) / 1_000_000, unknownCost: unknownCost || ledger.unknownCost, attempts },
  };
}

function existingRejected(json: string | null | undefined): string[] | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : null;
  } catch {
    return null;
  }
}

/**
 * What this game still owes: hiding spots that are unfinished but not yet out of
 * attempts, and spots nobody may retry again.
 *
 * The pipeline used to compose as soon as it had walked the list once, so a
 * world whose child failed on this tick shipped without her - the tap target
 * fell back to a procedural sprite and automated QA, which only checks the
 * shapes it is given, waved it through.
 */
/**
 * Finished spots that nothing actually looked at.
 *
 * Only meaningful when a judge is configured: if one is, a spot it could not
 * answer for is a spot whose picture nobody checked, and a game made of those
 * should be seen by a person rather than delivered on the strength of its
 * rectangles.
 */
export async function spotsUnjudged(c: Container, gameId: string): Promise<number> {
  if (c.judge.id === "none") return 0;
  const rows = await c.db.targetVariantAsset.findMany({
    where: { targetInstance: { gameScene: { gameId } }, status: { in: ["GENERATED", "APPROVED"] } },
    select: { judgeJson: true },
  });
  return rows.filter((r) => {
    if (!r.judgeJson) return true;
    try {
      const judgement = JSON.parse(r.judgeJson) as PatchJudgement;
      if (judgement.verdict !== "ok") return true;
      // Resuming old work must not promote a flat-background identity-only
      // verdict into a current board-quality approval. Hold, without rerendering.
      return c.judge.id === "openai" && (judgement.version !== BOARD_JUDGE_VERSION || BOARD_CHECKS.some(key => judgement.checks?.[key] !== "pass"));
    } catch {
      return true;
    }
  }).length;
}

export async function spotsOutstanding(c: Container, gameId: string, variants: Variant[]): Promise<{ retryable: number; capped: number }> {
  const rows = await c.db.targetInstance.findMany({
    where: { gameScene: { gameId }, status: { notIn: ["GENERATED", "APPROVED"] } },
    select: { variants: { select: { variant: true, attempts: true, status: true } } },
  });
  let retryable = 0;
  let capped = 0;
  for (const row of rows) {
    const stuck = variants.every((v) => {
      const asset = row.variants.find((a) => a.variant === v);
      return Boolean(asset && asset.status !== "GENERATED" && asset.status !== "APPROVED" && asset.attempts >= MAX_ATTEMPTS_PER_SPOT);
    });
    if (stuck) capped++;
    else retryable++;
  }
  return { retryable, capped };
}
