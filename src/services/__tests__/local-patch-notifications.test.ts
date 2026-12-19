import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { DbStorage } from "../../infra/storage/db";
import type { EmailMessage } from "../../infra/email/types";
import type { Container } from "../container";
import { composeGame, composeScene } from "../../domain/game/compose";
import { GameConfigSchema } from "../../domain/game/config";
import { localPatchBoardsForVersion } from "../../domain/scene/local-patch-catalog";
import { sceneBySlug } from "../scene-catalog.service";
import { boardsOfWorlds } from "../world-catalog.service";
import { updateGift } from "../game.service";
import { resendGameMail } from "../publish.service";
import { rebindLocalPatchNotificationAvatar, rebindLocalPatchNotificationGift, verifyLocalPatchNoticeConfig } from "../local-patch-notifications";
import { seedApprovedGame } from "../generation/__tests__/local-patch-fixtures";
import { enqueueLocalPatchNotifications, deliverLocalPatchNotifications, localPatchConcerns, localPatchNotificationPrefix, supersedePendingReadyNotices } from "../local-patch-notifications";
import { deleteLocalPatchGame } from "../generation/local-patch-deletion";
import { hasLocalPatchPublicationPolicy, recordLocalPatchPublicationPolicy, type LocalPatchPublicationBinding } from "../generation/local-patch-publication-policy";
import { ResendEmailProvider } from "../../infra/email/resend";
import { MockAvatarProvider, NoopFaceDetector } from "../../infra/generation/mock";
import { NoPatchJudge } from "../../infra/generation/judge";
import { MockPaymentProvider } from "../../infra/payment/mock";
import { InlineJobRunner } from "../../infra/jobs/inline";
import { NoopAnalytics } from "../../infra/analytics/console";
import { JUDGE_CHECKS, localPatchVerdictSchema } from "../generation/local-patch-judge";
import { resolvePlayToken, rotatePlayerLink, tokenForLink } from "../share-link.service";
import { gameReadyEmail } from "../email/templates";
import { generationCostCents, generationCostForDisplay, localPatchCostForDisplay, recutAvatar } from "../admin.service";
import { boardWizardBudgetOf, boardWizardWorldId } from "../generation/board-conditioned-wizard";
import { bill } from "../generation/__tests__/local-patch-fixtures";

vi.mock("../../lib/env", () => ({
  env: () => ({ APP_ENV: "qa", GENERATION_ENABLED: "on", GENERATION_DAILY_CENTS: 0 }),
  spendGuard: () => ({ appEnv: "qa", realGeneration: true, testers: [] }), flag: () => false, adminEmails: () => [],
}));

let scratch: string, db: PrismaClient, c: Container;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(realpathSync(tmpdir()), "findme-advisory-mail-")));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "mail.sqlite").split(path.sep).join("/")}` } } });
  await applyTestSchema(db);
  c = { db, storage: new DbStorage(db), secret: "synthetic-mail-secret", appUrl: "https://qa.example.invalid",
    email: { id: "resend", send: async () => ({ id: "synthetic-mail" }) }, adminEmails: ["admin@example.invalid"],
    analytics: new NoopAnalytics(), avatars: new MockAvatarProvider(), faces: new NoopFaceDetector(),
    judge: new NoPatchJudge(), payment: new MockPaymentProvider("https://qa.example.invalid", "test-secret"), jobs: new InlineJobRunner() };
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("No network in notification tests"); }));
});
afterAll(async () => {
  vi.unstubAllGlobals(); vi.restoreAllMocks(); await db.$disconnect();
  const target = path.resolve(scratch);
  if (path.dirname(target) === realpathSync(tmpdir()) && path.basename(target).startsWith("findme-advisory-mail-")) rmSync(target, { recursive: true, force: true });
});

async function seed(gameId: string, avatarId = "synthetic-avatar", partial = false, version: 7 | 12 | 13 = 7) {
  const world = new Set(boardsOfWorlds([version === 13 ? "kingdom" : "journey"]));
  const boards = localPatchBoardsForVersion(version).filter(board => version === 7 || world.has(board.board));
  const original = await seedApprovedGame(c, db, { gameId, status: "READY", styleVersion: "local-patch-world-v1",
    scenes: boards.map(board => ({ slug: board.board, version })) });
  const child = { name: "Yuval", avatarUrl: `/api/assets/${avatarId}` };
  const scenes = boards.map((board, boardIndex) => {
    const originalDef = sceneBySlug(board.board, version);
    const def = partial && boardIndex < 2 ? { ...originalDef, targets: originalDef.targets.slice(0, 4) } : originalDef;
    const composed = composeScene(def, child, def.targets.map(target => ({ targetId: target.id,
      sprite: { kind: "image" as const, url: `/api/assets/${gameId}-${target.id}`, width: 512, height: 768 } })), "he");
    return { ...composed, playMode: "find-any" as const, appearancesPerBoard: def.targets.length as 3 | 4 | 5, findsRequiredToAdvance: 3 as const };
  });
  const config = GameConfigSchema.parse(composeGame({ gameId, child, scenes, locale: "he", styleVersion: "local-patch-world-v1", packageTier: "ONE_WORLD" }));
  await db.game.update({ where: { id: gameId }, data: { configJson: JSON.stringify(config), readyAt: new Date() } });
  let index = 0;
  for (const board of boards) for (const hide of board.hides) {
    const id = `${gameId}-${index++}`;
    await db.asset.create({ data: { id: `ast-${id}`, ownerId: original.userId, type: "TARGET_SPRITE", visibility: "GAME", status: "READY",
      storagePath: `game/ast-${id}.png`, mimeType: "image/png", bytes: original.sheet.length, width: 512, height: 768,
      provider: "local-patch", providerRequestId: gameId } });
    await c.storage.put(`game/ast-${id}.png`, original.sheet, "image/png");
    await db.targetInstance.create({ data: { id: `tgt-${id}`, gameSceneId: `gsc-${gameId}-${board.board}`, targetId: hide.targetId,
      spriteKind: "image", targetType: "child", slotAId: `${hide.targetId}-a`, slotBId: `${hide.targetId}-b`,
      variants: { create: { id: `tva-${id}`, variant: "A", slotId: `${hide.targetId}-a`, status: "GENERATED", assetId: `ast-${id}`, provider: "local-patch",
        attempts: 1, judgeJson: JSON.stringify({ hide: hide.id, verdict: index <= 2 ? { verdict: index === 1 ? "fail" : "unsure", reason: "Looks too realistic <not HTML>", faults: ["one", "two"] } : { verdict: "pass", reason: "Fine" } }) } } } });
  }
  await db.$transaction(tx => enqueueLocalPatchNotifications(c, tx, gameId, config));
  return { ...original, config };
}

describe("advisory notification outbox", () => {
  it.each([12, 13] as const)("preserves a pending ready email across dedication edits in v%i", async version => {
    const item = await seed("mail-gift-" + version, undefined, false, version);
    expect(item.config.scenes.flatMap(scene => scene.targets)).toHaveLength(27);
    const ready: EmailMessage[] = [];
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const send = async (message: EmailMessage) => {
        if (message.tag === "game-ready") {
          ready.push(message);
          if (ready.length === 1) throw new Error("Synthetic mail timeout");
        }
        return { id: "synthetic-mail" };
      };
      const mock = { ...c, email: { id: "resend" as const, send } };
      await deliverLocalPatchNotifications(mock, item.gameId);
      expect(ready).toHaveLength(1);
      const pending = { entityId: item.gameId, action: "local-patch:notification-pending" };
      const notice = async () => JSON.parse((await db.auditLog.findFirstOrThrow({ where: pending })).metaJson!);
      const before = await notice();
      expect(before).toMatchObject({ kind: "ready", attempts: 1, state: "failed" });
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, before.configSha256, JSON.stringify(item.config))).toBe(true);
      for (const message of ["First dedication", "Final dedication"])
        expect(await updateGift(mock, item.gameId, item.userId, { message })).toBe(true);
      const after = await notice();
      expect(after.configSha256).not.toBe(before.configSha256);
      expect(after).toEqual({ ...before, configSha256: after.configSha256 });
      const current = (await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).configJson!;
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, before.configSha256, current)).toBe(true);
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, "a".repeat(64), current)).toBe(false);
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, before.configSha256, current + " ")).toBe(false);
      expect(await verifyLocalPatchNoticeConfig(db, "other", before.configSha256, current)).toBe(false);
      const history = await db.auditLog.findMany({ where: { entityId: item.gameId, action: "local-patch:notification-config/v1" } });
      expect(history).toHaveLength(2);
      expect(JSON.stringify(history)).not.toContain("dedication");
      const first = history.find(row => JSON.parse(row.metaJson!).sequence === 1)!;
      await db.auditLog.update({ where: { id: first.id }, data: { actorType: "USER" } });
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, before.configSha256, current)).toBe(false);
      await db.auditLog.update({ where: { id: first.id }, data: { actorType: "SYSTEM", metaJson: "{}" } });
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, before.configSha256, current)).toBe(false);
      await db.auditLog.update({ where: { id: first.id }, data: { metaJson: first.metaJson } });
      const readyRow = await db.auditLog.findFirstOrThrow({ where: pending });
      await db.auditLog.update({ where: { id: readyRow.id }, data: { metaJson: JSON.stringify({ ...after, payloadSha256: "f".repeat(64) }) } });
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, before.configSha256, current)).toBe(false);
      await db.auditLog.update({ where: { id: readyRow.id }, data: { metaJson: readyRow.metaJson } });
      expect(await verifyLocalPatchNoticeConfig(db, item.gameId, before.configSha256, current)).toBe(true);
      await deliverLocalPatchNotifications(mock, item.gameId);
      expect(ready).toHaveLength(1);
      now += 61_000;
      await deliverLocalPatchNotifications(mock, item.gameId);
      expect(ready).toHaveLength(2);
      expect(JSON.stringify(ready[1]) === JSON.stringify(ready[0])).toBe(true);
      const game = await db.game.findUniqueOrThrow({ where: { id: item.gameId } });
      expect(game.status).toBe("DELIVERED");
      expect(JSON.parse(game.configJson!).gift).toEqual({ message: "Final dedication" });
    } finally { clock.mockRestore(); }
  });

  it("refuses a non-gift rebind and rolls an edit back while the sender owns its notice", async () => {
    const item = await seed("mail-gift-leased", undefined, false, 13);
    const original = await db.game.findUniqueOrThrow({ where: { id: item.gameId } });
    const changed = JSON.stringify({ ...item.config, child: { ...item.config.child, avatarUrl: "/api/assets/other" } });
    expect(await db.$transaction(tx => rebindLocalPatchNotificationGift(tx, {
      gameId: item.gameId, previousConfig: original.configJson!, nextConfig: changed,
    }))).toBe(false);
    const where = { entityId: item.gameId, action: "local-patch:notification-pending" };
    const rows = await db.auditLog.findMany({ where });
    const sender = rows.find(row => JSON.parse(row.metaJson!).kind === "ready")!;
    await db.auditLog.update({ where: { id: sender.id }, data: {
      metaJson: JSON.stringify({ ...JSON.parse(sender.metaJson!), state: "sending", leaseUntil: Date.now() + 60_000 }),
    } });
    const before = await db.auditLog.findMany({ where });
    expect(await updateGift(c, item.gameId, item.userId, { message: "Pending" })).toBe(false);
    expect(await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).toEqual(original);
    expect(await db.auditLog.findMany({ where })).toEqual(before);
    expect(await db.auditLog.count({ where: { entityId: item.gameId, action: "local-patch:notification-config/v1" } })).toBe(0);
  });

  it.each(["expired", "revoked", "inactive", "wrong-key", "valid"] as const)(
    "resends only an existing playable PLAYER link (%s)", async mode => {
      const item = await seed("mail-current-" + mode, undefined, false, 12);
      const where = { gameId: item.gameId };
      if (mode === "expired") await db.shareLink.updateMany({ where, data: { expiresAt: new Date(Date.now() - 60_000) } });
      if (mode === "revoked") await db.shareLink.updateMany({ where, data: { revokedAt: new Date() } });
      if (mode === "inactive") await db.shareLink.updateMany({ where, data: { active: false, revokedAt: new Date() } });
      const before = await db.shareLink.findMany({ where });
      const send = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-mail" }));
      const scoped = { ...c, secret: mode === "wrong-key" ? "synthetic-other-key" : c.secret, email: { id: "resend" as const, send } };
      const token = tokenForLink(scoped, before[0]!);
      expect((await resolvePlayToken(scoped, token)).ok).toBe(mode === "valid");
      const result = await resendGameMail(scoped, item.gameId, { type: "USER", id: item.userId });
      expect(result).toMatchObject({ ok: true, outcome: mode === "valid" ? "sent" : "failed" });
      expect(send).toHaveBeenCalledTimes(mode === "valid" ? 1 : 0);
      if (mode === "valid") expect(send.mock.calls[0]![0].text.includes(token)).toBe(true);
      expect(await db.shareLink.findMany({ where })).toEqual(before);
      expect((await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).status).toBe(mode === "valid" ? "DELIVERED" : "READY");
    });

  it.each(["failed", "leased"])("preserves immutable ready/report delivery through display repair when notices are %s", async state => {
    const gameId = `avatar-notice-${state}`, avatarId = `${gameId}-old-avatar`, item = await seed(gameId, avatarId);
    await db.asset.create({ data: { id: avatarId, ownerId: item.userId, type: "AVATAR", visibility: "GAME", status: "READY",
      storagePath: `game/${avatarId}.png`, mimeType: "image/png", width: 1024, height: 1024, bytes: item.sheet.length } });
    await c.storage.put(`game/${avatarId}.png`, item.sheet, "image/png");
    await db.childProfile.update({ where: { id: `chl-${gameId}` }, data: { avatarAssetId: avatarId } });
    const eventsWhere = { entityId: gameId, action: "local-patch:notification-pending" };
    let now = Date.now(); const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const seen: EmailMessage[] = [];
    try {
      if (state === "failed") {
        const failure = { ...c, email: { id: "resend" as const, send: async (message: EmailMessage) => { seen.push(message); throw new Error("unconfirmed send"); } } };
        expect(await deliverLocalPatchNotifications(failure, gameId)).toEqual({ sent: 0, failed: 2 });
      } else {
        const event = await db.auditLog.findFirstOrThrow({ where: eventsWhere });
        await db.auditLog.update({ where: { id: event.id }, data: { metaJson: JSON.stringify({ ...JSON.parse(event.metaJson!), state: "sending", leaseUntil: now + 60000 }) } });
      }
      const before = await db.auditLog.findMany({ where: eventsWhere, orderBy: { id: "asc" } });
      const payloads = await db.fileBlob.findMany({ where: { key: { startsWith: localPatchNotificationPrefix(gameId) } }, orderBy: { key: "asc" } });
      const gameBefore = await db.game.findUniqueOrThrow({ where: { id: gameId } });
      const unapproved = { ...item.config, child: { ...item.config.child, avatarUrl: "/api/assets/unauthorized" } };
      expect(await db.$transaction(tx => rebindLocalPatchNotificationAvatar(tx, { gameId, previousAvatarId: avatarId,
        avatarId: "unauthorized", previousConfig: gameBefore.configJson!, nextConfig: JSON.stringify(unapproved) }))).toBe(false);
      if (state === "leased") {
        await expect(recutAvatar(c, gameId, { type: "ADMIN", id: "admin" })).rejects.toMatchObject({ code: "conflict" });
        expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).configJson).toBe(gameBefore.configJson);
        expect((await db.childProfile.findUniqueOrThrow({ where: { id: `chl-${gameId}` } })).avatarAssetId).toBe(avatarId);
        expect(await db.auditLog.findMany({ where: eventsWhere, orderBy: { id: "asc" } })).toEqual(before);
        expect(await db.auditLog.count({ where: { entityId: gameId, action: "local-patch:notification-config/v1" } })).toBe(0);
      } else {
        expect(await recutAvatar(c, gameId, { type: "ADMIN", id: "admin" })).toEqual({ ok: true });
        const current = (await db.game.findUniqueOrThrow({ where: { id: gameId } })).configJson!;
        expect(await verifyLocalPatchNoticeConfig(db, gameId, digest(gameBefore.configJson!), current)).toBe(true);
        const after = await db.auditLog.findMany({ where: eventsWhere, orderBy: { id: "asc" } });
        expect(after).toHaveLength(2);
        for (let i = 0; i < before.length; i++) {
          expect(after[i]!.id).toBe(before[i]!.id);
          const oldMeta = JSON.parse(before[i]!.metaJson!), nextMeta = JSON.parse(after[i]!.metaJson!);
          expect(nextMeta.configSha256).not.toBe(oldMeta.configSha256);
          expect({ ...nextMeta, configSha256: oldMeta.configSha256 }).toEqual(oldMeta);
        }
        expect(await updateGift(c, gameId, item.userId, { message: "After display repair" })).toBe(true);
        const amended = (await db.game.findUniqueOrThrow({ where: { id: gameId } })).configJson!;
        expect(await verifyLocalPatchNoticeConfig(db, gameId, digest(gameBefore.configJson!), amended)).toBe(true);
        expect(await verifyLocalPatchNoticeConfig(db, gameId, digest(gameBefore.configJson!), current)).toBe(false);
        now += 61000;
        const successful: EmailMessage[] = [];
        const retry = { ...c, email: { id: "resend" as const, send: async (message: EmailMessage) => { successful.push(message); return { id: "confirmed" }; } } };
        expect(await deliverLocalPatchNotifications(retry, gameId)).toEqual({ sent: 2, failed: 0 });
        expect(successful).toEqual(seen); // Same bytes, recipient and provider idempotency key.
        expect((await db.game.findUniqueOrThrow({ where: { id: gameId } })).status).toBe("DELIVERED");
        expect(await deliverLocalPatchNotifications(retry, gameId)).toEqual({ sent: 0, failed: 0 });
      }
      expect(await db.fileBlob.findMany({ where: { key: { startsWith: localPatchNotificationPrefix(gameId) } }, orderBy: { key: "asc" } })).toEqual(payloads);
    } finally { clock.mockRestore(); }
  });

  it("counts every world-ledger scope once and never treats unresolved accounting as zero", async () => {
    const item = await seed("inclusive-cost"), world = boardWizardWorldId(item.gameId), budget = boardWizardBudgetOf(c);
    const before = await budget.audit(world);
    for (const scope of ["image", "judge", "identity"] as const) {
      await budget.reserve(world, { requestKey: `cost-${scope}`, operationFingerprint: `operation-${scope}`, reserveMicroUsd: 100_000, scope });
      await budget.settle(world, `cost-${scope}`, { ...bill(`cost-${scope}`, 12_345), costBasis: "conservative-upper-estimate" });
    }
    expect(await generationCostCents(c, item.gameId)).toBe((before.settledMicroUsd + 37_035) / 10_000);
    expect(await localPatchCostForDisplay(c, item.gameId)).toMatchObject({ estimated: true, unresolved: false, settledMicroUsd: before.settledMicroUsd + 37_035 });
    await budget.reserve(world, { requestKey: "uncertain-cost", operationFingerprint: "uncertain-operation", reserveMicroUsd: 50_000, scope: "judge" });
    await budget.markUnknown(world, "uncertain-cost", "provider receipt unavailable");
    expect(await generationCostForDisplay(c, item.gameId)).toBeNull();
    expect(await localPatchCostForDisplay(c, item.gameId)).toMatchObject({ unresolved: true, unknownCharges: 1, settledMicroUsd: before.settledMicroUsd + 37_035, reservedMicroUsd: 50_000 });
  });

  it("leaves events untouched when the drain deadline is exhausted or a claim stalls", async () => {
    const item = await seed("mail-deadline"), send = vi.fn(async () => ({ id: "must-not-send" }));
    const where = { entityId: item.gameId, action: "local-patch:notification-pending" };
    const before = await db.auditLog.findMany({ where, orderBy: { id: "asc" } });
    let now = Date.now(); const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const update = db.auditLog.updateMany.bind(db.auditLog);
    try {
      expect(await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId, { deadlineAt: now })).toEqual({ sent: 0, failed: 0 });
      const stalledDb = new Proxy(db, { get(target, property, receiver) {
        if (property !== "auditLog") return Reflect.get(target, property, receiver);
        return new Proxy(target.auditLog, { get(delegate, key, delegateReceiver) {
          if (key !== "updateMany") return Reflect.get(delegate, key, delegateReceiver);
          return async (args: Parameters<typeof update>[0]) => {
            const result = await update(args);
            if (typeof args.data.metaJson === "string" && args.data.metaJson.includes('"state":"sending"')) now += 20_000;
            return result;
          };
        } });
      } });
      await deliverLocalPatchNotifications({ ...c, db: stalledDb, email: { id: "resend", send } }, item.gameId, { deadlineAt: now + 20_000 });
      expect(send).not.toHaveBeenCalled();
      expect(await db.auditLog.findMany({ where, orderBy: { id: "asc" } })).toEqual(before);
    } finally { clock.mockRestore(); }
  });

  it("passes one bounded window through delivery and leaves later events pending", async () => {
    const item = await seed("mail-bounded"), seen: number[] = [];
    let now = Date.now(); const start = now, clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const send = vi.fn(async (_mail: EmailMessage, options?: { deadlineAt?: number }) => {
      seen.push(options!.deadlineAt!); now += 17_000; return { id: "first-only" };
    });
    try {
      expect(await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId)).toEqual({ sent: 1, failed: 0 });
      expect(seen).toEqual([start + 17_000]);
      expect(await db.auditLog.count({ where: { entityId: item.gameId, action: "local-patch:notification-pending" } })).toBe(1);
    } finally { clock.mockRestore(); }
  });

  it("bounds the real email transport through a stalled response body", async () => {
    const wire = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{"id":'));
      init!.signal!.addEventListener("abort", () => controller.error(new Error("deadline-aborted")), { once: true });
    } }), { status: 200 }));
    vi.stubGlobal("fetch", wire);
    try {
      const mail = { to: "parent@example.invalid", subject: "test", html: "test", text: "test", tag: "game-ready" as const };
      const provider = new ResendEmailProvider("synthetic-never-real", "test@example.invalid");
      await expect(provider.send(mail, { deadlineAt: Date.now() - 1 })).rejects.toThrow("deadline exhausted");
      expect(wire).not.toHaveBeenCalled();
      const start = Date.now();
      await expect(provider.send(mail, { deadlineAt: start + 100 })).rejects.toThrow("deadline-aborted");
      expect(Date.now() - start).toBeLessThan(1_000);
    } finally { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("No network"); })); }
  });
  it.each(["en", "he"] as const)("explains five/any-three only for the new ready email (%s)", locale => {
    const input = { to: "parent@example.invalid", childName: "Yuval", playLink: "https://qa.example.invalid/play/token", sceneCount: 9, locale };
    const next = gameReadyEmail({ ...input, playMode: "find-any" }), legacy = gameReadyEmail(input);
    const five = locale === "he" ? "חמישה מחבואים" : "five hiding spots";
    const three = locale === "he" ? "שלושה מחבואים" : "three hiding spots";
    expect(next.html).toContain(five); expect(next.text).toContain(five);
    expect(legacy.html).toContain(three); expect(legacy.html).not.toContain(five);
  });
  it.each(["en", "he"] as const)("describes the actual 43-hide partial world in ready mail (%s)", locale => {
    const message = gameReadyEmail({ to: "parent@example.invalid", childName: "Yuval", playLink: "https://qa.example.invalid/play/token",
      sceneCount: 9, locale, playMode: "find-any", targetCount: 43 });
    for (const body of [message.html, message.text]) {
      expect(body).toContain("43");
      expect(body).toContain(locale === "he" ? "שלוש מציאות" : "three");
      expect(body).not.toContain(locale === "he" ? "חמישה מחבואים בכל" : "five hiding spots in each");
    }
  });
  it("queues a truthful ready email for the selected published inventory", async () => {
    const item = await seed("partial-mail", "synthetic-avatar", true);
    const notice = await db.auditLog.findFirstOrThrow({ where: { entityId: item.gameId, action: "local-patch:notification-pending",
      metaJson: { contains: '"kind":"ready"' } } });
    const blob = await db.fileBlob.findUniqueOrThrow({ where: { key: JSON.parse(notice.metaJson!).key } });
    const message: EmailMessage = JSON.parse(Buffer.from(blob.data).toString());
    expect(message.text).toContain("43"); expect(message.html).not.toContain("חמישה מחבואים בכל");
    expect(item.config.scenes.map(scene => scene.targets.length)).toEqual([4, 4, 5, 5, 5, 5, 5, 5, 5]);
  });
  it("counts each current hide once, not its fault count or history", () => {
    const row = { assetId: "asset", board: "paris", targetId: "t", judgeJson: JSON.stringify({ hide: "paris-1", verdict: { verdict: "fail", reason: "cropped", faults: [1, 2, 3] } }) };
    expect(localPatchConcerns([row, row])).toHaveLength(1);
    expect(localPatchConcerns([{ ...row, judgeJson: "broken" }])[0]?.uncertainty).toBe(true);
  });

  it.each(["fail", "unsure"])("reports a raw %s even when all green fields derive a pass", verdict => {
    const parsed = localPatchVerdictSchema.parse({ ...Object.fromEntries(JUDGE_CHECKS.map(check => [check, "pass"])), verdict,
      reason: "Overall looks too photographic", faults: [] });
    expect(parsed.verdict).toBe("pass");
    const rows = [{ assetId: "asset", board: "paris", targetId: "t", judgeJson: JSON.stringify({ hide: "paris-1", verdict: parsed }) }];
    expect(localPatchConcerns(rows)).toEqual([{ board: "paris", hide: "paris-1", targetId: "t", uncertainty: true, reason: "Overall looks too photographic" }]);
  });

  it("reports a non-blocking uncertain check even with a derived and claimed pass", () => {
    const parsed = localPatchVerdictSchema.parse({ ...Object.fromEntries(JUDGE_CHECKS.map(check => [check, "pass"])), scaleRight: "unsure", verdict: "pass",
      reason: "Perspective makes the scale unclear", faults: [] });
    expect(parsed.verdict).toBe("pass");
    expect(localPatchConcerns([{ assetId: "asset", board: "paris", targetId: "t", judgeJson: JSON.stringify({ verdict: parsed }) }])).toHaveLength(1);
  });

  it("never records or reports a late acknowledgment after another sender has taken over", async () => {
    const item = await seed("mail-stale-claim");
    const claimed = await db.auditLog.findFirstOrThrow({ where: { entityId: item.gameId,
      action: "local-patch:notification-pending", metaJson: { contains: '"kind":"ready"' } } });
    const where = { id: claimed.id };
    let successor = "";
    const send = vi.fn(async (mail: EmailMessage) => {
      expect(mail.idempotencyKey).toBe(claimed.id);
      const row = await db.auditLog.findUniqueOrThrow({ where });
      const notice = JSON.parse(row.metaJson!);
      successor = JSON.stringify({ ...notice, attempts: 2, leaseUntil: notice.leaseUntil + 5_000 });
      await db.auditLog.update({ where, data: { metaJson: successor } });
      return { id: "stale-receipt" };
    });
    const scoped = { ...c, adminEmails: [], email: { id: "resend" as const, send } };
    expect(await deliverLocalPatchNotifications(scoped, item.gameId)).toEqual({ sent: 0, failed: 1 });
    expect(await db.auditLog.findUniqueOrThrow({ where })).toMatchObject({
      action: "local-patch:notification-pending", metaJson: successor });
    expect(await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).toMatchObject({ status: "READY", deliveredAt: null });
    expect(await deliverLocalPatchNotifications(scoped, item.gameId)).toEqual({ sent: 0, failed: 0 });
    expect(send).toHaveBeenCalledOnce();
  });

  it("treats a missing provider receipt as uncertain without marking the owner delivered", async () => {
    const item = await seed("mail-no-acknowledgment");
    const scoped = { ...c, adminEmails: [], email: { id: "resend" as const, send: async () => ({ id: " " }) } };
    expect(await deliverLocalPatchNotifications(scoped, item.gameId)).toEqual({ sent: 0, failed: 1 });
    expect(await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).toMatchObject({ status: "READY", deliveredAt: null });
    const row = await db.auditLog.findFirstOrThrow({ where: { entityId: item.gameId, action: "local-patch:notification-pending" } });
    expect(JSON.parse(row.metaJson!)).toMatchObject({ attempts: 1, state: "failed", leaseUntil: 0 });
  });

  it("records the acknowledged owner delivery timestamp once", async () => {
    const item = await seed("mail-delivered-timestamp");
    const startedAt = Date.now();
    const send = vi.fn(async () => ({ id: "synthetic-delivery-timestamp" }));
    const ready = { ...c, email: { id: "resend" as const, send } };
    expect(await deliverLocalPatchNotifications(ready, item.gameId)).toEqual({ sent: 2, failed: 0 });
    const delivered = await db.game.findUniqueOrThrow({ where: { id: item.gameId } });
    expect(delivered.status).toBe("DELIVERED");
    expect(delivered.deliveredAt).toBeInstanceOf(Date);
    expect(delivered.deliveredAt!.getTime()).toBeGreaterThanOrEqual(startedAt);
    expect(delivered.deliveredAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(await deliverLocalPatchNotifications(ready, item.gameId)).toEqual({ sent: 0, failed: 0 });
    expect((await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).deliveredAt).toEqual(delivered.deliveredAt);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends independent ready/report messages once and keeps the raw visual failures", async () => {
    const item = await seed("mail-success"), sent: EmailMessage[] = [];
    const send = vi.fn(async (message: EmailMessage) => { sent.push(message); return { id: `mail-${sent.length}` }; });
    const fresh = { ...c, email: { id: "resend" as const, send } };
    const before = await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId: item.gameId } } }, select: { id: true, judgeJson: true } });
    expect(await deliverLocalPatchNotifications(fresh, item.gameId)).toEqual({ sent: 2, failed: 0 });
    expect(sent.map(message => message.tag).sort()).toEqual(["admin-alert", "game-ready"]);
    expect(sent.find(message => message.tag === "admin-alert")?.subject).toContain("2 מחבואים");
    expect(sent.find(message => message.tag === "admin-alert")?.html).toContain("&lt;not HTML&gt;");
    expect(sent.find(message => message.tag === "admin-alert")?.html).toContain("#hide-");
    await db.$transaction(tx => enqueueLocalPatchNotifications(c, tx, item.gameId, item.config));
    await deliverLocalPatchNotifications({ ...fresh }, item.gameId);
    expect(send).toHaveBeenCalledTimes(2);
    expect((await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).status).toBe("DELIVERED");
    expect(await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId: item.gameId } } }, select: { id: true, judgeJson: true } })).toEqual(before);
  });

  it("reuses the exact body/key after lost acknowledgement, while the other mail succeeds", async () => {
    const item = await seed("mail-lost-ack"), requests: EmailMessage[] = [], delivered = new Map<string, string>();
    let now = Date.now(), lose = true;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const provider = { id: "resend" as const, send: async (message: EmailMessage) => {
      requests.push(message); const key = message.idempotencyKey!;
      if (!delivered.has(key)) delivered.set(key, `mail-${delivered.size}`);
      if (message.tag === "game-ready" && lose) { lose = false; throw new Error("provider accepted, acknowledgement lost"); }
      return { id: delivered.get(key)! };
    } };
    try {
      expect(await deliverLocalPatchNotifications({ ...c, email: provider }, item.gameId)).toEqual({ sent: 1, failed: 1 });
      expect((await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).status).toBe("READY");
      now += 120_000;
      expect(await deliverLocalPatchNotifications({ ...c, email: provider }, item.gameId)).toEqual({ sent: 1, failed: 0 });
      expect(delivered.size).toBe(2);
      const ready = requests.filter(message => message.tag === "game-ready");
      expect(ready).toHaveLength(2); expect(ready[1]).toEqual(ready[0]);
    } finally { clock.mockRestore(); }
  });

  it("does not retry an uncertain delivery beyond the provider deduplication window", async () => {
    const item = await seed("mail-expired"), send = vi.fn(async (_message: EmailMessage) => { throw new Error("No acknowledgement"); });
    let now = Date.now(); const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId);
      now += 24 * 60 * 60 * 1000;
      await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId);
      // Two notification sends only; the give-up alert to a person is a separate admin message (review P1-7).
      expect(send.mock.calls.filter(([m]) => !m.subject.includes("📭"))).toHaveLength(2);
      expect(await db.auditLog.count({ where: { entityId: item.gameId, action: "local-patch:notification-unknown" } })).toBe(2);
      expect((await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).status).toBe("READY");
    } finally { clock.mockRestore(); }
  });

  it("tells a person once when the ready mail is finally given up; the game stays READY and playable", async () => {
    const item = await seed("mail-given-up"), sent: EmailMessage[] = [];
    const send = vi.fn(async (message: EmailMessage) => { if (message.tag === "game-ready") throw new Error("No acknowledgement"); sent.push(message); return { id: "admin-" + sent.length }; });
    let now = Date.now(); const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      for (let round = 0; round < 4; round++, now += 61_000) await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId);
      expect(send.mock.calls.filter(([m]) => m.tag === "game-ready")).toHaveLength(3);
      const alerts = sent.filter(m => m.tag === "admin-alert" && m.subject.includes("📭"));
      expect(alerts).toHaveLength(1); expect(alerts[0]!.to).toBe("admin@example.invalid");
      await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId);
      expect(sent.filter(m => m.tag === "admin-alert" && m.subject.includes("📭"))).toHaveLength(1);
      expect((await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).status).toBe("READY");
    } finally { clock.mockRestore(); }
  });

  it("review P1-7: the owner's resend supersedes a waiting ready notice, so the parent never gets a second copy later", async () => {
    const item = await seed("mail-resent-by-owner"), sent: EmailMessage[] = [];
    const send = vi.fn(async (message: EmailMessage) => { if (message.tag === "game-ready") throw new Error("No acknowledgement"); sent.push(message); return { id: "report-" + sent.length }; });
    let now = Date.now(); const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      // The outbox tried once and is waiting for its retry; the report went out.
      await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId);
      expect(send.mock.calls.filter(([m]) => m.tag === "game-ready")).toHaveLength(1);
      // The owner pressed "email me the link" and it was sent: the waiting notice is superseded, the report untouched.
      expect(await supersedePendingReadyNotices(c, item.gameId)).toBe(1);
      now += 61_000;
      const later = vi.fn(async () => ({ id: "must-not-send-twice" }));
      await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send: later } }, item.gameId);
      expect(later).not.toHaveBeenCalled();
      expect(await db.auditLog.count({ where: { entityId: item.gameId, action: "local-patch:notification-cancelled" } })).toBe(1);
      expect(await supersedePendingReadyNotices(c, item.gameId)).toBe(0);
    } finally { clock.mockRestore(); }
  });

  it("deletion purges pending private email payloads and cancels delivery", async () => {
    const item = await seed("mail-deleted"), send = vi.fn(async () => ({ id: "must-not-send" }));
    expect(await db.fileBlob.count({ where: { key: { startsWith: localPatchNotificationPrefix(item.gameId) } } })).toBe(2);
    await deleteLocalPatchGame(c, item.gameId, { type: "USER", id: item.userId }, item.userId);
    expect(await db.fileBlob.count({ where: { key: { startsWith: localPatchNotificationPrefix(item.gameId) } } })).toBe(0);
    await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not mail an administrator whose access was removed", async () => {
    const item = await seed("mail-admin-removed"), send = vi.fn(async (_message: EmailMessage) => ({ id: "ready-only" }));
    await deliverLocalPatchNotifications({ ...c, adminEmails: [], email: { id: "resend", send } }, item.gameId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ tag: "game-ready" });
  });

  it("never sends a revoked ready link or calls it delivered; the independent report still sends", async () => {
    const item = await seed("mail-link-rotated"), send = vi.fn(async (_message: EmailMessage) => ({ id: "report-only" }));
    await rotatePlayerLink(c, item.gameId, { type: "USER", id: item.userId });
    await deliverLocalPatchNotifications({ ...c, email: { id: "resend", send } }, item.gameId);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({ tag: "admin-alert" });
    expect((await db.game.findUniqueOrThrow({ where: { id: item.gameId } })).status).toBe("READY");
    expect(await db.auditLog.count({ where: { entityId: item.gameId, action: "local-patch:notification-cancelled" } })).toBe(1);
  });

  it("binds system publication to current pixels, geometry, identity and raw findings without human approval", async () => {
    const binding: LocalPatchPublicationBinding = { gameId: "binding", sceneVersion: 7, hideId: "paris-1", variantId: "variant", attempts: 1,
      identityAssetId: "identity", identitySha256: "a".repeat(64), assetId: "asset", imageSha256: "b".repeat(64), geometrySha256: "c".repeat(64), judgeJson: '{"verdict":"fail"}' };
    await db.$transaction(tx => recordLocalPatchPublicationPolicy(tx, binding));
    expect(await hasLocalPatchPublicationPolicy(c, binding)).toBe(true);
    for (const changed of [{ imageSha256: "changed" }, { geometrySha256: "changed" }, { identitySha256: "changed" }, { judgeJson: '{"verdict":"pass"}' }, { sceneVersion: 6 }]) {
      expect(await hasLocalPatchPublicationPolicy(c, { ...binding, ...changed })).toBe(false);
    }
    await expect(db.$transaction(tx => recordLocalPatchPublicationPolicy(tx, { ...binding, judgeJson: "changed" }))).rejects.toThrow("binding changed");
    expect(await db.auditLog.count({ where: { entityId: "binding", actorType: "ADMIN" } })).toBe(0);
  });

  it("sends the stable delivery key to Resend, without including it in the body", async () => {
    const wire = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ id: "wire-id" }), { status: 200 }));
    vi.stubGlobal("fetch", wire);
    try {
      await new ResendEmailProvider("synthetic-never-real", "test@example.invalid").send({ to: "parent@example.invalid", subject: "ready", text: "ready", html: "ready", tag: "game-ready", idempotencyKey: "logical-delivery" });
      const init = wire.mock.calls[0]?.[1] as RequestInit;
      expect(init.headers).toMatchObject({ "Idempotency-Key": "logical-delivery" });
      expect(init.body).not.toContain("logical-delivery");
    } finally { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("No network"); })); }
  });

  it("sends a reader's reply to the support inbox, and adds nothing when there is none", async () => {
    const wire = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ id: "wire-id" }), { status: 200 }));
    vi.stubGlobal("fetch", wire);
    try {
      const mail = { to: "parent@example.invalid", subject: "ready", text: "ready", html: "ready", tag: "game-ready" as const };
      await new ResendEmailProvider("synthetic-never-real", "hello@example.invalid", "support@example.invalid").send(mail);
      await new ResendEmailProvider("synthetic-never-real", "hello@example.invalid").send(mail);
      const [withSupport, without] = wire.mock.calls.map(call => JSON.parse(String((call[1] as RequestInit).body)));
      expect(withSupport).toMatchObject({ from: "hello@example.invalid", reply_to: ["support@example.invalid"] });
      expect(without).not.toHaveProperty("reply_to");
    } finally { vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("No network"); })); }
  });
});
