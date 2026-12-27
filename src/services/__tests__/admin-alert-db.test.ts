import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "@/lib/test-schema";
import type { Container } from "../container";
import type { EmailMessage } from "../../infra/email/types";
import { alertStalledGeneration } from "../generation-health.service";
import { adminAlertNotificationPrefix, ADMIN_ALERT_PENDING_ACTION, retryFailedAdminAlerts, sendAdminAlert } from "../admin-alert.service";

vi.mock("../local-patch-notifications", () => ({ deliverLocalPatchNotifications: vi.fn(async () => undefined) }));
vi.mock("../admin.service", () => ({ failedSpotsForAdmin: vi.fn(async () => []), generationCostForDisplay: vi.fn(async () => null) }));

// Games, blobs, receipts, transactions, unique indexes and CAS updates use real
// SQLite. Only provider transport and unrelated generation reads are mocked.
let db: PrismaClient, scratch: string, start: number;
const input = { gameId: "game_test", kind: "delivered-with-problems" as const, problems: ["Synthetic current problem"] };
const legacyAction = "admin-alert:delivered-with-problems";
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-alerts-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
  await db.user.create({ data: { id: "parent_test", email: "parent@example.invalid" } });
});
beforeEach(async () => {
  start = Date.now(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(start);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await db.auditLog.deleteMany(); await db.fileBlob.deleteMany(); await db.order.deleteMany(); await db.game.deleteMany();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => {
  await db?.$disconnect();
  if (scratch) {
    const resolved = realpathSync(scratch);
    if (path.dirname(resolved) !== realpathSync(tmpdir()) || !path.basename(resolved).startsWith("findme-alerts-")) throw Error("Refusing cleanup outside isolated alert-test directory");
    rmSync(resolved, { recursive: true, force: true });
  }
});
async function game(id = input.gameId, status = "DELIVERED") {
  await db.game.create({ data: { id, ownerId: "parent_test", status, lastError: "Synthetic current problem", createdAt: new Date(start - 60_000) } });
}
function container(options: { receiptFailure?: boolean } = {}) {
  const requests: EmailMessage[] = [], reads = vi.fn((args: Prisma.AuditLogFindManyArgs) => db.auditLog.findMany(args));
  let receiptFailure = options.receiptFailure === true;
  const writes = vi.fn(async (args: Prisma.AuditLogUpdateManyArgs) => {
    if (receiptFailure && args.data.action === "admin-alert:notification-sent") { receiptFailure = false; throw Error("Synthetic lost receipt write"); }
    return db.auditLog.updateMany(args);
  });
  const auditDelegate = new Proxy(db.auditLog, { get(target, property) {
    if (property === "findMany") return reads;
    if (property === "updateMany") return writes;
    return Reflect.get(target, property);
  } });
  const database = new Proxy(db, { get(target, property) {
    if (property === "auditLog") return auditDelegate;
    const value: unknown = Reflect.get(target, property);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const send = vi.fn(async (message: EmailMessage) => { requests.push(structuredClone(message)); return { id: "provider_test" }; });
  const c = { db: database, adminEmails: ["ops@example.invalid"], appUrl: "https://example.invalid", email: { id: "console", send } } as unknown as Container;
  return { c, send, requests, reads };
}
async function notices() { return db.auditLog.findMany({ where: { id: { startsWith: "aud_aan_" } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }); }

describe("durable admin notifications with real SQLite", () => {
  it("keeps a paid no-progress alert relevant after a fresh job heartbeat", async () => {
    const f = container();
    await game(input.gameId, "TARGETS_GENERATING");
    const paidAt = new Date(start - 40 * 60_000);
    await db.order.create({ data: { id: "paid-alert-order", gameId: input.gameId, userId: "parent_test",
      provider: "mock", paymentStatus: "PAID", paidAt, packageTier: "ONE_WORLD", amountAgorot: 100 } });
    await db.generationJob.create({ data: { id: "job_" + input.gameId, gameId: input.gameId,
      currentStep: "local-patch", updatedAt: new Date(start), noProgressSince: paidAt, noProgressClaims: 4 } });
    await sendAdminAlert(f.c, { gameId: input.gameId, kind: "generation-stalled" });
    expect(f.send).toHaveBeenCalledOnce();
  });

  it("commits one immutable payload and one unique claim across concurrent direct and cron callers", async () => {
    await game(); const f = container();
    let entered!: () => void, release!: () => void;
    const sending = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
    f.send.mockImplementation(async mail => { f.requests.push(structuredClone(mail)); entered(); await gate; return { id: "provider_test" }; });
    const first = sendAdminAlert(f.c, input), second = sendAdminAlert(f.c, input); await sending;
    const rows = await notices();
    expect(rows).toHaveLength(1); expect(JSON.parse(rows[0]!.metaJson!).state).toBe("sending");
    expect(await db.fileBlob.count()).toBe(1);
    expect((await retryFailedAdminAlerts(f.c)).retried).toBe(0);
    release(); await Promise.all([first, second]);
    expect(f.send).toHaveBeenCalledOnce();
    const receipt = (await notices())[0]!;
    expect(receipt.action).toBe("admin-alert:notification-sent");
    expect(f.requests[0]!.idempotencyKey).toBe(receipt.id);
    const blob = await db.fileBlob.findFirstOrThrow(); expect(JSON.parse(Buffer.from(blob.data).toString())).toEqual(f.requests[0]);
    expect(receipt.metaJson).not.toContain("@example.invalid");
  }, 20_000);

  it("rolls back private payload insertion if durable intent insertion fails", async () => {
    await game(); const f = container();
    // Inject a failure inside the actual isolated database transaction.
    await db.$executeRawUnsafe("CREATE TRIGGER test_alert_intent_failure BEFORE INSERT ON AuditLog WHEN NEW.action = 'admin-alert:notification-pending' BEGIN SELECT RAISE(ABORT, 'synthetic intent failure'); END");
    try {
      await sendAdminAlert(f.c, input);
      expect(f.send).not.toHaveBeenCalled(); expect(await db.fileBlob.count()).toBe(0); expect(await notices()).toEqual([]);
    } finally { await db.$executeRawUnsafe("DROP TRIGGER test_alert_intent_failure"); }
  });

  it.each(["acknowledgement", "receipt write"])("replays the same stored key and body after losing the %s", async loss => {
    await game(); const f = container({ receiptFailure: loss === "receipt write" }), accepted = new Map<string, EmailMessage>();
    f.send.mockImplementation(async mail => {
      f.requests.push(structuredClone(mail)); accepted.set(mail.idempotencyKey!, structuredClone(mail));
      if (loss === "acknowledgement" && f.requests.length === 1) throw Error("Provider accepted; acknowledgement lost");
      return { id: "same_provider_receipt" };
    });
    expect((await sendAdminAlert(f.c, input)).failed).toEqual(["ops@example.invalid"]);
    vi.setSystemTime(start + 2 * 60_000);
    await db.game.update({ where: { id: input.gameId }, data: { lastError: "Different current synthetic problem" } });
    f.c.appUrl = "https://changed.example.invalid";
    expect((await retryFailedAdminAlerts(f.c)).retried).toBe(1);
    expect(f.requests).toHaveLength(2); expect(f.requests[1]).toEqual(f.requests[0]); expect(accepted.size).toBe(1);
    expect(JSON.parse((await notices())[0]!.metaJson!)).toMatchObject({ state: "sent", attempts: 2, firstAttemptAt: start });
  });

  it("crosses tied-timestamp legacy pages and quarantines uncertain failures while preserving lifetime successes", async () => {
    const f = container(), failureTime = new Date(start - 12 * 60 * 60_000), historicalTime = new Date(start - 30 * 86400_000);
    const historical = Array.from({ length: 105 }, (_, i) => ({ id: `legacy_sent_${i}`, actorType: "SYSTEM", action: legacyAction,
      entityType: "Game", entityId: `resolved_${i}`, createdAt: historicalTime, metaJson: JSON.stringify({ sentTo: ["OPS@example.invalid"] }) }));
    const failed = Array.from({ length: 105 }, (_, i) => ({ id: `legacy_failed_${String(i).padStart(3, "0")}`, actorType: "SYSTEM", action: `${legacyAction}:failed`,
      entityType: "Game", entityId: `resolved_${i}`, createdAt: failureTime, metaJson: JSON.stringify({ failedTo: ["ops@example.invalid"] }) }));
    const repeated = Array.from({ length: 25 }, (_, i) => ({ id: `legacy_uncertain_${i}`, actorType: "SYSTEM", action: `${legacyAction}:failed`,
      entityType: "Game", entityId: "uncertain", createdAt: failureTime, metaJson: JSON.stringify({ failedTo: ["ops@example.invalid"] }) }));
    await db.auditLog.createMany({ data: [...historical, ...failed, ...repeated] });
    expect(await retryFailedAdminAlerts(f.c)).toEqual({ retried: 0 });
    const receipts = await notices(); expect(receipts).toHaveLength(106);
    expect(receipts.filter(row => row.action === "admin-alert:notification-sent")).toHaveLength(105);
    expect(receipts.find(row => row.entityId === "uncertain")!.action).toBe("admin-alert:notification-unknown");
    expect(f.reads.mock.calls.filter(([query]) => query.take === 100 && typeof query.where?.action === "object"
      && "in" in query.where.action && query.where.action.in?.includes(`${legacyAction}:failed`))).toHaveLength(2);
    vi.setSystemTime(start + 2 * 86400_000);
    await sendAdminAlert(f.c, { ...input, gameId: "uncertain" }); await sendAdminAlert(f.c, { ...input, gameId: "resolved_0" });
    expect(await retryFailedAdminAlerts(f.c)).toEqual({ retried: 0 });
    expect(f.send).not.toHaveBeenCalled(); expect(await db.fileBlob.count()).toBe(0); expect(await notices()).toHaveLength(106);
  });

  it("gives the 21st new due intent its next turn after a bounded pass of twenty failures", async () => {
    const f = container();
    for (let i = 0; i < 21; i++) { const id = `fresh_${String(i).padStart(2, "0")}`; await game(id, "READY"); await sendAdminAlert(f.c, { ...input, gameId: id }); }
    expect(f.send).not.toHaveBeenCalled();
    await db.game.updateMany({ data: { status: "DELIVERED" } });
    await db.auditLog.updateMany({ where: { action: ADMIN_ALERT_PENDING_ACTION }, data: { createdAt: new Date(start - 1_000) } });
    const lastDueId = (await notices()).at(-1)!.entityId;
    vi.setSystemTime(start + 2 * 60_000);
    f.send.mockImplementation(async mail => { f.requests.push(structuredClone(mail)); throw Error("Synthetic provider outage"); });
    expect(await retryFailedAdminAlerts(f.c)).toEqual({ retried: 0 }); expect(f.requests).toHaveLength(20);
    expect((await notices()).filter(row => JSON.parse(row.metaJson!).attempts === 0)).toHaveLength(1);
    await retryFailedAdminAlerts(f.c); expect(f.requests).toHaveLength(21); expect(f.requests.at(-1)!.text).toContain(`/admin/orders/${lastDueId}`);
    expect((await notices()).every(row => JSON.parse(row.metaJson!).attempts === 1)).toBe(true);
    vi.setSystemTime(start + 4 * 60_000);
    f.send.mockImplementation(async mail => { f.requests.push(structuredClone(mail)); return { id: "provider_recovered" }; });
    expect((await retryFailedAdminAlerts(f.c)).retried).toBe(20); expect((await retryFailedAdminAlerts(f.c)).retried).toBe(1);
    expect((await notices()).every(row => row.action === "admin-alert:notification-sent")).toBe(true);
    expect(f.requests).toHaveLength(42);
  }, 20_000);
});

describe("paid generation stall episodes", () => {
  const minute = 60_000;
  const id = input.gameId;
  const at = (minutes: number) => vi.setSystemTime(start + minutes * minute);
  async function paidWorld() {
    await game(id, "AVATAR_GENERATING");
    const paidAt = new Date(start);
    await db.game.update({ where: { id }, data: { styleVersion: "local-patch-world-v1", paidAt } });
    await db.order.create({ data: { id: "order_alert", gameId: id, userId: "parent_test", provider: "mock",
      packageTier: "ONE_WORLD", amountAgorot: 100, paidAt, paymentStatus: "PAID" } });
    await db.generationJob.create({ data: { id: "job_" + id, gameId: id, currentStep: "local-patch", updatedAt: paidAt } });
    return container();
  }
  async function hide(slot: number, suffix = "") {
    await db.auditLog.create({ data: { id: "publish_" + slot + suffix, actorType: "SYSTEM",
      entityId: id, entityType: "Game", action: "local-patch:published-by-policy", createdAt: new Date(),
      metaJson: JSON.stringify({ decision: "allowed-by-policy", gameId: id, variantId: "slot_" + slot, identityAssetId: "sheet" }) } });
  }
  it("ignores normal gaps, recognizes a real approval, re-arms and sends one reminder across two workers", async () => {
    const f = await paidWorld();
    const sweep = () => alertStalledGeneration(f.c);
    at(22); await sweep();
    await db.childProfile.create({ data: { id: "child_clock", displayName: "SyntheticSecret", identityAssetId: "sheet", ownerId: "parent_test" } });
    await db.game.update({ where: { id }, data: { childProfileId: "child_clock", status: "TARGETS_GENERATING" } });
    await db.auditLog.create({ data: { id: "selected", actorType: "SYSTEM", entityType: "Asset",
      entityId: "sheet", action: "board-wizard:identity-style-reviewed", createdAt: new Date(),
      metaJson: JSON.stringify({ approved: true, identityAssetId: "sheet", automaticSelection: { selectedIdentityAssetId: "sheet" } }) } });
    at(32); await sweep(); expect(f.requests).toHaveLength(0);
    await hide(1);
    at(43); await hide(1, "_duplicate"); await sweep(); expect(f.requests).toHaveLength(0);
    at(44); await Promise.all([sweep(), sweep()]);
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0]!.text).toContain("12");
    at(73); await sweep(); expect(f.requests).toHaveLength(1);
    at(74); await Promise.all([sweep(), sweep()]);
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1]!.subject).toContain("תזכורת");
    at(75); await hide(2); await sweep();
    at(86); await sweep(); expect(f.requests).toHaveLength(2);
    at(87); await sweep(); expect(f.requests).toHaveLength(2);
    at(103); await sweep(); expect(f.requests).toHaveLength(2);
    at(104); await sweep(); expect(f.requests).toHaveLength(3);
    expect(f.requests[2]!.subject).not.toContain("תזכורת");
    expect(new Set(f.requests.map(m => m.idempotencyKey)).size).toBe(3);
    expect(JSON.stringify(f.requests)).not.toMatch(/SyntheticSecret|parent@example|Synthetic current problem/);
    await db.game.update({ where: { id }, data: { deliveredAt: new Date() } });
    at(1600); await sweep(); expect(f.requests).toHaveLength(3);
  });
  it("does not send on every hide in a slow world with a first approval every 13 minutes", async () => {
    const f = await paidWorld();
    const mailed: number[] = [];
    for (let t = 1; t <= 27 * 13; t++) {
      at(t);
      if (t % 13 === 1) await hide(1 + Math.floor(t / 13));
      if (t % 13 === 0 || t % 13 === 1) {
        const before = f.requests.length;
        await alertStalledGeneration(f.c);
        if (f.requests.length > before) mailed.push(t);
      }
    }
    expect(mailed).toEqual([13, 52, 91, 130, 169, 208, 247, 286, 325]);
  });
  it("paces an immediate block even if other hides continue to land", async () => {
    const f = await paidWorld();
    await db.generationJob.update({ where: { id: "job_" + id }, data: { currentStep: "local-patch:needs-release" } });
    for (const t of [1, 2, 5, 30, 31]) {
      at(t); await hide(t); await alertStalledGeneration(f.c);
      expect(f.requests).toHaveLength(t === 31 ? 2 : 1);
    }
    expect(f.requests[0]!.text).toContain("נדרשת בדיקה");
  });
  it("starts photo follow-up at the request, even after a much older payment, then at most daily", async () => {
    const f = await paidWorld();
    at(1500);
    await db.game.update({ where: { id }, data: { status: "NEEDS_NEW_PHOTO", updatedAt: new Date() } });
    await db.auditLog.create({ data: { id: "photo_request", actorType: "SYSTEM", entityId: id, entityType: "Game",
      action: "status:AVATAR_GENERATING->NEEDS_NEW_PHOTO", createdAt: new Date() } });
    at(2939); await db.game.update({ where: { id }, data: { updatedAt: new Date() } });
    for (const [t, count] of [[2939, 0], [2940, 1], [2970, 1], [4379, 1], [4380, 2]] as const) {
      at(t); await alertStalledGeneration(f.c); expect(f.requests).toHaveLength(count);
    }
    expect(f.requests[0]!.subject).toContain("תמונה חדשה");
    expect(f.requests[1]!.text).toContain("ממתינים למשפחה");
    await db.game.update({ where: { id }, data: { status: "DELIVERED", deliveredAt: new Date() } });
    at(6000); await alertStalledGeneration(f.c); expect(f.requests).toHaveLength(2);
  });
  it("does not mistake a fresh job claim for a successful identity after 24 minutes", async () => {
    const f = await paidWorld();
    at(23); await alertStalledGeneration(f.c); expect(f.send).not.toHaveBeenCalled();
    at(24); await db.generationJob.update({ where: { id: "job_" + id }, data: { updatedAt: new Date() } });
    await alertStalledGeneration(f.c); expect(f.send).toHaveBeenCalledOnce();
  });
  it("cancels an old outbox entry even if the next episode is already late by the retry", async () => {
    const f = await paidWorld();
    at(30); f.send.mockRejectedValueOnce(Error("temporary"));
    await alertStalledGeneration(f.c);
    at(31); await hide(1);
    at(45); await retryFailedAdminAlerts(f.c);
    expect(f.send).toHaveBeenCalledOnce();
    expect((await notices())[0]?.action).toBe("admin-alert:notification-cancelled");
    await alertStalledGeneration(f.c); expect(f.requests).toHaveLength(1);
  });
  it("retires a queued pre-upgrade email without ever resending its personal fields", async () => {
    const f = await paidWorld();
    at(30);
    const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
    const to = "ops@example.invalid", kind = "generation-stalled";
    const key = "aud_aan_" + sha(JSON.stringify([id, kind, to])).slice(0, 40);
    const bytes = Buffer.from(JSON.stringify({ tag: "admin-alert", to, idempotencyKey: key,
      subject: "SyntheticSecret", html: "parent@example.invalid", text: "parent@example.invalid" }));
    const payloadKey = adminAlertNotificationPrefix(id) + key + ".json";
    await db.fileBlob.create({ data: { key: payloadKey, contentType: "application/json", data: new Uint8Array(bytes) } });
    await db.auditLog.create({ data: { id: key, actorType: "SYSTEM", action: ADMIN_ALERT_PENDING_ACTION,
      entityId: id, entityType: "Game", createdAt: new Date(), metaJson: JSON.stringify({
        version: "admin-alert-notification/v1", kind, state: "pending", payloadKey, payloadSha256: sha(bytes),
        recipientSha256: sha(to), attempts: 0, firstAttemptAt: null, nextAttemptAt: 0, leaseUntil: 0,
      }) } });
    await retryFailedAdminAlerts(f.c);
    expect(f.send).not.toHaveBeenCalled();
    expect((await notices())[0]?.action).toBe("admin-alert:notification-cancelled");
    await alertStalledGeneration(f.c);
    expect(f.requests).toHaveLength(1);
    expect(JSON.stringify(f.requests)).not.toMatch(/SyntheticSecret|parent@example/);
  });
  it("starts a fresh clock at READY and stops when delivery is recorded", async () => {
    const f = await paidWorld();
    at(27);
    await db.game.update({ where: { id }, data: { status: "READY", readyAt: new Date() } });
    at(38); await alertStalledGeneration(f.c); expect(f.requests).toHaveLength(0);
    at(39); await alertStalledGeneration(f.c); expect(f.requests).toHaveLength(1);
    await db.game.update({ where: { id }, data: { status: "DELIVERED", deliveredAt: new Date() } });
    at(70); await alertStalledGeneration(f.c); expect(f.requests).toHaveLength(1);
  });
  it.each(["REFUNDED", "CANCELLED", "DELIVERED", "DELETED"])("reminds an old paid order only until %s", async status => {
    const f = await paidWorld();
    at(1500); await alertStalledGeneration(f.c);
    expect(f.send).toHaveBeenCalledOnce();
    if (status === "REFUNDED") await db.order.update({ where: { id: "order_alert" }, data: { paymentStatus: status, refundedAt: new Date() } });
    else await db.game.update({ where: { id }, data: { status } });
    at(1600); await alertStalledGeneration(f.c); expect(f.send).toHaveBeenCalledOnce();
  });
});
