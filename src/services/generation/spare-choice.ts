import type { Prisma } from "@prisma/client";
import { playerArtReviewOf } from "./identity-source-release";
import { z } from "zod";
import { boardSpareFailure, canChooseSpare, DISTINCT_SPARE_PAIR, sameSparePair, spareCapacity, spareFailure, spareFailureSchema } from "../../domain/generation/spare-choice";
import { chooseSpareRoute } from "../../domain/generation/planner/decide";
import { auditWorldBudget, getMatchingUnknownContinuationApproval } from "../../domain/generation/world-budget";
import { paidSpareRefusal } from "../../domain/generation/spare-choice";
import { PLAYER_ART_FINAL_CHOICE_V3, warrantsInterruptedSpare } from "../../domain/generation/player-art-faults";
import { createHash } from "node:crypto";
import { worldOfBoard } from "../../../content/worlds";
import { isQaPlacementSet, registeredSpares } from "../../../content/detectives/spare-release";
import { cropOf } from "../../domain/scene/local-patch-hides";
import { sourcePlacementCanonical as canonical, sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { spareSceneVersion, type SpareRelease } from "../../domain/scene/spare-placement";
import { readSingleVisualReview } from "../../domain/generation/single-visual-review";
import { readSubjectAnswerV2, SUBJECT_POLICY_V2, SUBJECT_READER_V2 } from "../../domain/generation/subject-policy";
import { locatedDefects } from "../../domain/generation/subject-painter";
import { authoredLocalPatchReviewBinding } from "./local-patch-authored-return";
import { qualityStageRaw, readPlayerArtStageDetails, subjectStageRaw, verifiedDualStage, type DualReviewProof } from "./local-patch-dual-evidence";
import { boardSpareReleasesOf } from "./board-spare-release";
import type { TrustedSourcePlacementContext } from "./source-placement-release";
import type { LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";

export const SPARE_FIRST = "local-patch:spare-first/v1", SPARE_CHOICE = "local-patch:spare-choice/v1";
export const SPARE_IDENTITY_CORRECTION = "local-patch:spare-identity-correction/v1";
const actionId = (gameId: string, action: string, release: SpareRelease) =>
  "aud_spare_" + hash([gameId, action, release.sha256, release.profile.hideId]);
type Reader = Pick<Prisma.TransactionClient, "auditLog">;
export const BOARD_SPARE_CHOICE = "local-patch:board-spare-used/v1";
const boardClaimId = (gameId: string, release: SpareRelease) => "aud_board_spare_used_" +
  hash([gameId, spareSceneVersion(release.profile), release.profile.boardId]);
const claimMeta = (choice: SpareChoice) => canonical({ digest: choice.choiceSha256 });
type Row = { id:string; status:string; attempts:number; judgeJson:string|null };
const identityCheck = z.enum(["photoLikeness", "canonicalAgreement", "perceivedAge"]);
const evidenceDigest = z.string().regex(/^[a-f0-9]{64}$/);
const identityCorrectionSchema = z.object({ imageSha256: evidenceDigest, reviewFingerprint: evidenceDigest,
  codes: z.array(identityCheck).min(1).max(identityCheck.options.length), located: z.array(z.string().min(13).max(322)).min(1).max(4),
}).strict().refine(correction => new Set(correction.codes).size === correction.codes.length &&
  correction.located.every(line => correction.codes.some(code => line.startsWith(`${code}: `))));
const correctionReceiptSchema = z.object({ choiceSha256: evidenceDigest, correction: identityCorrectionSchema }).strict();
// An interruption has neither pixels nor a judgment. Do not manufacture a
// first rejection or make this marker usable by the two-rejection readers.
const interruptedFirst = z.strictObject({
  kind: z.literal("interrupted-first/v1"), attempt: z.literal(1), authorizationSha256: evidenceDigest,
  hideId: z.string(), rowId: z.string(), renderRequestKey: z.string(), renderFingerprint: evidenceDigest,
  imageSha256: z.null(), reviewRequestKey: z.null(),
});
const choiceSchema = z.object({ first: z.union([spareFailureSchema, interruptedFirst]), second: spareFailureSchema, requestKey: z.string(),
  placementId: z.string(), gameId: z.string(), releaseSha256: z.string(), choiceSha256: z.string(),
  pairPolicy: z.literal(DISTINCT_SPARE_PAIR).optional() }).strict();
export type SpareChoice = z.infer<typeof choiceSchema>;
export type SpareIdentityCorrection = z.infer<typeof identityCorrectionSchema>;

async function immutable(tx: Reader, gameId: string, action: string, release: SpareRelease, value: unknown) {
  const id = actionId(gameId, action, release), metaJson = canonical(value);
  const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType:"SYSTEM", action, entityType:"Game", entityId:gameId, metaJson } });
  if (row.metaJson !== metaJson || row.entityId !== gameId || row.action !== action ||
    row.actorType !== "SYSTEM" || row.actorId !== null || row.entityType !== "Game") throw Error("SPARE: conflicting decision");
}
async function read(db: Reader, gameId: string, action: string, release: SpareRelease) {
  const row = await db.auditLog.findUnique({ where:{ id:actionId(gameId, action, release) } });
  if (!row) return null;
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.entityType !== "Game" || row.entityId !== gameId
    || row.action !== action || !row.metaJson) throw Error("SPARE: foreign decision");
  const data: unknown = JSON.parse(row.metaJson);
  if (canonical(data) !== row.metaJson || !data) throw Error("SPARE: noncanonical decision");
  return data;
}
const replacementKey = ({profile:p}: SpareRelease) => [p.hideId,p.replacement.pose,"render",3].join(":");
export async function verifiedClosedSpareReview(tx: Prisma.TransactionClient, gameId: string, row: Row) {
  const proof = JSON.parse(row.judgeJson!).boardReview.dual as DualReviewProof;
  return !!await verifiedDualStage(tx, gameId + ":board-wizard", proof.quality, "scene-quality",
    { allowSingle: true, authoredReviewBinding: authoredLocalPatchReviewBinding(proof) });
}

// Called inside the attempt-2 CAS. Only the refusal actually superseded by
// that paint can count. Never search past reviews for a convenient pair.
export async function rememberFirstRefusal(tx: Prisma.TransactionClient, gameId: string, release: SpareRelease,
  row: Row, hide: LocalPatchHide) {
  const first = release.profile.version === "spare-placement/v2"
    ? boardSpareFailure(row, gameId, hide.id, hide.pose, release.profile.sceneVersion)
    : spareFailure(row, gameId, hide.id, hide.pose);
  if (first?.attempt !== 1 || hide.id !== release.profile.hideId) return;
  if (first.kind === "exhausted-review" && !await verifiedClosedSpareReview(tx, gameId, row)) return;
  await immutable(tx,gameId,SPARE_FIRST,release,first);
}

export async function readSpareChoice(db: Reader, gameId: string, release: SpareRelease): Promise<SpareChoice | null> {
  const saved = await read(db,gameId,SPARE_CHOICE,release);
  if (!saved) return null;
  const choice = choiceSchema.parse(saved);
  const { choiceSha256, ...body } = choice, { first, second } = body;
  if (choiceSha256 !== hash(body) || body.gameId !== gameId || body.placementId !== release.profile.placementId
    || first.hideId !== release.profile.hideId
    || body.pairPolicy && !await playerArtReviewOf(db, gameId)
    || body.releaseSha256 !== release.sha256 || hash(release.profile) !== release.sha256
    || body.requestKey !== replacementKey(release))
    throw Error("SPARE: invalid immutable choice");
  const previous = await read(db,gameId,SPARE_FIRST,release);
  if (first.kind === "interrupted-first/v1") {
    const record = await db.auditLog.findUnique({ where: { id: "auto-image-" + first.authorizationSha256 } });
    if (previous !== null || body.pairPolicy !== DISTINCT_SPARE_PAIR || release.profile.version !== "spare-placement/v2" ||
        first.rowId !== second.rowId || first.hideId !== second.hideId || second.attempt !== 2 ||
        second.kind !== "placement-defect" || first.renderRequestKey !== second.renderRequestKey.replace(/:render:2$/, ":render:1") ||
        record?.actorType !== "SYSTEM" || record.actorId !== null || record.entityType !== "Game" ||
        record.entityId !== gameId || !record.metaJson ||
        createHash("sha256").update(record.metaJson).digest("hex") !== first.authorizationSha256)
      throw Error("SPARE: invalid interrupted primary");
    const proof = JSON.parse(record.metaJson);
    if (proof.gameId !== gameId || proof.policyId !== record.action || proof.variantId !== first.rowId ||
        proof.requestKey !== first.renderRequestKey || proof.operationFingerprint !== first.renderFingerprint)
      throw Error("SPARE: interrupted primary no longer matches");
  } else if (!sameSparePair(first,second,body.pairPolicy) || hash(first) !== hash(previous))
    throw Error("SPARE: invalid immutable pair");
  if (release.profile.version === "spare-placement/v2") {
    const claim = await db.auditLog.findUnique({ where: { id: boardClaimId(gameId, release) } });
    if (claim?.actorType !== "SYSTEM" || claim.actorId !== null || claim.entityType !== "Game" ||
      claim.entityId !== gameId || claim.action !== BOARD_SPARE_CHOICE || claim.metaJson !== claimMeta(choice))
      throw Error("SPARE: missing exact board claim");
  }
  return choice;
}

// A separate receipt keeps the existing choice and board-claim formats readable by older workers.
export async function readSpareIdentityCorrection(db: Reader, gameId: string, release: SpareRelease, choice: SpareChoice, identitySha256: string) {
  if (release.profile.version !== "spare-placement/v2" || choice.second.kind === "exhausted-review") return undefined;
  const saved = await read(db, gameId, SPARE_IDENTITY_CORRECTION, release);
  if (!saved) return undefined;
  const { choiceSha256, correction } = correctionReceiptSchema.parse(saved);
  if (choice.gameId !== gameId || choice.releaseSha256 !== release.sha256 || choiceSha256 !== choice.choiceSha256 ||
    correction.imageSha256 !== choice.second.imageSha256 || correction.reviewFingerprint !== choice.second.reviewFingerprint)
    throw Error("SPARE: identity correction differs from the reviewed paint");
  if (choice.second.identitySha256 !== identitySha256) throw Error("SPARE: identity correction belongs to a different sheet");
  return correction;
}

/** Most boards have no spare choice. Find the exact expected receipts in a
 * single read and authenticate only the choices that were actually written. */
export async function readSpareChoices(db: Reader, gameId: string, releases: readonly SpareRelease[]) {
  const choices = new Map<string, SpareChoice>();
  if (!releases.length) return choices;
  const expected = new Map(releases.map(release => [actionId(gameId, SPARE_CHOICE, release), release]));
  const hits = await db.auditLog.findMany({ where: { id: { in: [...expected.keys()] } }, select: { id: true } });
  for (const hit of hits) {
    const release = expected.get(hit.id)!;
    const choice = await readSpareChoice(db, gameId, release);
    if (choice) choices.set(release.sha256, choice);
  }
  return choices;
}

/** A missed authorization is not evidence that a pinned spare is taken.
 * Re-read the board's authenticated claim because the same review transaction
 * may have granted it to a different hide. */
export async function spareProvenUnavailable(db: Reader, gameId: string, hideId: string, releases: readonly SpareRelease[]) {
  const pinned = releases.find(entry => entry.profile.hideId === hideId);
  if (!pinned) return true;
  if (pinned.profile.version !== "spare-placement/v2") return false;
  const peers = releases.filter(entry => entry !== pinned && entry.profile.version === "spare-placement/v2" &&
    entry.profile.boardId === pinned.profile.boardId && spareSceneVersion(entry.profile) === spareSceneVersion(pinned.profile));
  return (await readSpareChoices(db, gameId, peers)).size === 1;
}

// Capture the correction while paint 2 and its final review still own the row.
// A different position must use its own plan. Only the identity findings travel.
async function confirmedIdentityCorrection(tx: Prisma.TransactionClient, gameId: string, row: Row,
  second: SpareChoice["second"], review: { imageSha256: string; placement: TrustedSourcePlacementContext },
  playerArtPolicy: Awaited<ReturnType<typeof playerArtReviewOf>>): Promise<SpareIdentityCorrection | null> {
  if (second.kind === "exhausted-review" || review.imageSha256 !== second.imageSha256) return null;
  const proof = JSON.parse(row.judgeJson!).boardReview.dual as DualReviewProof;
  const { subject, quality } = proof;
  if (subject?.reader !== SUBJECT_READER_V2 || subject.subjectPolicy !== SUBJECT_POLICY_V2 || subject.readFault ||
    subject.requestKey !== second.reviewRequestKey || subject.fingerprint !== second.reviewFingerprint || subject.raw !== quality.raw ||
    !identityCheck.options.some(code => subject.failedChecks?.includes(code)) || readSingleVisualReview(quality.raw)?.doubt !== false) return null;

  const { subjectPlanOfHide, subjectPlanSha256, subjectUpgradeOf } = await import("./subject-enrollment");
  const plan = subjectPlanOfHide(second.hideId, review.placement.sceneVersion, review.placement);
  const upgrade = await subjectUpgradeOf(tx, gameId);
  if (!plan || !upgrade || upgrade.identitySha256 !== second.identitySha256 || upgrade.photoSha256 !== subject.photoSha256 ||
    subject.planSha256 !== subjectPlanSha256(plan) || quality.subjectBundle?.photoSha256 !== subject.photoSha256 ||
    quality.subjectBundle.planSha256 !== subject.planSha256 || quality.subjectBundle.subjectPolicy !== subject.subjectPolicy) return null;
  const reading = readSubjectAnswerV2(subjectStageRaw(subject), { hideId: second.hideId, ageYears: upgrade.ageYears, plan }, playerArtPolicy);
  if (!reading.ok || reading.disposition !== "repair") return null;
  const codes = identityCheck.options.filter(code => reading.checks[code] === "fail" && subject.failedChecks?.includes(code));
  const located = locatedDefects(reading.faults, codes);
  if (!codes.length || !located.length || !await verifiedClosedSpareReview(tx, gameId, row)) return null;
  return identityCorrectionSchema.parse({ imageSha256: second.imageSha256, reviewFingerprint: second.reviewFingerprint, codes, located });
}

// The ordinary board review already owns the game and worker lease fences.
// Commit the decision together with the second FAILED write, before any
// reservation. No fourth key, cap change, new review entitlement or free pass.
export async function chooseAfterReview(tx: Prisma.TransactionClient, gameId: string, release: SpareRelease,
  row: Row, hide: LocalPatchHide, review: { imageSha256: string; placement: TrustedSourcePlacementContext }) {
  if (row.attempts !== 2 || hide.id !== release.profile.hideId) return;
  const generic = release.profile.version === "spare-placement/v2";
  const second = generic ? boardSpareFailure(row,gameId,hide.id,hide.pose,spareSceneVersion(release.profile))
    : spareFailure(row,gameId,hide.id,hide.pose);
  if (!second) return;
  const raw = await read(tx,gameId,SPARE_FIRST,release);
  if (!raw && (!generic || second.kind !== "placement-defect")) return;
  if (second.kind === "exhausted-review" && !await verifiedClosedSpareReview(tx, gameId, row)) return;
  const { singleMediumReviewPolicyOf } = await import("./single-medium-policy");
  const { detectiveFamilyV2Of } = await import("./source-family-scope");
  const { image26EnrollmentOf } = await import("./image26-enrollment");
  const family = generic ? null : await detectiveFamilyV2Of(tx,gameId);
  const pin = await image26EnrollmentOf(tx,gameId);
  const digest = family?.sparePlacementSha256;
  const genericAuthorized = generic && pin && worldOfBoard(release.profile.boardId)?.slug === pin.world &&
    await boardSpareReleasesOf(tx, gameId).then(entries =>
    entries.some(entry => entry.sha256 === release.sha256));
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(gameId + ":board-wizard");
  const policy = await singleMediumReviewPolicyOf(tx,gameId);
  if (!ledger || !(generic ? genericAuthorized : digest) || policy?.identitySha256 !== second.identitySha256 ||
      policy.worldCapMicroUsd !== 6_000_000 || policy.sceneVersion !== spareSceneVersion(release.profile) ||
      pin?.version !== policy.sceneVersion || policy.worldId !== ledger.snapshot.worldId) return;
  const { countIsolated } = await import("./isolated-failures");
  const counted = await countIsolated(tx, ledger.snapshot,
    { hideId: hide.id, variantId: row.id, imageSha256: second.imageSha256 });
  const room = auditWorldBudget(ledger.snapshot, policy.worldCapMicroUsd, counted);
  const { profile } = release;
  const playerArt = await playerArtReviewOf(tx, gameId);
  const pairPolicy = playerArt ? DISTINCT_SPARE_PAIR : undefined;
  let first: SpareChoice["first"];
  if (raw) first = spareFailureSchema.parse(raw);
  else {
    // The ordinary best-picture choice ran first. A failure on the only
    // available primary still has to be material and fully paid.
    const j = JSON.parse(row.judgeJson!);
    const proof = j.boardReview.dual as DualReviewProof;
    const key = [hide.id, hide.pose, "render", 1].join(":");
    const approval = getMatchingUnknownContinuationApproval(ledger.snapshot, key);
    const { confirmedImageReservation } = await import("./image-interruption-reservation");
    if (!playerArt || !proof.subject || proof.quality.playerArtContext !== PLAYER_ART_FINAL_CHOICE_V3 ||
        approval?.version !== "world-automatic-image-recovery/v1" || second.attempt !== 2 ||
        second.imageSha256 !== review.imageSha256 || readSingleVisualReview(proof.quality.raw)?.doubt !== false ||
        !paidSpareRefusal(second, ledger.snapshot.requests) ||
        ledger.snapshot.requests.some(r => r.requestKey.startsWith(hide.id + ":") &&
          /:(render:([3-9]|\d{2,})(:send:\d+)?|self-repair:\d+)$/.test(r.requestKey)) ||
        !await confirmedImageReservation(tx, gameId, ledger.snapshot, key) || !await verifiedClosedSpareReview(tx,gameId,row)) return;
    if (!warrantsInterruptedSpare(qualityStageRaw(proof.quality), hide.id,
      readPlayerArtStageDetails(proof.quality, hide.id), !!proof.subject.failedChecks?.length,
      j.verdict?.childComplete === "fail")) return;
    first = interruptedFirst.parse({ kind: "interrupted-first/v1", attempt: 1, hideId: hide.id, rowId: row.id,
      renderRequestKey: key, renderFingerprint: approval.operationFingerprint, authorizationSha256: approval.authorizationSha256,
      imageSha256: null, reviewRequestKey: null });
  }
  if (!chooseSpareRoute({
    enabled: generic ? genericAuthorized === true : isQaPlacementSet(digest) && family?.worldSlug === "journey",
    authorized: spareCapacity(room) && (generic ? genericAuthorized === true :
      pin?.world === "journey" && pin.level === "detectives" && pin.version === 13 && !!digest &&
      registeredSpares(digest).some(entry => entry.sha256 === release.sha256 && entry.sha256 === hash(profile))),
    ...(first.kind === "interrupted-first/v1" ? { interruptedFirst: true, refused: 1 } :
      { refused: new Set([first.imageSha256,second.imageSha256]).size }),
    differentGeometry: hash(cropOf(hide)) === hash(profile.originalCrop) &&
      (hide.left !== profile.replacement.left || hide.top !== profile.replacement.top),
    compatible: hide.targetId === profile.targetId && (first.kind === "interrupted-first/v1" ||
      canChooseSpare(first,second,ledger.snapshot.requests,pairPolicy)),
    alreadySelected: !!await readSpareChoice(tx,gameId,release),
    approved: row.status !== "FAILED",
  })) return;
  const body = { gameId, releaseSha256:release.sha256, placementId:release.profile.placementId,
    first, second, requestKey:replacementKey(release), ...(pairPolicy ? { pairPolicy } : {}) };
  const choice = { ...body, choiceSha256: hash(body) };
  if (generic) {
    const id = boardClaimId(gameId, release), metaJson = claimMeta(choice);
    const claim = await tx.auditLog.upsert({ where: { id }, update: {}, create: { id, actorType: "SYSTEM",
      entityType: "Game", entityId: gameId, action: BOARD_SPARE_CHOICE, metaJson } });
    if (claim.actorType !== "SYSTEM" || claim.actorId !== null || claim.entityType !== "Game" ||
      claim.entityId !== gameId || claim.action !== BOARD_SPARE_CHOICE) throw Error("SPARE: invalid board claim");
    if (claim.metaJson !== metaJson) return;
  }
  await immutable(tx,gameId,SPARE_CHOICE,release,choice);
  const correction = generic ? await confirmedIdentityCorrection(tx, gameId, row, second, review, playerArt) : null;
  if (correction) await immutable(tx, gameId, SPARE_IDENTITY_CORRECTION, release, { choiceSha256: choice.choiceSha256, correction });
  return choice;
}
