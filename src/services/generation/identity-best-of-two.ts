import { localPatchFamilyForVersion } from "../../domain/scene/local-patch-family";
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
import { fenceBoardWizardIdentityClaim, generateBoardWizardIdentity, holdBoardWizardIdentity, withBoardWizardIdentityClaim, type BoardWizardIdentityClaim } from "./board-wizard-identity-lifecycle";
import { IDENTITY_GATE_ACTION, IDENTITY_SELECTION_POLICY, identityGateReceiptSchema, identityProvenanceSchema,
  identityReceiptReadyForPublication, identityReviewReserveMicroUsd, reviewBoardWizardIdentity, type IdentityGateReceipt } from "./board-wizard-identity-gate";
import { LocalPatchIdentityDeferred, requireLocalPatchIdentityTime } from "./local-patch-identity";
import { boardConditioningHash } from "./board-conditioned-source";
import { activateLocalPatchEmergencyBudget, deferLocalPatchIdentityAtAuthorizedCap } from "./local-patch-budget-recovery";
import { WorldBudgetError, type WorldReservationInput } from "./world-budget";

/** v16 identity feedback: the repair strategy, then the check codes, then the
 * reviewers' evidence, sized for the provider's 1,200-character feedback window.
 * The historical order put long evidence first, so a cut could drop the strategy. */
export const IDENTITY_FEEDBACK_ORDER = "strategy-first/v1";
export const IDENTITY_FEEDBACK_MAX = 1200;
const idsSchema = z.object({ identityAssetId: z.string().min(1), avatarAssetId: z.string().min(1) }).strict();
const checkpointSchema = z.object({ policy: z.literal(IDENTITY_SELECTION_POLICY), first: idsSchema,
  second: idsSchema.optional(), selected: idsSchema.optional(),
  /** Chosen when the checkpoint is created and kept for every later attempt. */
  feedback: z.literal(IDENTITY_FEEDBACK_ORDER).optional(),
  recovery: z.object({ nextAttempt: z.number().int().min(3), current: idsSchema, diagnosis: z.string(), failedIdentityIds: z.array(z.string()) }).strict().optional() }).strict();
type Checkpoint = z.infer<typeof checkpointSchema>;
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

/** Historical v9/v10 retain their bounded two-candidate selection. V11 requires
 * actual identity/age pass and diagnoses failed candidates before another
 * budgeted attempt. The first candidate remains retained across worker slices. */
export async function selectBestIdentity(c: Container, initialClaim: BoardWizardIdentityClaim, input: {
  atlas: Buffer; contentVersion: 9 | 10 | 11 | 12 | 13; deadlineAt?: number; initialIdentityAttempt?: number; preflight(): Promise<void>;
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
  const expectedCurrent = checkpoint.selected ?? checkpoint.second ?? checkpoint.recovery?.current ?? checkpoint.first;
  demand(expectedCurrent.identityAssetId === claim.identityAssetId && expectedCurrent.avatarAssetId === claim.avatarAssetId, "Checkpoint/child differ");
  if (checkpoint.selected) return claim; // Enrollment rechecks selection, pixels and billing.
  if (!saved) await withBoardWizardIdentityClaim(c, claim, tx => saveCheckpoint(tx, claim.jobId, checkpoint));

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
  const review = async (ids: z.infer<typeof idsSchema>, compare = false) => {
    const trial = env().QA_IMAGE26_TRIAL;
    const painted = await c.db.auditLog.findFirst({ where: { action: "sheet:painted", entityType: "Asset", entityId: ids.identityAssetId }, orderBy: { createdAt: "desc" } });
    const provenance = identityProvenanceSchema.parse(JSON.parse(painted?.metaJson ?? "{}").identityProvenance);
    try {
      return await reviewBoardWizardIdentity({ db: c.db, apiKey: env().OPENAI_API_KEY!, budget,
      ...(trial ? { beforeTrialReviewSend: async (request: WorldReservationInput) => {
        const { trialSpendConfirmed } = await import("./image26-financial");
        await withBoardWizardIdentityClaim(c, claim, async tx => {
          demand(await trialSpendConfirmed(tx, claim.gameId, "AVATAR_GENERATING", request),
            "Trial identity review financial authority changed");
        });
        await (await import('./qa-trial-stop')).requireQaTrialSend(c.db, trial, claim.gameId);
      } } : {}),
      beforeDispatch: async () => { await input.preflight(); requireLocalPatchIdentityTime(input.deadlineAt, provenance.style.version === "board-matched-identity/v6" ? 205_000 : 115_000);
        await withBoardWizardIdentityClaim(c, claim, async () => undefined); },
      write: work => withBoardWizardIdentityClaim(c, claim, work),
    }, { gameId: claim.gameId, identityAssetId: ids.identityAssetId, sheet: compare ? await readAssetBuffer(c, ids.identityAssetId) : firstSheet,
      photo, atlas: input.atlas, provenance, contentVersion: input.contentVersion, deadlineAt: input.deadlineAt,
      ...(compare ? { compareWith: { identityAssetId: checkpoint.first.identityAssetId, sheet: firstSheet } } : {}) });
    } catch (error) {
      if (await deferReservation(error, { requestKey: `wizard:identity-style:${compare ? 2 : 1}:${ids.identityAssetId}`, scope: "judge", reserveMicroUsd: identityReviewReserveMicroUsd(provenance, input.contentVersion) })) return null;
      throw error;
    }
  };
  const first = await review(checkpoint.first);
  if (!first) return null;
  // Known subjective findings are a reason to improve, not an operator hold.
  // Unresolved transport/billing is NOT subjective likeness and cannot spend on.
  if (!first.checks || (await budget.audit(worldId)).held) {
    await holdBoardWizardIdentity(c, claim, "unresolved-identity"); return null;
  }
  let reason: "first-sufficient" | "best-of-two" | "budget-fallback" = "first-sufficient";
  let second: IdentityGateReceipt | undefined;
  if (!identityReceiptReadyForPublication(first, input.contentVersion) || checkpoint.second) {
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
        const evidence = { checks: first.checks, reason: first.reason, ...(checkpoint.recovery ? { diagnosis: checkpoint.recovery.diagnosis, attempt: checkpoint.recovery.nextAttempt } : {}) };
        const feedback = checkpoint.feedback === IDENTITY_FEEDBACK_ORDER ? identityRepairFeedback(evidence) : JSON.stringify(evidence);
        const attempt = checkpoint.recovery?.nextAttempt ?? firstAttempt + 1;
        const provenance = identityProvenanceSchema.parse({ ...first.provenance,
          repair: { policy: IDENTITY_SELECTION_POLICY, feedbackSha256: boardConditioningHash(feedback) } });
        const dispatch = await (await import("./image26-dispatch")).identityDispatch(c, claim, provenance, photo, attempt,
          { policy: IDENTITY_SELECTION_POLICY, firstIdentityAssetId: checkpoint.first.identityAssetId });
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
      const reviewed = await review(checkpoint.second, true);
      if (!reviewed) return null;
      second = reviewed;
    }
  }
  if ((await budget.audit(worldId)).held) { await holdBoardWizardIdentity(c, claim, "unresolved-identity"); return null; }
  const winner = localPatchFamilyForVersion(input.contentVersion)?.capabilities.refreshedIdentity
    ? identityReceiptReadyForPublication(first, input.contentVersion) ? 1 : second && identityReceiptReadyForPublication(second, input.contentVersion) ? 2 : null
    : chooseIdentityCandidate(first, second);
  if (!winner && localPatchFamilyForVersion(input.contentVersion)?.capabilities.refreshedIdentity && second && checkpoint.second) {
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
    candidates: [checkpoint.first.identityAssetId, ...(checkpoint.second ? [checkpoint.second.identityAssetId] : [])],
    selectedIdentityAssetId: selected.identityAssetId, reason,
  } });
  demand(identityReceiptReadyForPublication(receipt, input.contentVersion), "Selected image is technically unusable");
  await withBoardWizardIdentityClaim(c, claim, async tx => {
    await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: IDENTITY_GATE_ACTION,
      entityType: "Asset", entityId: selected.identityAssetId, metaJson: JSON.stringify(receipt) } });
    await tx.childProfile.update({ where: { id: claim.childId }, data: selected });
    checkpoint = { ...checkpoint, selected };
    await saveCheckpoint(tx, claim.jobId, checkpoint);
  });
  return { ...claim, ...selected };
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
