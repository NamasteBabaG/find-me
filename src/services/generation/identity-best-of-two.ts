import { isStorybookRender, type TimeRender } from "../../domain/generation/time-render";
import { chooseStorybookSheet, parseSoftIdentityAnswer, storybookGap, STORYBOOK_REPAIR, storybookRepairFeedback } from "../../domain/generation/identity-sheet-decision";
import { localPatchFamilyForVersion } from "../../domain/scene/local-patch-family";
import { FACE_CROP } from "../../domain/generation/child-image-policy";
import { FACE_IDENTITY26, IMAGE26 } from "../../domain/generation/planner/image26";
import { identityRecovery26, DIRECT_IDENTITY26, IDENTITY26_LIMIT, type Likeness26 } from "../../domain/generation/identity-recovery26";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { env } from "../../lib/env";
import { newId } from "../../lib/ids";
import { isAgeBodyPromptRelease } from "./local-patch-prompt";
import { readAssetBuffer } from "../asset.service";
import { avatarDisplayFromSheet } from "../../infra/generation/avatar-cut";
import type { CropBox } from "../../infra/generation/types";
import { boardWizardBudgetOf, boardWizardWorldId, reserveBoardWizardIdentity } from "./board-conditioned-wizard";
import { fenceBoardWizardIdentityClaim, generateBoardWizardIdentity, holdBoardWizardIdentity, queueBoardWizardIdentityCapacity, withBoardWizardIdentityClaim, type BoardWizardIdentityClaim } from "./board-wizard-identity-lifecycle";
import { IDENTITY_GATE_ACTION, IDENTITY_SELECTION_POLICY, identityGateReceiptSchema, identityProvenanceSchema, verifiedTrialIdentityAnswer,
  IdentityReviewCapacityDeferred, identityReceiptReadyForPublication, identityReviewReserveMicroUsd, reviewBoardWizardIdentity, type IdentityGateReceipt } from "./board-wizard-identity-gate";
import { LocalPatchIdentityDeferred, requireLocalPatchIdentityTime } from "./local-patch-identity";
import { localPatchImageCapacity, waitingIdentityCapacity } from "./local-patch-image-capacity";
import { boardConditioningHash } from "./board-conditioned-source";
import { image26EnrollmentOf } from "./image26-enrollment";
import { activateLocalPatchEmergencyBudget, deferLocalPatchIdentityAtAuthorizedCap } from "./local-patch-budget-recovery";
import { WorldBudgetError, type WorldReservationInput } from "./world-budget";
import { SOFT_IDENTITY_CONTRACTS, SOFT_IDENTITY_MAX_REPAINTS, SOFT_IDENTITY_MAX_SHEETS, SOFT_IDENTITY_POLICY, SOFT_IDENTITY_POLICY_V2, type IdentitySheetDecision } from "../../domain/generation/identity-sheet-decision";
import { readIdentityReviewPolicy } from "./identity-source-release";

/** v16 identity feedback: the repair strategy, then the check codes, then the
 * reviewers' evidence, sized for the provider's 1,200-character feedback window.
 * The historical order put long evidence first, so a cut could drop the strategy. */
export const IDENTITY_FEEDBACK_ORDER = "strategy-first/v1";
export const IDENTITY_FEEDBACK_MAX = 1200;
const idsSchema = z.object({ identityAssetId: z.string().min(1), avatarAssetId: z.string().min(1) }).strict();
/** identity-sheet-soft/v1: every sheet painted for this game, in order; the last one is under review. */
const softSheetsSchema = z.object({
  // Old checkpoints retain both their review schema and their paid repair fingerprint.
  feedback: z.literal(STORYBOOK_REPAIR).optional(),
  policy: z.enum([SOFT_IDENTITY_POLICY, SOFT_IDENTITY_POLICY_V2]), sheets: z.array(idsSchema).min(1).max(SOFT_IDENTITY_MAX_SHEETS) }).strict();
const checkpointSchema = z.object({ policy: z.literal(IDENTITY_SELECTION_POLICY), first: idsSchema,
  second: idsSchema.optional(), selected: idsSchema.optional(), soft: softSheetsSchema.optional(),
  /** Chosen when the checkpoint is created and kept for every later attempt. */
  feedback: z.literal(IDENTITY_FEEDBACK_ORDER).optional(),
  recovery: z.object({ nextAttempt: z.number().int().min(3), current: idsSchema, diagnosis: z.string(), failedIdentityIds: z.array(z.string()) }).strict().optional() }).strict();
type Checkpoint = z.infer<typeof checkpointSchema>;
/** Only illustrated, independently eligible sheets compete. Reconstruct the previous
 * answer through the retained-only reader, never through another paid request. */
async function storybookSelection(
  sheets: NonNullable<Checkpoint["soft"]>["sheets"], reviewed: IdentityGateReceipt,
  review: (id: string, repair: boolean, retainedOnly: true, direct: undefined, attempt: number) =>
    Promise<IdentityGateReceipt | null>,
) {
  const index = sheets.length, current = sheets[index - 1]!, prior = sheets[index - 2];
  const earlier = prior ? await review(prior.identityAssetId, index > 2, true, undefined, index - 1) : null;
  if (prior) demand(earlier && earlier.provenance.style.render === reviewed.provenance.style.render &&
    earlier.soft?.attempt === index - 1 && earlier.identityAssetId === prior.identityAssetId,
    "Storybook prior receipt is not bound to its sheet");
  const choice = chooseStorybookSheet(
    reviewed.approved ? storybookGap(reviewed.outcome?.rawContent) : null,
    earlier?.approved ? storybookGap(earlier.outcome?.rawContent) : null, index);
  if (choice === "previous" && prior && earlier)
    return { selected: prior, selectedReview: earlier, styleRetry: false };
  return { selected: current, selectedReview: reviewed, styleRetry: choice === "repaint" };
}

export const IDENTITY_CANDIDATE_ACTION = "identity-best-of-two:candidate";
function demand(value: unknown, message: string): asserts value { if (!value) throw new Error(`IDENTITY_SELECTION: ${message}`); }

/** A side-by-side visual choice, not a pass/fail gate for likeness. Technical
 * unusability still matters: a cut/unusable sheet cannot feed the patch engine. */
export function chooseIdentityCandidate(first: IdentityGateReceipt, second?: IdentityGateReceipt): 1 | 2 | null {
  const usable1 = first.checks?.sheetLayout === "pass", usable2 = second?.checks?.sheetLayout === "pass";
  if (!usable1 && !usable2) return null;
  if (!usable1) return 2;
  if (!usable2) return 1;
  if (second?.comparison?.preferredCandidate) return second.comparison.preferredCandidate === "second" ? 2 : 1;
  // Defensive fallback when no comparative preference is available. Never buy
  // a third candidate simply to resolve a subjective tie.
  const rank = (r: IdentityGateReceipt) => (r.checks?.identity === "pass" ? 4 : r.checks?.identity === "uncertain" ? 2 : 0)
    + (r.checks?.age === "pass" ? 1 : 0);
  return second && rank(second) > rank(first) ? 2 : 1;
}

async function saveCheckpoint(tx: Prisma.TransactionClient, jobId: string, value: Checkpoint) {
  const job = await tx.generationJob.findUniqueOrThrow({ where: { id: jobId } });
  await tx.generationJob.update({ where: { id: jobId }, data: {
    stepsJson: JSON.stringify({ ...JSON.parse(job.stepsJson), identityBestOfTwo: checkpointSchema.parse(value) }),
  } });
}

/** The existing checkpoint appends pairs [first, rejected repair]. Do not
 * count the repeated first image again or trust nextAttempt on its own.
 * Bind each sheet to the ordered image charge in this owned world's ledger. */
async function retainedTrialAttempts(c: Container, claim: BoardWizardIdentityClaim, checkpoint: Checkpoint,
    first: number, version: number) {
  const settings = env();
  if (!settings.QA_IMAGE26_TRIAL) return null;
  const pin = await image26EnrollmentOf(c.db, claim.gameId);
  demand(settings.APP_ENV === "qa" && pin?.trial === settings.QA_IMAGE26_TRIAL && pin.source === FACE_CROP &&
    pin.version === version && pin.model === IMAGE26 && (first === 1 || first === 2), "No matching active identity trial");
  const history = checkpoint.recovery?.failedIdentityIds ?? [];
  const repairs = history.filter((_, i) => i % 2 === 1);
  // The soft review keeps one ordered list of sheets instead of [first, rejected repair] pairs; each is one purchase.
  const softIds = checkpoint.soft?.sheets.map(sheet => sheet.identityAssetId);
  demand(!softIds || !history.length && !checkpoint.second, "Soft trial sheets cannot mix with pairwise history");
  const attempt = softIds ? first + softIds.length : first + repairs.length + 1;
  demand(history.length === 2 * repairs.length && history.every((id, i) => i % 2 || id === checkpoint.first.identityAssetId) &&
    (!checkpoint.recovery || checkpoint.recovery.nextAttempt === attempt &&
      checkpoint.recovery.current.identityAssetId === repairs.at(-1)), "Invalid trial recovery order");
  const ids = softIds ?? [checkpoint.first.identityAssetId, ...repairs, ...(checkpoint.second ? [checkpoint.second.identityAssetId] : [])];
  demand(new Set(ids).size === ids.length, "An image was counted twice");
  const wallet = await new PrismaWorldBudgetStore(c.db).read(boardWizardWorldId(claim.gameId));
  const purchases = wallet?.snapshot.requests.filter(row => row.scope === "identity");
  demand(purchases, "Missing trial purchase or checkpoint");
  const expected = first - 1 + ids.length;
  if (softIds && purchases.length === expected + 1 && attempt <= IDENTITY26_LIMIT) {
    const pending = purchases.find(row => row.requestKey === "wizard:identity:" + attempt);
    demand(pending?.state === "pending" && pending.origin === "reserved" && pending.reserveMicroUsd === 500_000 &&
      !pending.conflicts.length && !pending.unknownReasons.length && await waitingIdentityCapacity(c.db, claim.gameId, {
        worldId: boardWizardWorldId(claim.gameId), requestKey: pending.requestKey, scope: "identity",
        operationFingerprint: pending.operationFingerprint, reserveMicroUsd: pending.reserveMicroUsd,
      }), "Missing verified refusal for the next retained trial sheet");
  } else demand(purchases.length === expected, "Missing trial purchase or checkpoint");
  const assets = await c.db.asset.findMany({ where: { id: { in: ids }, ownerId: claim.ownerId, type: "IDENTITY_SHEET",
    visibility: "PRIVATE", status: "READY", deletedAt: null }, select: { id: true, providerRequestId: true } });
  for (const [i, id] of ids.entries()) {
    const purchase = purchases.find(row => row.requestKey === "wizard:identity:" + (first + i));
    demand(purchase?.state === "settled" && !purchase.conflicts.length && purchase.evidence.model === IMAGE26 &&
      purchase.evidence.providerRequestId === assets.find(a => a.id === id)?.providerRequestId,
    "Image and settled trial attempt differ");
  }
  return { first, attempt, repairs } as const;
}

/** Historical v9/v10 retain their bounded two-candidate selection. V11 requires
 * actual identity/age pass and diagnoses failed candidates before another
 * budgeted attempt. The first candidate remains retained across worker slices. */
export async function selectBestIdentity(c: Container, initialClaim: BoardWizardIdentityClaim, input: {
  atlas: Buffer; render?: TimeRender; contentVersion: 9 | 10 | 11 | 12 | 13; deadlineAt?: number; initialIdentityAttempt?: number; preflight(): Promise<void>;
}): Promise<BoardWizardIdentityClaim | null> {
  const budget = boardWizardBudgetOf(c), worldId = boardWizardWorldId(initialClaim.gameId);
  const firstAttempt = input.initialIdentityAttempt ?? 1;
  let claim = initialClaim;
  demand(claim.identityAssetId && claim.avatarAssetId && claim.ageYears && c.avatars.createCharacter, "Complete candidate/provider required");
  const job = await c.db.generationJob.findUniqueOrThrow({ where: { id: claim.jobId } });
  const saved = JSON.parse(job.stepsJson).identityBestOfTwo;
  let checkpoint: Checkpoint = saved ? checkpointSchema.parse(saved) : {
    policy: IDENTITY_SELECTION_POLICY, first: { identityAssetId: claim.identityAssetId, avatarAssetId: claim.avatarAssetId },
    ...(localPatchFamilyForVersion(input.contentVersion)?.capabilities.integratedQuality && isAgeBodyPromptRelease(env().LOCAL_PATCH_PROMPT_RELEASE) ? { feedback: IDENTITY_FEEDBACK_ORDER } : {}),
  };
  // identity-sheet-soft/v1 is pinned per game at draft creation; without the pin nothing below changes.
  const reviewPolicy = (input.contentVersion === 12 || input.contentVersion === 13) ? await readIdentityReviewPolicy(c.db, claim.gameId) : null;
  const soft = reviewPolicy ? SOFT_IDENTITY_CONTRACTS[reviewPolicy] : null;
  if (soft) {
    demand(!checkpoint.second && !checkpoint.recovery, "Soft identity keeps no pairwise history");
    checkpoint = { ...checkpoint, soft: checkpoint.soft ?? { policy: soft.policy, sheets: [checkpoint.first],
      ...(!saved && isStorybookRender(input.render) ? { feedback: STORYBOOK_REPAIR } : {}) } };
    demand(checkpoint.soft!.policy === soft.policy, "Soft sheets must use their pinned identity review policy");
    demand(checkpoint.soft!.sheets[0]!.identityAssetId === checkpoint.first.identityAssetId, "Soft sheets must start at the first sheet");
  } else demand(!checkpoint.soft, "Soft identity history without its pinned policy");
  const expectedCurrent = checkpoint.selected ?? checkpoint.soft?.sheets.at(-1) ?? checkpoint.second ?? checkpoint.recovery?.current ?? checkpoint.first;
  demand(expectedCurrent.identityAssetId === claim.identityAssetId && expectedCurrent.avatarAssetId === claim.avatarAssetId, "Checkpoint/child differ");
  if (checkpoint.selected) return claim; // Enrollment rechecks selection, pixels and billing.
  const trial = await retainedTrialAttempts(c, claim, checkpoint, firstAttempt, input.contentVersion);
  const productionIdentity = !env().QA_IMAGE26_TRIAL && (await image26EnrollmentOf(c.db, claim.gameId))?.authority.kind === "production";
  // The next purchase is past the limit. A soft sheet already bought is still judged, and offered to its owner.
  if (trial && trial.attempt > IDENTITY26_LIMIT + (checkpoint.soft ? 1 : 0)) {
    await holdBoardWizardIdentity(c, claim, "identity-attempt-limit"); return null;
  }
  if (!saved || soft && !saved.soft) await withBoardWizardIdentityClaim(c, claim, tx => saveCheckpoint(tx, claim.jobId, checkpoint));

  const photo = await readAssetBuffer(c, claim.photoAssetId);
  const firstSheet = await readAssetBuffer(c, checkpoint.first.identityAssetId);
  const deferReservation = async (error: unknown, expected: Pick<WorldReservationInput, "requestKey" | "scope" | "reserveMicroUsd">): Promise<boolean> => {
    if (!(error instanceof WorldBudgetError) || error.code !== "cap_exceeded") return false;
    // Detective drafts never inherit a historical v12 emergency grant.
    if (input.contentVersion === 13) throw new LocalPatchIdentityDeferred();
    if (input.contentVersion !== 12) return false;
    if (!error.refusedReservation) return deferLocalPatchIdentityAtAuthorizedCap(c, claim.gameId, error, expected,
      tx => fenceBoardWizardIdentityClaim(tx, claim));
    if (error.refusedReservation.worldId !== worldId) return false;
    if (await activateLocalPatchEmergencyBudget(c, claim.gameId, error, tx => fenceBoardWizardIdentityClaim(tx, claim), "identity")) return true;
    // A fully used fifth dollar still cannot authorize spending or waive a
    // review. Preserve the existing deferred policy without inventing a grant.
    throw new LocalPatchIdentityDeferred();
  };
  const review = async (identityAssetId: string, repair: boolean, retainedOnly: boolean, directAttempt?: number, identityAttempt?: number) => {
    const activeTrial = env().QA_IMAGE26_TRIAL;
    const painted = await c.db.auditLog.findFirst({ where: { action: "sheet:painted", entityType: "Asset", entityId: identityAssetId }, orderBy: { createdAt: "desc" } });
    const compare = repair && !directAttempt && identityAttempt === undefined;
    const provenance = identityProvenanceSchema.parse(JSON.parse(painted?.metaJson ?? "{}").identityProvenance);
    // image26-production/v1 (enrollment step 7): a production enrollment proves its sheet the same way (it has no trial).
    if (trial || productionIdentity) demand(painted?.actorType === "SYSTEM" && painted.actorId === null &&
      JSON.parse(painted.metaJson!).gameId === claim.gameId && provenance.photoAssetId === claim.photoAssetId &&
      !!provenance.repair === repair && provenance.ageYears === claim.ageYears,
    "Trial identity sheet evidence changed");
    const reviewClaim = claim;
    const queueCapacity = (tx: Prisma.TransactionClient, retryAt: number) => queueBoardWizardIdentityCapacity(tx, reviewClaim, retryAt);
    const capacity = soft && (trial || productionIdentity)
      ? localPatchImageCapacity(c, reviewClaim.gameId, tx => fenceBoardWizardIdentityClaim(tx, reviewClaim), queueCapacity, reviewClaim) : undefined;
    try {
      return await reviewBoardWizardIdentity({ db: c.db, apiKey: env().OPENAI_API_KEY!, budget, ...(capacity ? { capacity } : {}),
      ...(activeTrial ? { beforeTrialReviewSend: async (request: WorldReservationInput) => {
        const { trialSpendConfirmed } = await import("./image26-financial");
        await withBoardWizardIdentityClaim(c, claim, async tx => {
          demand(await trialSpendConfirmed(tx, claim.gameId, "AVATAR_GENERATING", request),
            "Trial identity review financial authority changed");
        });
        await (await import('./qa-trial-stop')).requireQaTrialSend(c.db, activeTrial, claim.gameId);
      } } : env().APP_ENV === "production" && provenance.promptVersion === FACE_IDENTITY26.prompt ? { beforeTrialReviewSend: async (request: WorldReservationInput) => {
        // image26-production/v1: the same final fence under the production authority. No trial seat to re-check.
        const { productionSpendConfirmed } = await import("./image26-financial");
        await withBoardWizardIdentityClaim(c, claim, async tx => {
          demand(await productionSpendConfirmed(tx, claim.gameId, "AVATAR_GENERATING", request,
            { paymentId: c.payment.id, storageId: c.storage.id }), "Production identity review financial authority changed");
        });
      } } : {}),
      beforeDispatch: async () => { await input.preflight(); requireLocalPatchIdentityTime(input.deadlineAt, provenance.style.version === "board-matched-identity/v6" ? 205_000 : 115_000);
        await withBoardWizardIdentityClaim(c, claim, async () => undefined); },
      write: work => withBoardWizardIdentityClaim(c, claim, work),
    }, { gameId: claim.gameId, identityAssetId, sheet: repair ? await readAssetBuffer(c, identityAssetId) : firstSheet,
      retainedOnly, ...(directAttempt ? { directAttempt } : {}), ...(identityAttempt !== undefined ? { identityAttempt,
        ownerLineage: { childId: claim.childId, sheets: checkpoint.soft!.sheets.slice(0, identityAttempt - 1).map(sheet => sheet.identityAssetId) } } : {}),
      storybookFeedback: checkpoint.soft?.feedback,
      photo, atlas: input.atlas, provenance, contentVersion: input.contentVersion, deadlineAt: input.deadlineAt,
      ...(compare ? { compareWith: { identityAssetId: checkpoint.first.identityAssetId, sheet: firstSheet } } : {}) });
    } catch (error) {
      if (error instanceof IdentityReviewCapacityDeferred && capacity) {
        const { retryAt } = error;
        if (retryAt !== undefined) await withBoardWizardIdentityClaim(c, reviewClaim, tx => queueCapacity(tx, retryAt));
        return null;
      }
      if (directAttempt) throw error; // No legacy emergency grant for a split question.
      if (await deferReservation(error, { requestKey: `wizard:identity-style:${compare ? 2 : 1}:${identityAssetId}`, scope: "judge", reserveMicroUsd: identityReviewReserveMicroUsd(provenance, input.contentVersion) })) return null;
      throw error;
    }
  };
  if (soft) {
    // One sheet at a time, at most three repaints. Every step is retained, so a
    // later worker slice resumes on the last sheet without paying twice. A QA trial
    // runs this same loop (its ledger already bound each sheet above); it never
    // reaches the trial's split or fictional-character questions below.
    for (;;) {
      const sheets = checkpoint.soft!.sheets, index = sheets.length, current = sheets[index - 1]!;
      demand(current.identityAssetId === claim.identityAssetId && current.avatarAssetId === claim.avatarAssetId, "Soft sheet/child differ");
      const reviewed = await review(current.identityAssetId, index > 1, false, undefined, index);
      if (!reviewed) return null;
      demand(reviewed.soft?.policy === soft.policy && reviewed.soft.attempt === index, "Soft review receipt required");
      const decision = reviewed.soft.decision;
      if ((await budget.audit(worldId)).held) return holdSoftIdentity(c, claim, "unresolved-identity", decision, index);
      const { selected, selectedReview, styleRetry } = isStorybookRender(reviewed.provenance.style.render)
        ? await storybookSelection(sheets, reviewed, review)
        : { selected: current, selectedReview: reviewed, styleRetry: false };
      if (selectedReview.soft?.decision.kind === "approve" && !styleRetry) {
        const receipt = identityGateReceiptSchema.parse({ ...selectedReview, automaticSelection: { policy: IDENTITY_SELECTION_POLICY,
          sourceFingerprint: selectedReview.fingerprint, candidates: [selected.identityAssetId], selectedIdentityAssetId: selected.identityAssetId, reason: "soft-decision" } });
        demand(identityReceiptReadyForPublication(receipt, input.contentVersion), "Approved soft sheet is not publishable");
        await withBoardWizardIdentityClaim(c, claim, async tx => {
          await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: IDENTITY_GATE_ACTION,
            entityType: "Asset", entityId: selected.identityAssetId, createdAt: new Date(), metaJson: JSON.stringify(receipt) } });
          await tx.childProfile.update({ where: { id: claim.childId }, data: selected });
          checkpoint = { ...checkpoint, selected };
          await saveCheckpoint(tx, claim.jobId, checkpoint);
        });
        return { ...claim, ...selected };
      }
      let fixes: readonly string[] = styleRetry
        ? ["Match the plate more closely. Simplify portrait detail or restore the rounded planes, with the same likeness."]
        : decision.fixes;
      if ((!styleRetry && decision.kind !== "repaint") || index > SOFT_IDENTITY_MAX_REPAINTS) {
        // owner-sheet-open/v1: a doubt goes to the owner, who approves a sheet or buys one more. Only a new photograph cannot.
        const owner = decision.kind === "needs-new-photo" ? null
          : await (await import("./owner-sheet-choice")).askOwnerAboutSheet(c, claim, sheets, firstAttempt + index);
        if (owner === "waiting") return null;
        if (!owner) return holdSoftIdentity(c, claim, decision.kind === "needs-new-photo" ? "identity-new-photo-needed"
          : decision.cause === "attempt-limit" || index > SOFT_IDENTITY_MAX_REPAINTS ? "identity-attempt-limit" : "unresolved-identity", decision, index);
        fixes = owner.fixes;
      }
      await input.preflight(); requireLocalPatchIdentityTime(input.deadlineAt, 175_000);
      const attempt = firstAttempt + index;
      // An owner may also buy one more sheet after an answer nobody could read. It has no codes to pass on.
      const feedback = checkpoint.soft!.feedback === STORYBOOK_REPAIR && parseSoftIdentityAnswer(reviewed.outcome?.rawContent, reviewed.provenance.style.render)
        ? storybookRepairFeedback(reviewed.outcome?.rawContent, index + 1, styleRetry)
        : softRepairFeedback(fixes, index + 1);
      const provenance = identityProvenanceSchema.parse({ ...reviewed.provenance,
        repair: { policy: IDENTITY_SELECTION_POLICY, feedbackSha256: boardConditioningHash(feedback) } });
      const dispatch = await (await import("./image26-dispatch")).identityDispatch(c, claim, provenance, photo, attempt,
        { policy: soft.policy, sheet: index + 1, firstIdentityAssetId: checkpoint.first.identityAssetId });
      const ok = await generateBoardWizardIdentity(c, claim, { attempt, provenance, model: dispatch.model, fingerprint: dispatch.fingerprint,
        deferReservation: error => deferReservation(error, { requestKey: `wizard:identity:${attempt}`, scope: "identity", reserveMicroUsd: 500_000 }),
        reserve: () => reserveBoardWizardIdentity(c, claim.gameId, dispatch.fingerprint, attempt),
        generate: async () => {
          const character = await c.avatars.createCharacter!({ ...dispatch.input, originalPhoto: photo, mimeType: "image/png",
            crop: provenance.crop as CropBox | null, childName: claim.childName, ageYears: claim.ageYears,
            styleRef: input.atlas, qaStyleContract: provenance.style, identityRepair: { reason: feedback },
            ...(dispatch.model === IMAGE26 ? { deferCapacity: true } : {}),
            ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt - 25_000 }) });
          return { ...character, avatarPng: await avatarDisplayFromSheet(character.sheetPng, character.sheetWidth), avatarWidth: 512, avatarHeight: 512 };
        },
        onPersisted: async (tx, ids) => {
          checkpoint = { ...checkpoint, soft: { ...checkpoint.soft!, sheets: [...checkpoint.soft!.sheets, ids] } };
          await saveCheckpoint(tx, claim.jobId, checkpoint);
          await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: IDENTITY_CANDIDATE_ACTION,
            // The deletion inventory reads {first, second}: each repaint names the sheet it replaced and itself.
            entityType: "Game", entityId: claim.gameId, metaJson: JSON.stringify({ childId: claim.childId, first: current, second: ids, policy: soft.policy, sheet: index + 1 }) } });
        },
      });
      if (!ok) return null;
      demand(checkpoint.soft!.sheets.length === index + 1, "Repainted sheet was not retained");
      claim = { ...claim, ...idsSchema.parse(checkpoint.soft!.sheets.at(-1)) };
    }
  }
  const first = await review(checkpoint.first.identityAssetId, false, !!trial && !!(checkpoint.recovery || checkpoint.second));
  if (!first) return null;
  // Known subjective findings are a reason to improve, not an operator hold.
  // Unresolved transport/billing is NOT subjective likeness and cannot spend on.
  if (!first.checks || (trial && !verifiedTrialIdentityAnswer(first)) || (await budget.audit(worldId)).held) {
    await holdBoardWizardIdentity(c, claim, "unresolved-identity"); return null;
  }
  let reason: "first-sufficient" | "best-of-two" | "budget-fallback" = "first-sufficient";
  let second: IdentityGateReceipt | undefined;
  if (!identityReceiptReadyForPublication(first, input.contentVersion) || checkpoint.second) {
    const failures: Likeness26[] = [first.checks.identity];
    let last = first;
    if (trial) {
      demand(!first.approved, "A passed first candidate cannot authorize a repair");
      for (const id of trial.repairs) {
        const expected = identityRecovery26(trial.first, failures);
        const prior = await review(id, true, true, expected.direct ? expected.attempt : undefined);
        demand(prior && !prior.approved && prior.checks && !prior.automaticSelection && verifiedTrialIdentityAnswer(prior),
          "Cannot reconstruct settled trial rejection");
        failures.push(prior.checks.identity);
        last = prior;
      }
    }
    const direct = trial && identityRecovery26(trial.first, failures).direct;
    reason = "best-of-two";
    if (!checkpoint.second) {
      // Historical selection keeps its aggregate planning floor. V12 requests
      // each real reservation so its actual base-cap refusal can activate the
      // standing $5 policy; settlement releases any unused image reservation.
      if (!localPatchFamilyForVersion(input.contentVersion)?.capabilities.integratedQuality && (await budget.audit(worldId)).remainingMicroUsd < 540_000) {
        if (localPatchFamilyForVersion(input.contentVersion)?.capabilities.refreshedIdentity) throw new LocalPatchIdentityDeferred();
        reason = "budget-fallback";
      }
      else {
        await input.preflight(); requireLocalPatchIdentityTime(input.deadlineAt, 175_000);
        const attempt = checkpoint.recovery?.nextAttempt ?? firstAttempt + 1;
        if (direct) {
          const audit = await budget.audit(worldId);
          demand(!audit.held && !audit.pendingRequestKeys.length &&
            audit.remainingMicroUsd >= 500_000 + 2 * identityReviewReserveMicroUsd(first.provenance, input.contentVersion),
          "Direct repair and both reviews must fit the authorized world budget");
        }
        const evidence = { checks: first.checks, reason: first.reason, ...(checkpoint.recovery ? { diagnosis: checkpoint.recovery.diagnosis, attempt } : {}) };
        const feedback = direct ? JSON.stringify({ policy: DIRECT_IDENTITY26, attempt, checks: last.checks })
          : checkpoint.feedback === IDENTITY_FEEDBACK_ORDER ? identityRepairFeedback(evidence) : JSON.stringify(evidence);
        const provenance = identityProvenanceSchema.parse({ ...first.provenance,
          repair: { policy: IDENTITY_SELECTION_POLICY, feedbackSha256: boardConditioningHash(feedback) } });
        const dispatch = await (await import("./image26-dispatch")).identityDispatch(c, claim, provenance, photo, attempt,
          direct ? { policy: DIRECT_IDENTITY26, attempt } : { policy: IDENTITY_SELECTION_POLICY, firstIdentityAssetId: checkpoint.first.identityAssetId });
        const ok = await generateBoardWizardIdentity(c, claim, { attempt, provenance, model: dispatch.model,
          deferReservation: error => deferReservation(error, { requestKey: `wizard:identity:${attempt}`, scope: "identity", reserveMicroUsd: 500_000 }),
          reserve: () => reserveBoardWizardIdentity(c, claim.gameId, dispatch.fingerprint, attempt),
          generate: async () => {
            const character = await c.avatars.createCharacter!({ ...dispatch.input, originalPhoto: photo, mimeType: "image/png",
              crop: provenance.crop as CropBox | null, childName: claim.childName, ageYears: claim.ageYears,
              styleRef: input.atlas, qaStyleContract: provenance.style, identityRepair: { reason: feedback },
              ...(input.deadlineAt === undefined ? {} : { deadlineAt: input.deadlineAt - 25_000 }) });
            return { ...character, avatarPng: await avatarDisplayFromSheet(character.sheetPng, character.sheetWidth), avatarWidth: 512, avatarHeight: 512 };
          },
          onPersisted: async (tx, ids) => {
            checkpoint = { ...checkpoint, second: ids };
            await saveCheckpoint(tx, claim.jobId, checkpoint);
            await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: IDENTITY_CANDIDATE_ACTION,
              entityType: "Game", entityId: claim.gameId, metaJson: JSON.stringify({ childId: claim.childId, first: checkpoint.first, second: ids }) } });
          },
        });
        if (!ok) return null;
        demand(checkpoint.second, "Second candidate was not retained");
        claim = { ...claim, ...idsSchema.parse(checkpoint.second) };
      }
    }
    if (checkpoint.second) {
      const reviewed = await review(checkpoint.second.identityAssetId, true, false, direct ? trial.attempt : undefined);
      if (!reviewed) return null;
      if (trial && !verifiedTrialIdentityAnswer(reviewed)) {
        await holdBoardWizardIdentity(c, claim, "unresolved-identity"); return null;
      }
      second = reviewed;
    }
  }
  if ((await budget.audit(worldId)).held) { await holdBoardWizardIdentity(c, claim, "unresolved-identity"); return null; }
  const winner = localPatchFamilyForVersion(input.contentVersion)?.capabilities.refreshedIdentity
    ? identityReceiptReadyForPublication(first, input.contentVersion) ? 1 : second && identityReceiptReadyForPublication(second, input.contentVersion) ? 2 : null
    : chooseIdentityCandidate(first, second);
  if (!winner && localPatchFamilyForVersion(input.contentVersion)?.capabilities.refreshedIdentity && second && checkpoint.second) {
    if (trial && trial.attempt === IDENTITY26_LIMIT) {
      await holdBoardWizardIdentity(c, claim, "identity-attempt-limit"); return null;
    }
    const diagnosis = diagnoseIdentityFailures(first, second, claim.ageYears!);
    checkpoint = { policy: IDENTITY_SELECTION_POLICY, first: checkpoint.first, ...(checkpoint.feedback ? { feedback: checkpoint.feedback } : {}),
      recovery: { nextAttempt: (checkpoint.recovery?.nextAttempt ?? firstAttempt + 1) + 1, current: checkpoint.second, diagnosis,
        failedIdentityIds: [...(checkpoint.recovery?.failedIdentityIds ?? []), checkpoint.first.identityAssetId, checkpoint.second.identityAssetId] } };
    await withBoardWizardIdentityClaim(c, claim, tx => saveCheckpoint(tx, claim.jobId, checkpoint));
    throw new LocalPatchIdentityDeferred();
  }
  if (!winner) { await holdBoardWizardIdentity(c, claim, "identity-style-review-required"); return null; }
  const selected = winner === 2 ? checkpoint.second! : checkpoint.first, selectedReview = winner === 2 ? second! : first;
  const receipt = identityGateReceiptSchema.parse({ ...selectedReview, automaticSelection: {
    policy: IDENTITY_SELECTION_POLICY, sourceFingerprint: selectedReview.fingerprint,
    candidates: selectedReview.direct ? [selected.identityAssetId]
      : [checkpoint.first.identityAssetId, ...(checkpoint.second ? [checkpoint.second.identityAssetId] : [])],
    selectedIdentityAssetId: selected.identityAssetId, reason: selectedReview.direct ? "direct-repair" : reason,
  } });
  demand(identityReceiptReadyForPublication(receipt, input.contentVersion), "Selected image is technically unusable");
  await withBoardWizardIdentityClaim(c, claim, async tx => {
    await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: IDENTITY_GATE_ACTION,
      entityType: "Asset", entityId: selected.identityAssetId, createdAt: new Date(), metaJson: JSON.stringify(receipt) } });
    await tx.childProfile.update({ where: { id: claim.childId }, data: selected });
    checkpoint = { ...checkpoint, selected };
    await saveCheckpoint(tx, claim.jobId, checkpoint);
  });
  return { ...claim, ...selected };
}

export const SOFT_FEEDBACK_ORDER = "soft-fixes/v1";
/** The judge's concrete fixes, blocking ones first, whole fixes only, inside the provider's 1,200-character window. */
export function softRepairFeedback(fixes: readonly string[], attempt: number): string {
  const out = { order: SOFT_FEEDBACK_ORDER, attempt, fixes: [] as string[] };
  for (const fix of fixes) {
    if (JSON.stringify({ ...out, fixes: [...out.fixes, fix] }).length > IDENTITY_FEEDBACK_MAX) break;
    out.fixes.push(fix);
  }
  return JSON.stringify(out);
}

/** Stop spending and tell the team. A hold is never an approval; nothing is shown to the parent as ready. */
async function holdSoftIdentity(c: Container, claim: BoardWizardIdentityClaim,
    reason: "unresolved-identity" | "identity-attempt-limit" | "identity-new-photo-needed", decision: IdentitySheetDecision, sheet: number): Promise<null> {
  await holdBoardWizardIdentity(c, claim, reason);
  // Team notice only: codes and feature names, never the child's name, photo or the judge's free text.
  const { sendAdminAlert } = await import("../admin-alert.service");
  await sendAdminAlert(c, { gameId: claim.gameId, kind: "held-for-review", problems: [
    `${decision.policy}: ${reason} at sheet ${sheet} of ${SOFT_IDENTITY_MAX_REPAINTS + 1} (${decision.kind}, ${decision.cause})`,
    ...(decision.findings.length ? [`findings: ${decision.findings.join(", ")}`] : []),
  ] }).catch((e: unknown) => console.error(`[admin-alert] ${claim.gameId}:`, e));
  return null;
}

/** Both visual reviews feed a durable changed strategy, never a false pass. */
export function diagnoseIdentityFailures(first: IdentityGateReceipt, second: IdentityGateReceipt, age: number): string {
  const faults = [first, second].map(r => ({ checks: r.checks, evidence: r.reason }));
  const identity = [first, second].some(r => r.checks?.identity !== "pass");
  const body = [first, second].some(r => r.checks?.age !== "pass");
  return JSON.stringify({ phase: "diagnose-after-two", observations: faults,
    strategy: [
      ...(identity ? ["Construct the face silhouette, eye spacing, nose/mouth and hairline from the original photo FIRST. Resolve those landmark relationships before adding local paint. Never interpolate with an atlas face. Reduce style simplification whenever it removes the child's distinctive features."] : []),
      ...(body ? ["Build a new skeleton and torso for the explicit age " + age + " independently of the photo body and atlas people. Correct standing height, limb length and head-to-body ratio before adding clothes. Retain facial identity."] : []),
      "Reconstruct all four complete views from the same identity/anatomy plan, then add matte paint and neutral clothing. Use the located evidence above to change the construction, not simply repeat the last drawing.",
    ] });
}

/**
 * v16 identity feedback, sized for the provider's window: the strategy (what to
 * change: face construction, the body for the explicit age, four complete
 * views), then the check codes, then the reviewers' evidence. Only the evidence
 * is shortened, from its end, so the strategy always arrives whole.
 */
export function identityRepairFeedback(input: { checks: unknown; reason: string; diagnosis?: string; attempt?: number }): string {
  let strategy: string[] = [], candidates: unknown[] = [], reasons = [input.reason];
  if (input.diagnosis) try {
    const diagnosis = JSON.parse(input.diagnosis) as { strategy?: unknown; observations?: unknown };
    if (Array.isArray(diagnosis?.strategy)) strategy = diagnosis.strategy.filter((item): item is string => typeof item === "string");
    if (Array.isArray(diagnosis?.observations)) {
      candidates = diagnosis.observations.map((o: { checks?: unknown }) => o?.checks ?? null);
      const evidence = diagnosis.observations.map((o: { evidence?: unknown }) => typeof o?.evidence === "string" ? o.evidence : "").filter(Boolean);
      if (evidence.length) reasons = evidence;
    }
  } catch { /* An unreadable diagnosis adds no strategy; the checks and evidence still go. */ }
  const head = { order: IDENTITY_FEEDBACK_ORDER, ...(input.attempt ? { attempt: input.attempt } : {}), strategy,
    checks: input.checks ?? null, ...(candidates.length ? { candidates } : {}) };
  const size = (evidence: string) => JSON.stringify({ ...head, evidence }).length;
  let evidence = reasons.join(" | ");
  while (evidence && size(evidence) > IDENTITY_FEEDBACK_MAX) evidence = evidence.slice(0, Math.max(0, evidence.length - (size(evidence) - IDENTITY_FEEDBACK_MAX)));
  return JSON.stringify({ ...head, evidence });
}
