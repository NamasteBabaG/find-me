import { c, db, draft, state } from "./image26-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailMessage } from "../../../infra/email/types";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { PRODUCTION_PARK_GRACE_MS, PROVIDER_CAPACITY_NOTICE_MS, READY_MAIL_ALERT_AFTER } from "../../../domain/generation/production-hold";
import { QA_PLANNER_NO_PATH } from "../../../domain/generation/qa-generation-watch";
import type { Container } from "../../container";
import { deleteGame } from "../../game.service";
import { sealImage26 } from "../image26-enrollment";
import { noteProductionReadyMailRefusal, PRODUCTION_HOLD_CLEARED, PRODUCTION_HOLD_OPEN, watchProductionHolds } from "../production-holds";
import { sealDetectiveSourceFamily } from "../source-family-scope";
import * as capacityWatch from "../provider-capacity-watch";

/**
 * image26-production/v1, enrollment step 9: a held production world is recorded with a named reason and told to the
 * alerts inbox once per hold episode, with its game id and codes only. Synthetic ids, photos and orders; no provider.
 */
beforeEach(() => {
  state.production = true;
  state.face = true;
  state.dailyLimit = 15_000;
  vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function paidProduction(name: string, status = "TARGETS_GENERATING") {
  const f = await draft(name, "journey", true);
  await db.$transaction(async tx => { await sealDetectiveSourceFamily(tx, f.gameId); await sealImage26(tx, f.gameId, "payplus"); });
  await db.order.create({ data: { id: "ord-" + f.gameId, gameId: f.gameId, userId: f.userId, provider: "payplus", packageTier: "ONE_WORLD",
    paymentStatus: "PAID", amountAgorot: 2900, paidAt: new Date(), providerPaymentId: "pp-" + f.gameId,
    events: { create: { id: "evt-" + f.gameId, provider: "payplus", providerEventId: "pp-evt-" + f.gameId, kind: "PAID", payloadJson: "{}" } } } });
  await db.game.update({ where: { id: f.gameId }, data: { status, paidAt: new Date() } });
  await db.generationJob.create({ data: { id: "job_" + f.gameId, gameId: f.gameId, attempts: 3, status: "QUEUED", currentStep: "local-patch", stepsJson: "{}" } });
  return f;
}

function context() {
  const mail = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-alert-receipt" }));
  const ctx = { ...c, payment: { id: "payplus" }, email: { id: "resend", send: mail }, adminEmails: [], alertEmails: ["ops@example.invalid"],
    financeEmails: [], emailFallbackTo: null, appUrl: "https://production.invalid" } as unknown as Container;
  const watch = () => watchProductionHolds(ctx, { deadlineAt: Date.now() + 60_000 });
  const alerts = () => mail.mock.calls.map(([m]) => m).filter(m => m.tag === "admin-alert");
  return { ctx, mail, watch, alerts };
}
const holdsOf = async (gameId: string) => (await db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId,
  action: { in: [PRODUCTION_HOLD_OPEN, PRODUCTION_HOLD_CLEARED] } }, orderBy: { createdAt: "asc" } }))
  .map(row => ({ action: row.action, ...JSON.parse(row.metaJson!) as { reason: string; detail: string; episode: number } }))
  .map(({ action, reason, detail, episode }) => ({ action, reason, detail, episode }));

describe("holds and alerts of a production world (enrollment step 9)", () => {
  it("records a withdrawn authority once per episode, alerts once each time, and clears it when the grant returns", async () => {
    const f = await paidProduction("prod-hold-authority");
    const { watch, alerts } = context();
    expect((await watch()).opened).toBe(0);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    expect((await watch()).opened).toBe(1);
    await watch(); await watch();
    expect(await holdsOf(f.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "production-authority-not-live", detail: "authority", episode: 0 }]);
    expect(alerts()).toHaveLength(1);
    const [notice] = alerts();
    const all = notice!.subject + notice!.text + notice!.html;
    expect(notice!.to).toBe("ops@example.invalid");
    expect(all).toContain(f.gameId);
    expect(all).toContain("production-authority-not-live");
    for (const pii of ["Yuval", f.email]) expect(all).not.toContain(pii);
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    expect((await watch()).cleared).toBe(1);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await watch();
    expect((await holdsOf(f.gameId)).map(h => [h.action, h.episode])).toEqual([[PRODUCTION_HOLD_CLEARED, 0], [PRODUCTION_HOLD_OPEN, 1]]);
    expect(alerts()).toHaveLength(2);
  });

  it("closes a recovered provider hold and alerts once for a distinct later wait", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await paidProduction("prod-provider-capacity-wait");
    const { watch, mail, alerts } = context();
    let waitStarted: number | null = Date.now();
    vi.spyOn(capacityWatch, "providerCapacitySince").mockImplementation(async (_db, gameId) =>
      gameId === f.gameId ? waitStarted : null);
    vi.setSystemTime(Date.now() + PROVIDER_CAPACITY_NOTICE_MS);
    expect((await watch()).opened).toBe(1);
    expect((await watch()).opened).toBe(0);
    expect(alerts()).toHaveLength(1);
    waitStarted = null;
    vi.setSystemTime(Date.now() + 1_000);
    expect((await watch()).cleared).toBe(1);
    waitStarted = Date.now();
    vi.setSystemTime(Date.now() + PROVIDER_CAPACITY_NOTICE_MS);
    expect((await watch()).opened).toBe(1);
    expect((await holdsOf(f.gameId)).map(h => [h.action, h.reason, h.episode])).toEqual([
      [PRODUCTION_HOLD_CLEARED, "provider-capacity-wait", 0],
      [PRODUCTION_HOLD_OPEN, "provider-capacity-wait", 1],
    ]);
    expect(mail.mock.calls.map(([m]) => [m.tag,m.to])).toEqual([
      ["admin-alert", "ops@example.invalid"], ["admin-alert", "ops@example.invalid"],
    ]);
    expect(await db.generationJob.findUnique({ where: { id: "job_" + f.gameId } })).toMatchObject({ status: "QUEUED" });
  });

  it("names a planner stop, an identity hold and a parked job no production lane serves", async () => {
    const planner = await paidProduction("prod-hold-planner");
    await db.generationJob.update({ where: { id: "job_" + planner.gameId }, data: { status: "FAILED", currentStep: QA_PLANNER_NO_PATH } });
    const identity = await paidProduction("prod-hold-identity", "MANUAL_REVIEW");
    await db.game.update({ where: { id: identity.gameId }, data: {
      lastError: "board-wizard: identity-new-photo-needed; retained evidence requires reconciliation; no automatic repurchase" } });
    const parked = await paidProduction("prod-hold-parked");
    await db.generationJob.update({ where: { id: "job_" + parked.gameId }, data: { status: "FAILED", currentStep: "local-patch:needs-release" } });
    const { watch, alerts } = context();
    await watch();
    expect(await holdsOf(planner.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "planner-stop", detail: "NO_PATH", episode: 0 }]);
    expect(await holdsOf(identity.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "identity-held", detail: "identity-new-photo-needed", episode: 0 }]);
    // A parked job is a hold only after the grace period with no lane touching it.
    expect(await holdsOf(parked.gameId)).toEqual([]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + PRODUCTION_PARK_GRACE_MS + 1_000);
    await watch();
    vi.useRealTimers();
    expect(await holdsOf(parked.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "recovery-lane-unavailable",
      detail: "local-patch:needs-release", episode: 0 }]);
    expect(alerts().map(m => m.text.includes(planner.gameId) ? "planner" : m.text.includes(identity.gameId) ? "identity" : "parked").sort())
      .toEqual(["identity", "parked", "planner"]);
  });

  it("adds the submitted reviews of a held world", async () => {
    const f = await paidProduction("prod-hold-reviews");
    await db.worldBudgetLedger.create({ data: { worldId: f.gameId + ":board-wizard", snapshotJson: JSON.stringify({ worldId: f.gameId + ":board-wizard",
      requests: [{ requestKey: "board-review:synthetic", scope: "judge", operationFingerprint: "a".repeat(64), reserveMicroUsd: 60_000,
        origin: "reserved", unknownReasons: [], conflicts: [], state: "pending" }] }) } });
    const { watch } = context();
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([]);
    vi.stubEnv("CHILD_PROVIDER_GRANT", "");
    await watch();
    expect((await holdsOf(f.gameId)).map(h => [h.reason, h.detail])).toEqual([["production-authority-not-live", "authority"],
      ["reviews-in-held-world", "judge=1"]]);
  });

  it("names the refusal of a painted world's publication, and an unresolved request in its ledger, after the grace", async () => {
    const f = await paidProduction("prod-hold-publication");
    // 27 painted and reviewed hides: the engine's own publication is the next step.
    const scene = await db.gameScene.findFirstOrThrow({ where: { gameId: f.gameId }, orderBy: { orderIndex: "asc" } });
    for (let i = 0; i < 27; i++) await db.targetInstance.create({ data: { id: `ti-${f.gameId}-${i}`, gameSceneId: scene.id,
      targetId: "hold-" + i, targetType: "child", slotAId: "a", slotBId: "b", variants: { create: { id: `tva-${f.gameId}-${i}`,
        variant: "A", slotId: "a", status: "GENERATED", assetId: `ast-${f.gameId}-${i}`,
        judgeJson: JSON.stringify({ reviewState: "board-review-complete", qualityDisposition: { state: "acceptable" } }) } } } });
    const { watch, alerts } = context();
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([]);
    const later = (minutes: number) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + minutes * 60_000); };
    later(16);
    const ledgerOf = (requests: unknown[]) => db.worldBudgetLedger.upsert({ where: { worldId: f.gameId + ":board-wizard" },
      create: { worldId: f.gameId + ":board-wizard", snapshotJson: JSON.stringify({ worldId: f.gameId + ":board-wizard", requests }) },
      update: { snapshotJson: JSON.stringify({ worldId: f.gameId + ":board-wizard", requests }) } });
    const open = async () => (await holdsOf(f.gameId)).filter(h => h.action === PRODUCTION_HOLD_OPEN).map(h => [h.reason, h.detail, h.episode]);
    // Painted 16 minutes ago and still unpublished: the publication's refusal is named.
    await watch();
    expect(await open()).toEqual([["publication-refused", "ledger-missing", 0]]);
    // A complete ledger and a private photo: the world may publish, so it is not held.
    await ledgerOf([]);
    await watch();
    expect(await open()).toEqual([]);
    // The photo is required to publish.
    await db.childProfile.update({ where: { id: f.claim.childId }, data: { originalPhotoAssetId: null } });
    await watch();
    expect(await open()).toEqual([["publication-refused", "photo", 1]]);
    // A request still pending in the world's ledger is its own reason: production has no isolated-failure allowance.
    await ledgerOf([{ requestKey: "image:synthetic", scope: "image", operationFingerprint: "b".repeat(64), reserveMicroUsd: 200_000,
      origin: "reserved", unknownReasons: [], conflicts: [], state: "pending" }]);
    await watch();
    expect(await open()).toEqual([["ledger-unresolved", "pending=1 unknown=0 conflicts=0", 0]]);
    vi.useRealTimers();
    expect(alerts().map(m => m.text.match(/(publication-refused|ledger-unresolved): [a-z0-9= -]+/)?.[0])).toEqual([
      "publication-refused: ledger-missing", "publication-refused: photo", "ledger-unresolved: pending=1 unknown=0 conflicts=0"]);
  });

  it("counts the refusals of a published world's ready mail and holds it after the count", async () => {
    const f = await paidProduction("prod-hold-mail", "READY");
    const { ctx, watch, alerts } = context();
    for (let i = 0; i < READY_MAIL_ALERT_AFTER - 1; i++) await noteProductionReadyMailRefusal(ctx, f.gameId);
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([]);
    await noteProductionReadyMailRefusal(ctx, f.gameId);
    await watch();
    expect(await holdsOf(f.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "ready-mail-retrying", detail: "attempts=0 refusals=3", episode: 0 }]);
    expect(alerts()).toHaveLength(1);
  });

  it("holds a production world whose authorized deletion failed, and not a refused caller's", async () => {
    const f = await paidProduction("prod-hold-delete");
    const { ctx, alerts } = context();
    expect(await deleteGame(ctx, f.gameId, { type: "USER", id: "someone-else" }, "someone-else")).toBe(false);
    expect(await holdsOf(f.gameId)).toEqual([]);
    // A corrupt inventory: a candidate record that names another child.
    await db.auditLog.create({ data: { id: "aud_corrupt_" + f.gameId, actorType: "SYSTEM", action: "identity-best-of-two:candidate",
      entityType: "Game", entityId: f.gameId, metaJson: JSON.stringify({ childId: "chl-another" }) } });
    await expect(deleteGame(ctx, f.gameId, { type: "USER", id: f.userId }, f.userId)).rejects.toThrow("LOCAL_PATCH_DELETE");
    expect(await db.game.findUniqueOrThrow({ where: { id: f.gameId } })).toMatchObject({ deletedAt: null });
    expect(await holdsOf(f.gameId)).toEqual([{ action: PRODUCTION_HOLD_OPEN, reason: "deletion-failed", detail: "LOCAL_PATCH_DELETE", episode: 0 }]);
    expect(alerts()).toHaveLength(1);
    // The watch never clears a failed deletion while the world is still there.
    const { watch } = context();
    await watch();
    expect((await holdsOf(f.gameId)).map(h => h.action)).toEqual([PRODUCTION_HOLD_OPEN]);
  });

  it("reads and writes nothing for a QA world, and nothing outside production", async () => {
    state.production = false;
    const f = await draft("qa-hold-untouched", "journey", true);
    await f.checkout();
    await db.game.update({ where: { id: f.gameId }, data: { status: "TARGETS_GENERATING", paidAt: new Date() } });
    await db.generationJob.create({ data: { id: "job_" + f.gameId, gameId: f.gameId, status: "FAILED", currentStep: QA_PLANNER_NO_PATH, stepsJson: "{}" } });
    const { ctx, watch, alerts } = context();
    expect(await watch()).toEqual({ watched: 0, opened: 0, cleared: 0, failed: 0 });
    await noteProductionReadyMailRefusal(ctx, f.gameId);
    state.production = true; // a production deployment still never reads a QA trial world as a production one
    await watch();
    expect(await db.auditLog.count({ where: { entityId: f.gameId, action: { startsWith: "production-hold" } } })).toBe(0);
    expect(alerts()).toEqual([]);
  });
});
