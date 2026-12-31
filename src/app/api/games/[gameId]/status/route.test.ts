import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  game: vi.fn(), order: vi.fn(), asset: vi.fn(), job: vi.fn(), user: vi.fn(), denied: vi.fn(), link: vi.fn(), proof: vi.fn(), hash: vi.fn(), wizard: vi.fn(), ledger: vi.fn(),
  revisionPending: vi.fn(), revisionHeld: vi.fn(), approved: vi.fn(), emergencyBudget: vi.fn(), newQaBudget: vi.fn(), leanBudget: vi.fn(), kingdomBudget: vi.fn(), completionBudget: vi.fn(), capacityBudget: vi.fn(), detectivesBudget: vi.fn(), admittedInterruptions: vi.fn(), extraPlan: vi.fn(),
  token: null as string | null, admin: false, settings: { APP_ENV: "qa" } as Record<string, string>,
}));
vi.mock("@/services/generation/identity-source-revision-state", () => ({ identityRevisionPending: mocks.revisionPending, identityRevisionHeldOf: mocks.revisionHeld }));
vi.mock("@/services/generation/local-patch-extra-attempt", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/generation/local-patch-extra-attempt")>()),
  readLocalPatchExtraAttemptPlan: mocks.extraPlan,
}));
vi.mock("@/services/generation/detectives-completion-budget", () => ({ readDetectivesCompletionBudget: mocks.detectivesBudget }));
vi.mock("@/services/generation/lean-capacity-recovery", () => ({ readLeanCapacityRecoveryBudget: mocks.capacityBudget }));
vi.mock("@/services/generation/lean-completion-budget", () => ({ readLeanCompletionBudget: mocks.completionBudget }));
vi.mock("@/services/generation/subject-upgrade", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/generation/subject-upgrade")>()),
  openAdmittedInterruptions: mocks.admittedInterruptions,
}));
vi.mock("@/services/generation/lean-release", () => ({ readLeanWorldBudget: mocks.leanBudget }));
// The v6/v7 pins' constants are read at module load (single-medium-policy); only the budget reader is controlled here.
vi.mock("@/services/generation/kingdom-generation-release", () => ({ readKingdomGenerationBudget: mocks.kingdomBudget,
  KINGDOM_GENERATION_V6: "kingdom-generation/v6", KINGDOM_V6_CEILING_MICRO_USD: 7_000_000,
  KINGDOM_GENERATION_V7: "kingdom-generation/v7", KINGDOM_V7_CEILING_MICRO_USD: 6_000_000 }));
// world-cost-rule/v1 has no pin in these worlds: its readers answer "none", like the lean reader above when unset.
vi.mock("@/services/generation/world-cost-rule", () => ({ readWorldCostRuleBudget: async () => null,
  worldCostPolicyOf: async () => null, worldCeilingMicroUsdOf: async () => null }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: mocks.denied }));
vi.mock("@/lib/server/session", () => ({ currentUser: mocks.user, draftTokenFromCookie: async () => mocks.token, isAdminEmail: () => mocks.admin }));
vi.mock("@/services/container", () => ({ getContainer: () => ({ db: { game: { findUnique: mocks.game }, order: { findFirst: mocks.order }, asset: { findUnique: mocks.asset }, generationJob: { findUnique: mocks.job }, worldBudgetLedger: { findUnique: mocks.ledger } }, email: { id: "console" } }) }));
// This route's local-patch fixtures have no different-engine board-wizard grant.
vi.mock("@/services/generation/board-wizard-budget-extension", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/generation/board-wizard-budget-extension")>()), readBoardWizardBudgetExtension: async () => null,
}));
vi.mock("@/services/generation/board-conditioned-wizard", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/generation/board-conditioned-wizard")>()), readBoardWizard: mocks.wizard,
}));
vi.mock("@/services/generation/local-patch-budget-recovery", () => ({ readLocalPatchEmergencyBudget: mocks.emergencyBudget }));
vi.mock("@/services/generation/local-patch-qa-budget", () => ({ readNewQaWorldBudget: mocks.newQaBudget }));
// Only the expensive lookup is stubbed. `characterNeedsApproval` is the real
// decision rule under test, so it runs for real.
vi.mock("@/services/generation/board-wizard-identity-gate", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/generation/board-wizard-identity-gate")>()),
  identityApprovedForDisplay: mocks.approved,
}));
vi.mock("@/lib/env", () => ({ env: () => mocks.settings }));
vi.mock("@/services/share-link.service", () => ({ ensurePlayerLink: mocks.link }));
vi.mock("@/services/asset.service", () => ({ signedAssetUrl: () => "/synthetic-avatar" }));
vi.mock("@/services/generation/pipeline", () => ({ RESUMABLE_STATUSES: ["PAID", "TARGETS_GENERATING", "QA_PENDING", "GENERATION_FAILED"] }));
vi.mock("@/services/generation/fixed-world-stage-record", () => ({
  FIXED_WORLD_STYLE_VERSION: "fixed-sprite-v3", isFixedWorldStyle: (s: string) => s.startsWith("fixed-sprite-"),
  readFixedWorldStage: mocks.proof, fixedWorldConfigSha256: mocks.hash,
}));
import { GET } from "./route";
import type { WorldBudgetRequest, WorldBudgetSnapshot } from "@/services/generation/world-budget";
import { localPatchBoardsForVersion } from "@/domain/scene/local-patch-catalog";
import { QA_PLANNER_FAULT, QA_PLANNER_NO_PATH } from "@/domain/generation/qa-generation-watch";

// Boundary wiring tests; actual strict capsules/SQLite are tested by staging.
const game = { id: "synthetic", ownerId: "owner", childProfileId: "child", styleVersion: "fixed-sprite-v3", status: "QA_PENDING", locale: "en", deletedAt: null,
  // A wizard game cannot be enrolled without an approved identity sheet, so the
  // fixture carries one: the route asks whether the drawing was approved, not
  // merely whether its file landed.
  configJson: null as string | null, scenes: [],
  childProfile: { avatarAssetId: "avatar", identityAssetId: "identity", originalPhotoAssetId: "photo", ageYears: 8 } };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token = null; mocks.admin = false; mocks.settings = { APP_ENV: "qa" }; mocks.revisionPending.mockResolvedValue(false); mocks.revisionHeld.mockResolvedValue(null);
  mocks.denied.mockResolvedValue(null); mocks.user.mockResolvedValue({ id: "owner", email: "owner@example.invalid" });
  mocks.game.mockResolvedValue({ ...game }); mocks.asset.mockResolvedValue({ status: "READY" });
  mocks.job.mockResolvedValue({ gameId: game.id, status: "DONE", stepsJson: "{}" });
  mocks.proof.mockReturnValue(null); mocks.hash.mockReturnValue("synthetic-hash"); mocks.link.mockResolvedValue({ url: "/synthetic-play" });
  mocks.ledger.mockResolvedValue(null); mocks.approved.mockResolvedValue(true); mocks.emergencyBudget.mockResolvedValue(null);
  mocks.newQaBudget.mockResolvedValue(null); mocks.leanBudget.mockResolvedValue(null); mocks.kingdomBudget.mockResolvedValue(null);
  mocks.detectivesBudget.mockResolvedValue(null); mocks.completionBudget.mockResolvedValue(null); mocks.capacityBudget.mockResolvedValue(null); mocks.admittedInterruptions.mockResolvedValue("blocked"); mocks.extraPlan.mockResolvedValue(null);
});
async function response() { return GET(new Request("https://example.invalid/api/games/synthetic/status"), { params: Promise.resolve({ gameId: "synthetic" }) }); }

describe("embedded checkout settlement", () => {
  const paidAt = new Date("2026-12-25T09:00:00Z");
  const checkout = (orderId = "synthetic-order") => GET(
    new Request(`https://example.invalid/api/games/synthetic/status?checkout=${encodeURIComponent(orderId)}`),
    { params: Promise.resolve({ gameId: game.id }) },
  );
  const order = {
    paymentStatus: "PAID", paidAt, userId: "owner",
    game: { ownerId: "owner", draftToken: "synthetic-draft" },
  };

  beforeEach(() => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", "on");
    mocks.order.mockResolvedValue(order);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    expect(mocks.game).not.toHaveBeenCalled();
    expect(mocks.job).not.toHaveBeenCalled();
    expect(mocks.asset).not.toHaveBeenCalled();
    expect(mocks.link).not.toHaveBeenCalled();
    expect(mocks.ledger).not.toHaveBeenCalled();
  });

  it("does not look up an order when the feature is off", async () => {
    vi.stubEnv("PAYPLUS_EMBEDDED_CHECKOUT", undefined);
    expect((await checkout()).status).toBe(404);
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it("reads the exact PayPlus order without leaking its details", async () => {
    const result = await checkout();
    expect(await result.json()).toEqual({ paid: true });
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.order).toHaveBeenCalledExactlyOnceWith({
      where: { id: "synthetic-order", gameId: game.id, provider: "payplus", game: { deletedAt: null } },
      select: {
        paymentStatus: true, paidAt: true, userId: true,
        game: { select: { ownerId: true, draftToken: true } },
      },
    });
  });

  it.each([
    { paymentStatus: "PENDING", paidAt: null },
    { paymentStatus: "PAID", paidAt: null },
    { paymentStatus: "REFUNDED", paidAt },
  ])("waits without verified settlement for $paymentStatus with $paidAt", async state => {
    mocks.order.mockResolvedValue({ ...order, ...state });
    expect(await (await checkout()).json()).toEqual({ paid: false });
  });

  it("returns status to the original draft and hides it from a different draft or account", async () => {
    mocks.user.mockResolvedValue(null);
    mocks.token = order.game.draftToken;
    expect(await (await checkout()).json()).toEqual({ paid: true });
    mocks.user.mockResolvedValue({ id: "another-owner" });
    mocks.token = "another-draft";
    expect((await checkout()).status).toBe(404);
  });

  it("hides missing and inconsistent orders", async () => {
    mocks.order.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...order, userId: "another-owner" });
    expect((await checkout()).status).toBe(404);
    expect((await checkout()).status).toBe(404);
  });
});

function assembled(status = "MANUAL_REVIEW") {
  mocks.game.mockResolvedValue({ ...game, status, configJson: "{}" });
  mocks.proof.mockReturnValue({ state: "staged", gameId: game.id, ownerId: game.ownerId, childProfileId: game.childProfileId, configSha256: "synthetic-hash" });
}

function localBudget(pendingState?: "pending" | "unknown"): WorldBudgetSnapshot {
  const paid = (requestKey: string, scope: "identity" | "image" | "judge", amountMicroUsd: number): WorldBudgetRequest => ({
    requestKey, scope, operationFingerprint: `fingerprint-${requestKey}`, reserveMicroUsd: 400_000,
    state: "settled", origin: "reserved", unknownReasons: [], conflicts: [],
    evidence: { providerNamespace: "synthetic", providerRequestId: `receipt-${requestKey}`, usageId: `usage-${requestKey}`,
      rawUsage: { tokens: 1 }, model: "synthetic-model", amountMicroUsd, costBasis: "provider-billed" },
  });
  const identity = paid("identity", "identity", 100_000), image = paid("image", "image", 48_800), judge = paid("judge", "judge", 2_000);
  const requests: WorldBudgetRequest[] = [identity, image, judge];
  if (image.state === "settled") requests.push({ ...image, requestKey: "same-image-receipt", state: "linked", canonicalRequestKey: image.requestKey });
  if (pendingState) requests.push({ requestKey: "next-image", scope: "image", operationFingerprint: "next-fingerprint", reserveMicroUsd: 400_000,
    origin: "reserved", state: pendingState, unknownReasons: pendingState === "unknown" ? ["usage missing"] : [], conflicts: [] });
  return { worldId: "synthetic:board-wizard", requests };
}

  /** The fixture ledger, settled at exactly `spent` micro-USD. */
  function spentTo(spent: number) {
    const snapshot = localBudget(), paid = snapshot.requests[0];
    if (paid?.state !== "settled") throw new Error("Fixture needs a paid identity");
    paid.evidence.amountMicroUsd += spent - 150_800;
    paid.reserveMicroUsd = paid.evidence.amountMicroUsd;
    return snapshot;
  }


describe("fixed-world creation status boundary", () => {
  it.each(["cookie", "owner", "admin"])("preserves %s authority for the status route", async authority => {
    mocks.game.mockResolvedValue({ ...game, draftToken: "synthetic-draft", styleVersion: "collage-v1" });
    mocks.user.mockResolvedValue(authority === "owner" ? { id: "owner" } : authority === "admin" ? { id: "admin" } : null);
    mocks.token = authority === "cookie" ? "synthetic-draft" : "foreign-draft";
    mocks.admin = authority === "admin";
    expect((await response()).status).toBe(200);
  });
  it.each(["anonymous", "foreign-owner", "participant"])("refuses %s before reading private generation evidence", async authority => {
    mocks.user.mockResolvedValue(authority === "anonymous" ? null : { id: authority });
    mocks.token = "foreign-draft";
    expect((await response()).status).toBe(403);
    expect(mocks.asset).not.toHaveBeenCalled(); expect(mocks.job).not.toHaveBeenCalled(); expect(mocks.proof).not.toHaveBeenCalled();
  });
  it("payment-stuck/v1: says a payment needs checking only while waiting for it, after 15 minutes", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "CHECKOUT_PENDING", styleVersion: "collage-v1" });
    mocks.order.mockResolvedValue({ id: "ord_waiting" });
    expect(await (await response()).json()).toMatchObject({ paymentCheck: true });
    const where = mocks.order.mock.calls[0]?.[0].where;
    expect(where).toMatchObject({ gameId: "synthetic", paymentStatus: "PENDING", paidAt: null, refundedAt: null });
    expect(Date.now() - where.createdAt.lte.getTime()).toBeGreaterThanOrEqual(15 * 60_000);
    mocks.order.mockResolvedValue(null);
    expect(await (await response()).json()).toMatchObject({ paymentCheck: false });
    mocks.order.mockClear();
    mocks.game.mockResolvedValue({ ...game, status: "PAID", styleVersion: "collage-v1" });
    expect(await (await response()).json()).toMatchObject({ paymentCheck: false });
    expect(mocks.order).not.toHaveBeenCalled();
  });
  it("a missing status game retains 404 before all private evidence reads", async () => {
    mocks.game.mockResolvedValue(null);
    expect((await response()).status).toBe(404);
    expect(mocks.asset).not.toHaveBeenCalled(); expect(mocks.job).not.toHaveBeenCalled();
  });
  it("reports terminal strict quality failure without another tick or a human-approval hold", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "GENERATION_FAILED", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "DONE", currentStep: "local-patch:quality-failed", stepsJson: "{}" });
    expect(await (await response()).json()).toMatchObject({ state: "failed", failed: true, pending: false, awaitingQa: false, done: false, playUrl: null });
    expect(mocks.link).not.toHaveBeenCalled();
  });
  it.each([[QA_PLANNER_NO_PATH, "FAILED"], [QA_PLANNER_FAULT, "FAILED"], [QA_PLANNER_FAULT, "QUEUED"],
    ["local-patch:recovery-exhausted", "FAILED"]])("shows a paid planner stop as a delay and clears it on recovery (%s, %s)", async (currentStep, jobStatus) => {
    mocks.settings = { APP_ENV: "production", ENGINE_RELEASE: "launch-v1" };
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1",
      scenes: [{ sceneSlug: "paris", sceneVersion: 13, targets: [{ status: "GENERATED" }, { status: "FAILED" }, { status: "FAILED" }] }] });
    mocks.job.mockResolvedValue({ gameId: game.id, status: jobStatus, currentStep, stepsJson: "{}" });
    const delayed = await (await response()).json();
    expect(delayed).toMatchObject({ state: "delayed", pending: false, backgroundWork: false, done: false, failed: false,
      awaitingQa: currentStep === "local-patch:recovery-exhausted", current: null, place: null, playUrl: null, newPhotoUrl: null, spotsDone: 1 });
    expect(Object.values(delayed.milestones)).not.toContain("active");
    expect(JSON.stringify(delayed)).not.toContain(currentStep);
    expect(mocks.link).not.toHaveBeenCalled();
    mocks.job.mockResolvedValue({ gameId: game.id, status: "QUEUED", currentStep: "local-patch", stepsJson: "{}" });
    expect(await (await response()).json()).toMatchObject({ state: "working", pending: true, current: "hiding" });
  });
  it("keeps QA diagnostics and review availability for an exhausted hold seen by an admin", async () => {
    mocks.admin = true;
    mocks.user.mockResolvedValue({ id: "qa-admin", email: "qa-admin@example.invalid" });
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "FAILED", currentStep: "local-patch:recovery-exhausted", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget()) });
    expect(await (await response()).json()).toMatchObject({ state: "delayed", awaitingQa: true, pending: false,
      qaCost: { spentCents: 15.08 }, playUrl: null });
  });
  it("keeps the complete27-hide collection in automatic recovery even before the first resuming tick", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "GENERATION_FAILED", styleVersion: "local-patch-world-v1",
      scenes: localPatchBoardsForVersion(10).map((board, index) => ({ sceneSlug: board.board, sceneVersion: 10,
        targets: board.hides.map((_, hide) => ({ status: index < 2 && hide === 0 ? "FAILED" : "GENERATED" })) })) });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "DONE", currentStep: "local-patch:quality-failed", stepsJson: "{}" });
    expect(await (await response()).json()).toMatchObject({ state: "retrying", failed: false, pending: true,
      awaitingQa: false, done: false, playUrl: null, spotsDone: 25, spotsTotal: 27 });
    expect(mocks.link).not.toHaveBeenCalled();
  });
  it("reports a local-patch ledger hold without waiting for the worker's parking marker", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "QUEUED", currentStep: "local-patch", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
    const body = await (await response()).json();
    expect(body).toMatchObject({ state: "held", pending: false, awaitingQa: true, done: false, playUrl: null, place: null,
      qaCost: { spentCents: 15.08, reservedCents: 40, capCents: 400, held: true } });
    expect(mocks.ledger).toHaveBeenCalledExactlyOnceWith({ where: { worldId: "synthetic:board-wizard" } });
    expect(mocks.link).not.toHaveBeenCalled();
  });
  it("holds a launched production world on its ledger without showing the parent its dollars (engine-launch/v1)", async () => {
    mocks.settings = { APP_ENV: "production", ENGINE_RELEASE: "launch-v1" };
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "QUEUED", currentStep: "local-patch", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false, done: false, playUrl: null,
      qaCost: null, qaCompletionAuthority: null });
    expect(mocks.ledger).toHaveBeenCalledExactlyOnceWith({ where: { worldId: "synthetic:board-wizard" } });
  });
  it("reads no world ledger in a production that has not launched the engine", async () => {
    mocks.settings = { APP_ENV: "production", ENGINE_RELEASE: "off" };
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
    expect(await (await response()).json()).toMatchObject({ qaCost: null });
    expect(mocks.ledger).not.toHaveBeenCalled();
  });
  it.each([undefined, "pending"] as const)("counts all local-patch purchases once without parking an ordinary %s ledger", async pendingState => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget(pendingState)) });
    expect(await (await response()).json()).toMatchObject({ state: "working", pending: true, awaitingQa: false,
      qaCost: { spentCents: 15.08, reservedCents: pendingState ? 40 : 0, capCents: 400, held: false } });
  });
  it("reports an empty new local-patch budget without requiring a ledger row", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "PAID", styleVersion: "local-patch-world-v1" });
    expect(await (await response()).json()).toMatchObject({ pending: true, qaCost: { spentCents: 0, reservedCents: 0, capCents: 400, held: false } });
  });
  it("shows the prospective Kingdom ceiling before any older grant and counts the full unknown hold", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    const ledger = spentTo(3_700_000);
    const hold = localBudget("unknown").requests.at(-1)!;
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify({ ...ledger, requests: [...ledger.requests, hold] }) });
    const worldId = "synthetic:board-wizard";
    mocks.kingdomBudget.mockResolvedValue({ worldId, capMicroUsd: 4_000_000, authorizationSha256: "a".repeat(64) });
    mocks.capacityBudget.mockResolvedValue({ worldId, capMicroUsd: 6_000_000, authorizationSha256: "b".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false, awaitingQa: true,
      qaCost: { spentCents: 370, reservedCents: 40, capCents: 400, held: true } });
    expect(mocks.capacityBudget).not.toHaveBeenCalled();
  });
  it("shows the enforced4USD ceiling and holds a4.10USD local world even below the generic5USD maximum", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    const snapshot = localBudget();
    const paid = snapshot.requests[0];
    if (paid?.state !== "settled") throw new Error("Fixture needs a paid identity");
    paid.evidence.amountMicroUsd += 4_100_000 - 150_800;
    paid.reserveMicroUsd = paid.evidence.amountMicroUsd;
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(snapshot) });
    expect(await (await response()).json()).toMatchObject({ pending: false, state: "held", qaCost: { spentCents: 410, capCents: 400, held: true } });
  });
  it("continues polling above four dollars when the engine has verified the standing five-dollar grant", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    const snapshot = localBudget(), paid = snapshot.requests[0];
    if (paid?.state !== "settled") throw new Error("Fixture needs a paid identity");
    paid.evidence.amountMicroUsd += 4_100_000 - 150_800;
    paid.reserveMicroUsd = paid.evidence.amountMicroUsd;
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(snapshot) });
    mocks.emergencyBudget.mockResolvedValue({ worldId: snapshot.worldId, capMicroUsd: 5_000_000, authorizationSha256: "a".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ pending: true, state: "working", awaitingQa: false,
      qaCost: { spentCents: 410, capCents: 500, held: false } });
    expect(mocks.emergencyBudget.mock.calls[0]?.[1]).toBe(snapshot.worldId);
  });
  it("a verified five-dollar grant still counts UNKNOWN charges and cannot clear an accounting hold", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
    mocks.emergencyBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 5_000_000, authorizationSha256: "a".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ pending: false, state: "held",
      qaCost: { spentCents: 15.08, reservedCents: 40, capCents: 500, held: true } });
  });
  it("does not fabricate budget permission when the emergency receipt fails verification", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget()) });
    mocks.emergencyBudget.mockRejectedValue(Error("Invalid policy receipt"));
    expect(await (await response()).json()).toMatchObject({ pending: false, state: "held", qaCost: null });
  });
  it.each([4_100_000, 5_400_000])("keeps polling a new six-dollar QA world at %i micro-USD, under the ceiling its ledger enforces", async spent => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    const snapshot = spentTo(spent);
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(snapshot) });
    mocks.newQaBudget.mockResolvedValue({ worldId: snapshot.worldId, capMicroUsd: 6_000_000, authorizationSha256: "b".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ pending: true, state: "working", awaitingQa: false,
      qaCost: { spentCents: spent / 10_000, capCents: 600, held: false } });
    expect(mocks.newQaBudget.mock.calls[0]?.[1]).toBe(snapshot.worldId);
    // The verified six-dollar policy decides; the five-dollar receipt is not consulted.
    expect(mocks.emergencyBudget).not.toHaveBeenCalled();
  });
  it("holds a six-dollar QA world above its own ceiling", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    const snapshot = spentTo(6_100_000);
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(snapshot) });
    mocks.newQaBudget.mockResolvedValue({ worldId: snapshot.worldId, capMicroUsd: 6_000_000, authorizationSha256: "b".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ pending: false, state: "held", qaCost: { spentCents: 610, capCents: 600, held: true } });
  });
  it("shows a lean world's four-dollar ceiling first, and holds it above that ceiling (local-patch-lean/v1)", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    for (const [spent, held] of [[3_900_000, false], [4_100_000, true]] as const) {
      const snapshot = spentTo(spent);
      mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(snapshot) });
      mocks.leanBudget.mockResolvedValue({ worldId: snapshot.worldId, capMicroUsd: 4_000_000, authorizationSha256: "c".repeat(64) });
      mocks.newQaBudget.mockResolvedValue({ worldId: snapshot.worldId, capMicroUsd: 6_000_000, authorizationSha256: "b".repeat(64) });
      expect(await (await response()).json()).toMatchObject({ qaCost: { spentCents: spent / 10_000, capCents: 400, held },
        ...(held ? { pending: false, state: "held" } : { pending: true, state: "working" }) });
    }
    // No later policy is consulted once the lean ceiling answers.
    expect(mocks.newQaBudget).not.toHaveBeenCalled();
    expect(mocks.emergencyBudget).not.toHaveBeenCalled();
  });
  it("does not fabricate budget permission when the six-dollar policy fails verification", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(4_100_000)) });
    mocks.newQaBudget.mockRejectedValue(Error("Invalid new-QA world budget policy; refusing a fallback"));
    expect(await (await response()).json()).toMatchObject({ pending: false, state: "held", qaCost: null });
  });
  it.each(["uniform", "mixed", "incomplete"])("only selects catalog7 display policy for a complete uniformly pinned world: %s", async shape => {
    const slugs = ["sydney", "antarctica", "giza", "tokyo", "paris", "marrakech", "amazon", "newyork", "greatwall"];
    const scenes = slugs.slice(0, shape === "incomplete" ? 1 : 9).map((sceneSlug, index) => ({ sceneSlug, sceneVersion: shape === "mixed" && index === 8 ? 6 : 7, targets: [] }));
    mocks.game.mockResolvedValue({ ...game, status: "AVATAR_GENERATING", styleVersion: "local-patch-world-v1", scenes });
    mocks.approved.mockImplementation(async (_c, _profile, version) => version === 7);
    expect(await (await response()).json()).toMatchObject({ characterReady: shape === "uniform", automaticPublication: shape === "uniform" });
    expect(mocks.approved.mock.calls[0]?.[2]).toBe(shape === "uniform" ? 7 : undefined);
  });
  it.each(["invalid-json", "wrong-world", "invalid-snapshot", "unavailable"])("does not schedule local-patch work or invent costs for %s budget evidence", async kind => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    if (kind === "unavailable") mocks.ledger.mockRejectedValue(new Error("Synthetic database unavailable"));
    else mocks.ledger.mockResolvedValue({ snapshotJson: kind === "invalid-json" ? "{" : JSON.stringify(kind === "wrong-world"
      ? { ...localBudget(), worldId: "another-game:board-wizard" } : { ...localBudget(), requests: [{}] }) });
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false, qaCost: null, awaitingQa: true });
  });
  it("never exempts a new local-patch avatar from review even when the identity link is missing", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "AVATAR_GENERATING", styleVersion: "local-patch-world-v1",
      childProfile: { ...game.childProfile, identityAssetId: null } });
    mocks.approved.mockResolvedValue(false);
    expect(await (await response()).json()).toMatchObject({ characterReady: false, avatarUrl: null });
    expect(mocks.approved).toHaveBeenCalled();
  });
  it("hides an unapproved character in the window before enrolment, where it is actually drawn", async () => {
    // The window this gate exists for. The identity sheet is drawn and linked to
    // the profile, the review has not run or has just refused it, and the game is
    // STILL `collage-v1` - the board-wizard style is only set by a successful
    // enrolment, which happens after approval. A first version of this gate asked
    // about the engine and so skipped precisely this window.
    for (const status of ["AVATAR_GENERATING", "MANUAL_REVIEW"]) {
      mocks.game.mockResolvedValue({ ...game, status, styleVersion: "collage-v1" });
      mocks.approved.mockResolvedValue(false);
      const body = await (await response()).json();
      expect(body.avatarUrl, `${status} before approval`).toBeNull();
      expect(mocks.approved).toHaveBeenCalled();
    }
  });

  it("shows the character once its drawing has been approved, whatever engine the game is on", async () => {
    for (const styleVersion of ["collage-v1", "fixed-sprite-board-wizard-v1"]) {
      mocks.game.mockResolvedValue({ ...game, styleVersion });
      mocks.approved.mockResolvedValue(true);
      expect((await (await response()).json()).avatarUrl, styleVersion).toBe("/synthetic-avatar");

      // An approved drawing whose file is not there yet is still not shown.
      mocks.asset.mockResolvedValue({ status: "FAILED" });
      expect((await (await response()).json()).avatarUrl, styleVersion).toBeNull();
      mocks.asset.mockResolvedValue({ status: "READY" });
    }
  });

  it("asks nothing of a game that has no drawing to approve", async () => {
    // An older game whose avatar came from the collage path has no identity
    // sheet, so there is nothing of this kind to approve and nothing to hide.
    // The exemption is that explicit condition, not "any engine but the wizard".
    mocks.game.mockResolvedValue({ ...game, styleVersion: "collage-v1", childProfile: { avatarAssetId: "avatar" } });
    mocks.approved.mockResolvedValue(false);
    expect((await (await response()).json()).avatarUrl).toBe("/synthetic-avatar");
    expect(mocks.approved).not.toHaveBeenCalled();
  });

  it("reports unassembled enrollment honestly without legacy scheduling or a play link", async () => {
    const res = await response(), body = await res.json();
    expect(body).toMatchObject({ status: "QA_PENDING", percent: 20, step: 2, state: "awaiting_review", done: false, pending: false, playUrl: null });
    expect(body.milestones.assemble).toBe("todo"); expect(body).not.toHaveProperty("fixedEnrollment");
    expect(res.headers.get("Cache-Control")).toBe("no-store"); expect(mocks.link).not.toHaveBeenCalled();
  });
  it.each(["READY", "DELIVERED"])("does not trust %s with missing staging evidence", async status => {
    mocks.game.mockResolvedValue({ ...game, status });
    expect(await (await response()).json()).toMatchObject({ done: false, delivered: false, playUrl: null, percent: 20 });
    expect(mocks.link).not.toHaveBeenCalled();
  });
  it.each(["missing-job", "running-job", "wrong-game", "wrong-owner", "wrong-child", "hash", "malformed", "deleted", "future-version"])("keeps %s evidence closed", async kind => {
    assembled("READY");
    if (kind === "missing-job") mocks.job.mockResolvedValue(null);
    if (kind === "running-job") mocks.job.mockResolvedValue({ gameId: game.id, status: "RUNNING", stepsJson: "{}" });
    if (kind === "wrong-game") mocks.job.mockResolvedValue({ gameId: "other", status: "DONE", stepsJson: "{}" });
    if (kind === "wrong-owner" || kind === "wrong-child") mocks.proof.mockReturnValue({ state: "staged", gameId: game.id, ownerId: kind === "wrong-owner" ? "other" : game.ownerId, childProfileId: kind === "wrong-child" ? "other" : game.childProfileId, configSha256: "synthetic-hash" });
    if (kind === "hash") mocks.hash.mockReturnValue("different");
    if (kind === "malformed") mocks.proof.mockImplementation(() => { throw new Error("bad capsule"); });
    if (kind === "deleted") mocks.game.mockResolvedValue({ ...game, status: "READY", configJson: "{}", deletedAt: new Date() });
    if (kind === "future-version") mocks.game.mockResolvedValue({ ...game, status: "READY", configJson: "{}", styleVersion: "fixed-sprite-v999" });
    expect(await (await response()).json()).toMatchObject({ done: false, pending: false, playUrl: null });
    expect(mocks.link).not.toHaveBeenCalled();
  });
  it("distinguishes assembly awaiting QA from a manually released game", async () => {
    assembled();
    expect(await (await response()).json()).toMatchObject({ percent: 96, done: false, pending: false, playUrl: null });
    assembled("READY");
    expect(await (await response()).json()).toMatchObject({ percent: 100, done: true, playUrl: "/synthetic-play" });
    expect(mocks.link).toHaveBeenCalledOnce();
  });
  it("preserves legacy progress and does not query fixed proof", async () => {
    mocks.game.mockResolvedValue({ ...game, styleVersion: "collage-v1" });
    expect(await (await response()).json()).toMatchObject({ percent: 96, pending: true });
    expect(mocks.job).not.toHaveBeenCalled();
  });
  it("requires the QA gate and ownership before reading private proof", async () => {
    mocks.user.mockResolvedValue({ id: "other" });
    expect((await response()).status).toBe(403); expect(mocks.job).not.toHaveBeenCalled();
    mocks.denied.mockResolvedValue(new Response("denied", { status: 401 }));
    expect((await response()).status).toBe(401);
  });
  it.each([false, true])("exposes all27 wizard slot states, but only full geometry gets a private review link (partial=%s)", async partial => {
    mocks.game.mockResolvedValue({ ...game, status: "MANUAL_REVIEW", styleVersion: "fixed-sprite-board-wizard-v1", configJson: partial ? null : "{}" });
    const boards = Array.from({ length: 9 }, (_, i) => ({ boardId: `board-${i}`, state: partial && i === 8 ? "needs-repair" : "geometry-ok", attempts: 2, reason: "synthetic reason", visual: [] }));
    mocks.wizard.mockReturnValue({ state: "held", capMicroUsd: 4000000, boards, catalog: { boards: boards.map(b => ({ boardId: b.boardId, slots: ["A", "B", "C"].map(id => ({ slot: { id } })) })) } });
    const body = await (await response()).json();
    expect(body).toMatchObject({ done: false, pending: false, playUrl: null, spotsDone: partial ? 24 : 27, qaPreviewUrl: partial ? null : "/qa-review/synthetic" });
    expect(body.qaBoards).toHaveLength(9); expect(body.qaBoards.flatMap((b: { slots: unknown[] }) => b.slots)).toHaveLength(27); expect(mocks.link).not.toHaveBeenCalled();
    expect(body).toMatchObject({ percent: partial ? 77 : 96, state: "held" });
    expect(body.milestones.check).toBe("todo");
    expect(body.milestones.assemble).toBe(partial ? "todo" : "done");
  });
  it.each(["held", "review-required", "running"])("reports zero composed spots honestly when a manual-review wizard record is %s", state => {
    mocks.game.mockResolvedValue({ ...game, status: "MANUAL_REVIEW", styleVersion: "fixed-sprite-board-wizard-v1" });
    const boards = Array.from({ length: 9 }, (_, i) => ({ boardId: `board-${i}`, state: "pending", attempts: 0, reason: null, visual: [] }));
    mocks.wizard.mockReturnValue({ state, capMicroUsd: 4000000, boards, catalog: { boards: boards.map(b => ({ boardId: b.boardId, slots: ["A", "B", "C"].map(id => ({ slot: { id } })) })) } });
    return response().then(async res => {
      const body = await res.json();
      expect(body).toMatchObject({ spotsDone: 0, spotsTotal: 27, percent: 20, step: 2, state: "held", pending: false, done: false, place: null, qaPreviewUrl: null });
      expect(body.milestones).toMatchObject({ hiding: "todo", assemble: "todo", check: "todo" });
      expect(mocks.link).not.toHaveBeenCalled();
    });
  });
  it("does not mistake a DONE slice for a stopped healthy wizard", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "fixed-sprite-board-wizard-v1" });
    const boards = Array.from({ length: 9 }, (_, i) => ({ boardId: `board-${i}`, state: i === 0 ? "geometry-ok" : "pending", attempts: i === 0 ? 1 : 0, reason: null, visual: [] }));
    mocks.wizard.mockReturnValue({ state: "running", capMicroUsd: 4000000, boards, catalog: { boards: boards.map(b => ({ boardId: b.boardId, slots: ["A", "B", "C"].map(id => ({ slot: { id } })) })) } });
    expect(await (await response()).json()).toMatchObject({ percent: 27, spotsDone: 3, pending: true, state: "working", milestones: { hiding: "active", assemble: "todo" } });
  });
  it.each(["missing", "malformed"])("keeps a %s wizard capsule from claiming 96% or scheduling work", async kind => {
    mocks.game.mockResolvedValue({ ...game, status: "MANUAL_REVIEW", styleVersion: "fixed-sprite-board-wizard-v1" });
    if (kind === "missing") mocks.job.mockResolvedValue(null);
    else mocks.wizard.mockImplementation(() => { throw new Error("bad capsule"); });
    expect(await (await response()).json()).toMatchObject({ percent: 20, spotsDone: 0, spotsTotal: 27, pending: false, state: "held", qaPreviewUrl: null });
  });
  it.each(["identity-style-review-required", "identity-enrollment-failed", "unresolved-identity"])("shows a pre-enrollment %s hold rather than legacy96%%", async reason => {
    mocks.game.mockResolvedValue({ ...game, status: "MANUAL_REVIEW", styleVersion: "collage-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "DONE", stepsJson: JSON.stringify({ avatar: { status: "running" },
      boardWizardIdentity: { version: "board-wizard-identity-lifecycle/v1", state: "held", reason } }) });
    const body = await (await response()).json();
    expect(body).toMatchObject({ state: "held", percent: 20, spotsDone: 0, spotsTotal: 27, pending: false, done: false,
      qaPreviewUrl: null, qaBoards: null, playUrl: null, place: null, milestones: { character: "done", hiding: "todo", assemble: "todo", check: "todo" } });
    expect(mocks.job).toHaveBeenCalledOnce(); expect(mocks.link).not.toHaveBeenCalled(); expect(mocks.wizard).not.toHaveBeenCalled();
  });
  it("does not mark an uncreated identity complete when the pre-enrollment request was held", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "MANUAL_REVIEW", styleVersion: "collage-v1" }); mocks.asset.mockResolvedValue(null);
    mocks.job.mockResolvedValue({ gameId: game.id, status: "DONE", stepsJson: JSON.stringify({
      boardWizardIdentity: { version: "board-wizard-identity-lifecycle/v1", state: "held", reason: "unresolved-identity" } }) });
    expect(await (await response()).json()).toMatchObject({ state: "held", percent: 4, spotsDone: 0, spotsTotal: 27, avatarUrl: null,
      milestones: { character: "todo", hiding: "todo", assemble: "todo", check: "todo" } });
  });
  it.each(["absent", "malformed", "wrong-game", "running-job", "wrong-version", "not-held", "unknown-reason"])("keeps normal legacy manual-review semantics for %s identity metadata", async kind => {
    mocks.game.mockResolvedValue({ ...game, status: "MANUAL_REVIEW", styleVersion: "collage-v1" });
    const marker = { version: kind === "wrong-version" ? "unknown/v1" : "board-wizard-identity-lifecycle/v1",
      state: kind === "not-held" ? "running" : "held", reason: kind === "unknown-reason" ? "other" : "identity-style-review-required" };
    mocks.job.mockResolvedValue({ gameId: kind === "wrong-game" ? "other" : game.id, status: kind === "running-job" ? "RUNNING" : "DONE",
      stepsJson: kind === "malformed" ? "not json" : JSON.stringify(kind === "absent" ? {} : { boardWizardIdentity: marker }) });
    expect(await (await response()).json()).toMatchObject({ state: "awaiting_review", percent: 96, pending: false, qaPreviewUrl: null });
    expect(mocks.job).toHaveBeenCalledOnce();
  });
});


it.each([false, true])("shows the separate source-repair state (held=%s), never the original hold, stale image or player link", async held => {
  mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1",
    scenes: localPatchBoardsForVersion(12).slice(0, 9)
      .map(board => ({ sceneSlug: board.board, sceneVersion: 12, targets: board.hides.map(() => ({ status: "GENERATED" })) })) });
  mocks.job.mockResolvedValue({ gameId: game.id, status: "FAILED", currentStep: "local-patch:needs-release", stepsJson: "{}" });
  mocks.revisionPending.mockResolvedValue(true); mocks.revisionHeld.mockResolvedValue(held ? { id: "synthetic-held-diagnosis" } : null);
  mocks.approved.mockResolvedValue(false); mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
  const body = await (await response()).json();
  expect(body).toMatchObject({ state: held ? "held" : "retrying", pending: !held, done: false, failed: false, awaitingQa: held,
    current: "character", characterReady: false, avatarUrl: null, playUrl: null, spotsDone: 0, place: null });
  expect(mocks.link).not.toHaveBeenCalled();
});


describe("live source-completion progress regression", () => {
  function activeLocalJob(jobStatus = "QUEUED", currentStep = "local-patch") {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: jobStatus, currentStep, stepsJson: "{}" });
  }
  const completion = { worldId: "synthetic:board-wizard", capMicroUsd: 6_000_000, authorizationSha256: "d".repeat(64) };
  function interruptedReview() {
    const base = localBudget("unknown");
    return { ...base, requests: base.requests.map(r => r.state === "unknown" ? { ...r, scope: "judge" as const } : r) };
  }
  const admitted = () => new Map([["synthetic-variant:synthetic-image", { binding: {}, requestKeys: ["synthetic-interrupted-review"] }]]);

  it("shows the verified source-completion grant before the preserved lean ceiling", async () => {
    activeLocalJob();
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(5_100_000)) });
    mocks.completionBudget.mockResolvedValue(completion);
    mocks.leanBudget.mockResolvedValue({ ...completion, capMicroUsd: 4_000_000 });
    expect(await (await response()).json()).toMatchObject({ state: "working", pending: true, done: false,
      qaCost: { capCents: 600, spentCents: 510, held: false } });
    expect(mocks.completionBudget).toHaveBeenCalledWith(expect.anything(), completion.worldId);
    expect(mocks.leanBudget).not.toHaveBeenCalled();
  });

  it("does not fall back when the completion grant cannot be verified", async () => {
    activeLocalJob();
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(5_100_000)) });
    mocks.completionBudget.mockRejectedValue(Error("Synthetic forged completion receipt"));
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false, qaCost: null });
    expect(mocks.leanBudget).not.toHaveBeenCalled();
    expect(mocks.admittedInterruptions).not.toHaveBeenCalled();
  });

  it("keeps the real completion ceiling held even with a runnable job and admitted interruptions", async () => {
    activeLocalJob("RUNNING");
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(6_100_000)) });
    mocks.completionBudget.mockResolvedValue(completion);
    mocks.admittedInterruptions.mockResolvedValue(admitted());
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false,
      qaCost: { capCents: 600, held: true } });
    expect(mocks.admittedInterruptions).not.toHaveBeenCalled();
  });

  it.each(["QUEUED", "RUNNING"])("shows %s admitted automatic review recovery without clearing its full unknown reserve", async status => {
    activeLocalJob(status);
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(interruptedReview()) });
    mocks.admittedInterruptions.mockResolvedValue(admitted());
    expect(await (await response()).json()).toMatchObject({ state: "retrying", pending: true, awaitingQa: false, done: false,
      qaCost: { reservedCents: 40, held: true } });
    expect(mocks.admittedInterruptions).toHaveBeenCalledWith(expect.anything(), game.id);
    expect(mocks.link).not.toHaveBeenCalled();
  });

  it("reports an image replacement backoff as retrying while the unknown charge stays reserved", async () => {
    activeLocalJob("QUEUED", "local-patch:image-replacement-wait");
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
    expect(await (await response()).json()).toMatchObject({ state: "retrying", pending: true, awaitingQa: false,
      qaCost: { reservedCents: 40, held: true } });
    expect(mocks.link).not.toHaveBeenCalled();
  });

  it("keeps a real ledger ceiling held even during an image replacement backoff", async () => {
    activeLocalJob("QUEUED", "local-patch:image-replacement-wait");
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(6_100_000)) });
    mocks.completionBudget.mockResolvedValue(completion);
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false,
      qaCost: { capCents: 600, held: true } });
  });

  it("refreshes unreadable live progress while an active job still has its next turn", async () => {
    activeLocalJob("RUNNING");
    mocks.ledger.mockRejectedValue(Error("Synthetic transient database failure"));
    expect(await (await response()).json()).toMatchObject({ state: "retrying", pending: true, awaitingQa: false, qaCost: null });
  });

  it.each(["blocked", "empty", "unavailable", "parked", "inactive", "extra-plan"])("keeps a real operator hold for %s recovery evidence", async mode => {
    activeLocalJob(mode === "inactive" ? "FAILED" : "QUEUED", mode === "parked" ? "local-patch:needs-release" : "local-patch");
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(interruptedReview()) });
    if (mode === "extra-plan") mocks.extraPlan.mockResolvedValue({ version: "synthetic-extra-plan" });
    if (mode === "unavailable") mocks.admittedInterruptions.mockRejectedValue(Error("Synthetic read unavailable"));
    else mocks.admittedInterruptions.mockResolvedValue(mode === "empty" ? new Map() : mode === "blocked" ? "blocked" : admitted());
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false, awaitingQa: true, done: false,
      qaCost: { reservedCents: 40, held: true } });
    expect(mocks.link).not.toHaveBeenCalled();
    if (mode === "parked" || mode === "inactive" || mode === "extra-plan") expect(mocks.admittedInterruptions).not.toHaveBeenCalled();
  });
});


describe("explicit capacity recovery ceiling on parent progress", () => {
  it.each([6_500_000, 11_900_000, 12_100_000])("reads the new verified ceiling first at %i microUSD", async spent => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(spent)) });
    mocks.capacityBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 12_000_000, authorizationSha256: "e".repeat(64) });
    mocks.completionBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 6_000_000, authorizationSha256: "d".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ pending: spent <= 12_000_000, state: spent <= 12_000_000 ? "working" : "held",
      qaCost: { capCents: 1200, held: spent > 12_000_000 } });
    expect(mocks.completionBudget).not.toHaveBeenCalled(); expect(mocks.link).not.toHaveBeenCalled();
  });
  it("does not fall back from forged capacity authority", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(6_500_000)) });
    mocks.capacityBudget.mockRejectedValue(Error("Synthetic invalid capacity receipt"));
    expect(await (await response()).json()).toMatchObject({ pending: false, state: "held", qaCost: null });
    expect(mocks.completionBudget).not.toHaveBeenCalled(); expect(mocks.link).not.toHaveBeenCalled();
  });
});


describe("explicit Detective cap stays identical in the engine and parent progress", () => {
  it.each([3_900_000, 4_914_304, 5_900_000, 6_000_000, 6_100_000])("uses the recorded one-world six-dollar authority at %i microUSD", async spent => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "RUNNING", currentStep: "local-patch", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(spent)) });
    mocks.detectivesBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 6_000_000, authorizationSha256: "f".repeat(64) });
    mocks.leanBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 4_000_000, authorizationSha256: "d".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ pending: spent <= 6_000_000, state: spent <= 6_000_000 ? "working" : "held",
      qaCost: { spentCents: spent / 10_000, capCents: 600, held: spent > 6_000_000 } });
    expect(mocks.leanBudget).not.toHaveBeenCalled(); expect(mocks.link).not.toHaveBeenCalled();
  });
  it("holds unreadable Detective authority instead of falling back or inventing permission", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(4_914_304)) });
    mocks.detectivesBudget.mockRejectedValue(Error("Synthetic malformed explicit grant"));
    expect(await (await response()).json()).toMatchObject({ pending: false, state: "held", qaCost: null });
    expect(mocks.leanBudget).not.toHaveBeenCalled(); expect(mocks.link).not.toHaveBeenCalled();
  });
});


describe("eight-dollar Detective progress regression", () => {
  it.each([5_820_811, 6_500_000, 7_900_000, 8_000_000, 8_100_000])("matches the verified eight-dollar engine cap at %i microUSD", async spent => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "RUNNING", currentStep: "local-patch", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(spent)) });
    mocks.detectivesBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 8_000_000, authorizationSha256: "8".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ state: spent <= 8_000_000 ? "working" : "held",
      pending: spent <= 8_000_000, awaitingQa: spent > 8_000_000, done: false, playUrl: null,
      qaCost: { spentCents: spent / 10_000, capCents: 800, held: spent > 8_000_000 } });
    expect(mocks.leanBudget).not.toHaveBeenCalled(); expect(mocks.link).not.toHaveBeenCalled();
  });
  it("keeps unapproved unknown reservations held under an eight-dollar authority", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "RUNNING", currentStep: "local-patch", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
    mocks.detectivesBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 8_000_000, authorizationSha256: "8".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false, awaitingQa: true, done: false, playUrl: null,
      qaCost: { spentCents: 15.08, reservedCents: 40, capCents: 800, held: true } });
    expect(mocks.link).not.toHaveBeenCalled();
  });
});

describe("ten-dollar Detective progress regression", () => {
  it.each([5_820_811, 6_500_000, 9_900_000, 10_000_000, 10_100_000])("matches the verified ten-dollar engine cap at %i microUSD", async spent => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "RUNNING", currentStep: "local-patch", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(spentTo(spent)) });
    mocks.detectivesBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 10_000_000, authorizationSha256: "a".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ state: spent <= 10_000_000 ? "working" : "held",
      pending: spent <= 10_000_000, awaitingQa: spent > 10_000_000, done: false, playUrl: null,
      qaCost: { spentCents: spent / 10_000, capCents: 1000, held: spent > 10_000_000 } });
    expect(mocks.leanBudget).not.toHaveBeenCalled(); expect(mocks.link).not.toHaveBeenCalled();
  });
  it("keeps unapproved unknown reservations held under an ten-dollar authority", async () => {
    mocks.game.mockResolvedValue({ ...game, status: "TARGETS_GENERATING", styleVersion: "local-patch-world-v1" });
    mocks.job.mockResolvedValue({ gameId: game.id, status: "RUNNING", currentStep: "local-patch", stepsJson: "{}" });
    mocks.ledger.mockResolvedValue({ snapshotJson: JSON.stringify(localBudget("unknown")) });
    mocks.detectivesBudget.mockResolvedValue({ worldId: "synthetic:board-wizard", capMicroUsd: 10_000_000, authorizationSha256: "a".repeat(64) });
    expect(await (await response()).json()).toMatchObject({ state: "held", pending: false, awaitingQa: true, done: false, playUrl: null,
      qaCost: { spentCents: 15.08, reservedCents: 40, capCents: 1000, held: true } });
    expect(mocks.link).not.toHaveBeenCalled();
  });
});
