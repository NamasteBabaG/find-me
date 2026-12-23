import { db, prepare, state } from "./image26-fixture";
import { afterEach, expect, it, vi } from "vitest";
import { BACKGROUND_REVIEW_TRANSPORT } from "../../../domain/generation/background-review-round";
import { PLAYER_ART_FAULT_SEVERITY, PLAYER_ART_FINAL_CHOICE } from "../../../domain/generation/player-art-faults";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { SUBJECT_POLICY_V2, SUBJECT_POLICY_VERSION, SUBJECT_READER_V2 } from "../../../domain/generation/subject-policy";
import { SUBJECT_QUALITY_BUNDLE_VERSION } from "../../../domain/generation/subject-quality-bundle";
import { TARGET_HEAD_RETURN_VERSION } from "../../../domain/generation/target-head-return";
import { SINGLE_MEDIUM_REVIEW_POLICIES } from "../../../domain/generation/visual-review-policy";
import type { WorldBudgetRequest, WorldBudgetSnapshot } from "../../../domain/generation/world-budget";
import { sourcePlacementSha256 as hash } from "../../../domain/scene/source-placement-release";
import * as evidence from "../local-patch-dual-evidence";
import * as medium from "../single-medium-policy";
import { resolveLocalPatchBoardsForGame } from "../source-placement-release";
import { BOARD_SPARE_CHOICE, chooseAfterReview, readSpareChoice, readSpareIdentityCorrection, rememberFirstRefusal,
  SPARE_CHOICE, SPARE_FIRST, SPARE_IDENTITY_CORRECTION } from "../spare-choice";
import * as subject from "../subject-enrollment";
import { DUAL_VISUAL_REVIEW_V3 } from "../visual-review-release";

afterEach(() => vi.restoreAllMocks());

type Finding = "identity" | "placement-only" | "doubt" | "read-fault" | "unreadable-subject" | "exhausted-review";
const located = "The drawn jaw has a materially different shape from the approved illustration.";
const observed = { status: "pass", observation: "Controlled observation on the synthetic drawing." };
const paintActions = [BOARD_SPARE_CHOICE, SPARE_CHOICE, SPARE_IDENTITY_CORRECTION];

function settled(requestKey: string, scope: "image" | "judge", operationFingerprint: string): WorldBudgetRequest {
  return { requestKey, scope, operationFingerprint, reserveMicroUsd: 150_000, state: "settled", origin: "reserved", conflicts: [], unknownReasons: [],
    evidence: { providerNamespace: "openai:find-me-existing", providerRequestId: "synthetic-" + operationFingerprint,
      usageId: operationFingerprint, model: scope === "image" ? "gpt-image-2.6-sunburst" : "gpt-6.1-sol",
      rawUsage: { input_tokens: 100 }, amountMicroUsd: 15_000, costBasis: "provider-billed" } };
}

async function fixture() {
  state.face = true;
  state.review = "soft-v2";
  state.playerArtView = PLAYER_ART_FINAL_CHOICE;
  const { gameId, claim } = await prepare(undefined, "journey", false);
  const worldId = `${gameId}:board-wizard`;
  const placement = await resolveLocalPatchBoardsForGame(db, gameId, 12);
  const hideId = "newyork-v12-1";
  const release = placement.spares!.find(entry => entry.release.profile.hideId === hideId)!.release;
  const hide = placement.boards.find(board => board.board === release.profile.boardId)!.hides.find(entry => entry.id === hideId)!;
  const plan = subject.subjectPlanOfHide(hideId, 12, placement)!;
  const photoSha256 = hash("synthetic-source-photo"), identitySha256 = hash("synthetic-approved-sheet");
  const planSha256 = subject.subjectPlanSha256(plan), geometrySha256 = hash("synthetic-geometry");
  const binding = { version: SUBJECT_QUALITY_BUNDLE_VERSION, photoSha256, planSha256, subjectPolicy: SUBJECT_POLICY_V2 };
  const enrollment = subject.subjectUpgradeReceiptSchema.parse({ version: subject.SUBJECT_UPGRADE_VERSION, gameId, ownerId: claim.ownerId,
    subjectPolicy: SUBJECT_POLICY_VERSION, continuityTransport: BACKGROUND_REVIEW_TRANSPORT, reviewRecovery: subject.SUBJECT_REVIEW_RECOVERY,
    dualReviewRelease: DUAL_VISUAL_REVIEW_V3, photoAssetId: claim.photoAssetId, photoSha256,
    identityAssetId: "synthetic-sheet", identitySha256, ageYears: claim.ageYears, operatorId: subject.SYSTEM_ENROLLMENT_OPERATOR,
    actorType: "SYSTEM", authorizationSha256: hash("synthetic-enrollment"), planSha256, enrolledAt: new Date().toISOString() });
  await db.auditLog.create({ data: { id: subject.subjectUpgradeAuditId(gameId), actorType: enrollment.actorType, actorId: enrollment.operatorId,
    action: subject.SUBJECT_UPGRADE_ACTION, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(enrollment) } });
  vi.spyOn(medium, "singleMediumReviewPolicyOf").mockResolvedValue({ version: "single-medium-policy/v1", gameId, worldId, sceneVersion: 12,
    priorAuthorizationSha256: hash("prior-policy"), identitySha256, reviewMode: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
    model: "gpt-6.1-sol", effort: "medium", initialTier: "flex", oneUsableAssessmentPerImage: true, worldCapMicroUsd: 6_000_000,
    automaticBudgetExtension: false, authorizationSha256: hash("current-policy") });

  const row = (attempts: 1 | 2, finding: Finding) => {
    const imageSha256 = hash(["synthetic-composite", attempts]);
    const render = settled(`${hideId}:${hide.pose}:render:${attempts}`, "image", hash(["render", attempts]));
    const fingerprint = hash(["review", attempts]);
    const review = settled(`self-repair:board:newyork:${fingerprint}`, "judge", fingerprint);
    const unconfirmed = finding === "exhausted-review", doubtful = finding === "doubt";
    const identityFailure = finding !== "placement-only";
    const subjectAnswer = { hideId, subjectPolicy: SUBJECT_POLICY_V2,
      checks: { photoLikeness: { ...observed, status: identityFailure ? "fail" : "pass" }, canonicalAgreement: observed,
        faceVisible: observed, perceivedAge: { ...observed, estimatedMinYears: 7, estimatedMaxYears: 9 },
        requiredWardrobe: { ...observed, status: "not-required" } },
      appearance: { head: "profile", expression: "focused", engagement: "acting", portraitCopy: false },
      faults: identityFailure ? [{ check: "photoLikeness", where: located }] : [] };
    const raw = JSON.stringify(unconfirmed ? {} : { version: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
      assessment: { version: SUBJECT_QUALITY_BUNDLE_VERSION, quality: {}, subject: finding === "unreadable-subject" ? { hideId } : subjectAnswer },
      continuity: {}, head: {}, doubt: doubtful, doubtReason: doubtful ? "The synthetic portrait is unclear." : null });
    const stage = { requestKey: review.requestKey, fingerprint, attempt: unconfirmed ? 2 : 1, policy: SINGLE_MEDIUM_REVIEW_POLICIES[0],
      raw, model: "gpt-6.1-sol", finishReason: "stop", wireFault: null, costMicroUsd: 15_000 };
    const judgeJson = JSON.stringify({ hide: hideId, pose: hide.pose, wireFault: unconfirmed ? "schema" : null, reviewState: "board-review-complete",
      judgedSha256: imageSha256, geometrySha256, qualityDisposition: { state: unconfirmed ? "unresolved" : "retry",
        faults: [identityFailure ? "faceLikeness" : "pictureWhole"] }, verdict: unconfirmed ? null : { verdict: doubtful ? "unsure" : "fail" },
      boardReview: { evidenceReviewAttempt: stage.attempt, dual: { hideId, single: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
        imageSha256, geometrySha256, identitySha256, quality: { ...stage, faultSeverity: PLAYER_ART_FAULT_SEVERITY, subjectBundle: binding,
          ...(unconfirmed ? { structuredFault: { code: "no-verdict", path: "" } } : {}),
          headEvidence: { version: TARGET_HEAD_RETURN_VERSION, gameId, hideId, sourceRequestKey: render.requestKey,
            sourceFingerprint: render.operationFingerprint, sourcePayloadSha256: hash("source-payload"), normalizedRawSha256: hash("normalized-raw"),
            shippingSha256: imageSha256, geometrySha256, identitySha256, returned: { left: 40, top: 40, width: 260, height: 450 }, feather: 12 } },
        subject: { ...stage, subjectPolicy: SUBJECT_POLICY_V2, reader: SUBJECT_READER_V2, photoSha256, planSha256,
          combined: SUBJECT_QUALITY_BUNDLE_VERSION, failedChecks: identityFailure ? ["photoLikeness"] : [],
          ...(finding === "read-fault" ? { readFault: { code: "shape", path: "checks" } } : {}) },
      } } });
    return { row: { id: `variant-${gameId}`, status: "FAILED", attempts, judgeJson }, render, review, imageSha256 };
  };

  const first = row(1, "identity");
  await db.$transaction(tx => rememberFirstRefusal(tx, gameId, release, first.row, hide));
  const setup = async (finding: Finding) => {
    const second = row(2, finding);
    const snapshot: WorldBudgetSnapshot = { worldId, requests: [first.render, first.review, second.render, second.review] };
    await db.worldBudgetLedger.create({ data: { worldId, snapshotJson: JSON.stringify(snapshot) } });
    // Authentication of recorded spending is exercised by the separate wire replay. This fixture supplies the retained bill.
    vi.spyOn(evidence, "verifiedDualStage").mockResolvedValue({ bytes: Buffer.from("synthetic-reviewed-answer"),
      evidence: { model: "gpt-6.1-sol", providerNamespace: "openai:find-me-existing", providerRequestId: "req-synthetic-review",
        usageId: hash("synthetic-usage"), rawUsage: { input_tokens: 100 }, amountMicroUsd: 15_000, costBasis: "provider-billed" } });
    return { second, choose: () => db.$transaction(tx => chooseAfterReview(tx, gameId, release, second.row, hide,
      { placement, imageSha256: second.imageSha256 })) };
  };
  return { gameId, release, identitySha256, setup };
}

it.each(["placement-only", "doubt", "read-fault", "unreadable-subject", "exhausted-review"] as const)("writes no identity receipt for %s", async finding => {
  const f = await fixture();
  const { choose } = await f.setup(finding);
  const choice = await choose();
  expect(!!choice).toBe(finding !== "read-fault");
  if (finding === "exhausted-review") expect(choice?.second.kind).toBe("exhausted-review");
  expect(await db.auditLog.count({ where: { entityId: f.gameId, action: SPARE_IDENTITY_CORRECTION } })).toBe(0);
});

it("rolls back the spare choice and its board claim if building the correction throws", async () => {
  const f = await fixture();
  const { choose, second } = await f.setup("identity");
  const read = subject.subjectUpgradeOf;
  vi.spyOn(subject, "subjectUpgradeOf").mockImplementationOnce(async (tx, gameId) => {
    expect(gameId).toBe(f.gameId);
    expect((await readSpareChoice(tx, gameId, f.release))?.second.imageSha256).toBe(second.imageSha256);
    throw Error("Synthetic failure reading pinned identity evidence");
  }).mockImplementation(read);
  await expect(choose()).rejects.toThrow("Synthetic failure reading pinned identity evidence");
  expect(await readSpareChoice(db, f.gameId, f.release)).toBeNull();
  expect(await db.auditLog.count({ where: { entityId: f.gameId, action: { in: paintActions } } })).toBe(0);
  expect(await db.auditLog.count({ where: { entityId: f.gameId, action: SPARE_FIRST } })).toBe(1);
  const retried = await choose();
  expect(retried).toBeDefined();
  expect(await readSpareIdentityCorrection(db, f.gameId, f.release, retried!, f.identitySha256)).toMatchObject({
    imageSha256: second.imageSha256, codes: ["photoLikeness"], located: [`photoLikeness: ${located}`],
  });
});
