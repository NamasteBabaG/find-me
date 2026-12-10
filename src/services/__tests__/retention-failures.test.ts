import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema } from "../../lib/test-schema";
import { DbStorage } from "../../infra/storage/db";
import type { Container } from "../container";
import { RETENTION_ALERT_ACTION, RETENTION_DAYS, runRetention } from "../retention.service";

/**
 * FM-PM-13 P1. A draft left in PHOTO_VALIDATING cannot move straight to CANCELLED, so the abandoned-draft step threw,
 * the run ended before its record, and the cron retried the same failure every five minutes: nothing after it was
 * ever purged again, and nobody was told.
 */
let db: PrismaClient, scratch: string, counter = 0;
beforeAll(async () => {
  scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "findme-retention-failures-"));
  db = new PrismaClient({ datasources: { db: { url: `file:${path.join(scratch, "test.db").replace(/\\/g, "/")}` } } });
  await applyTestSchema(db);
});
beforeEach(async () => {
  await db.auditLog.deleteMany();
  await db.game.updateMany({ data: { deletedAt: new Date() } });
});
afterAll(async () => {
  await db.$disconnect();
  const resolved = path.resolve(scratch);
  if (path.dirname(resolved) === realpathSync(tmpdir()) && path.basename(resolved).startsWith("findme-retention-failures-")) rmSync(resolved, { recursive: true, force: true });
});

function container() {
  const send = vi.fn(async () => ({ id: "synthetic-mail" }));
  const c = { db, storage: new DbStorage(db), appUrl: "https://example.invalid", email: { id: "console", send },
    alertEmails: ["alerts@example.invalid"], adminEmails: ["admin@example.invalid"] } as unknown as Container;
  return { c, send };
}
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
async function draftWithPhoto(status: string, ageDays: number) {
  const n = ++counter, storagePath = `private/retention-${n}.png`;
  await new DbStorage(db).put(storagePath, Buffer.from(`synthetic-${n}`), "image/png");
  const asset = await db.asset.create({ data: { id: `ret-photo-${n}`, storagePath, type: "ORIGINAL_PHOTO", visibility: "PRIVATE", mimeType: "image/png", status: "READY" } });
  const profile = await db.childProfile.create({ data: { id: `ret-child-${n}`, displayName: "Synthetic", originalPhotoAssetId: asset.id } });
  const game = await db.game.create({ data: { id: `ret-game-${n}`, status, childProfileId: profile.id, draftToken: `ret-token-${n}` } });
  await db.game.update({ where: { id: game.id }, data: { updatedAt: daysAgo(ageDays) } });
  return { gameId: game.id, assetId: asset.id, storagePath };
}
const runs = () => db.auditLog.findMany({ where: { action: "retention:run" }, orderBy: { createdAt: "asc" } });

describe("retention survives the items it cannot handle", () => {
  it("purges a draft abandoned in the middle of its photo check", async () => {
    const { c, send } = container();
    const stuck = await draftWithPhoto("PHOTO_VALIDATING", RETENTION_DAYS.abandonedDraft + 1);
    const report = await runRetention(c);
    expect(report).toMatchObject({ draftsPurged: 1, failures: 0 });
    expect((await db.game.findUniqueOrThrow({ where: { id: stuck.gameId } })).status).toBe("CANCELLED");
    expect((await db.asset.findUniqueOrThrow({ where: { id: stuck.assetId } })).status).toBe("DELETED");
    expect(await db.fileBlob.count({ where: { key: stuck.storagePath } })).toBe(0);
    expect(await runs()).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("skips one broken item, finishes the rest, records the run and tells the alerts inbox once a day", async () => {
    const { c, send } = container();
    const broken = await draftWithPhoto("NOT_A_STATUS", RETENTION_DAYS.abandonedDraft + 1);
    const abandoned = await draftWithPhoto("PACKAGE_SELECTED", RETENTION_DAYS.abandonedDraft + 1);
    const failing = await db.game.create({ data: { id: `ret-failed-${++counter}`, status: "GENERATION_FAILED" } });
    await db.game.update({ where: { id: failing.id }, data: { updatedAt: daysAgo(RETENTION_DAYS.stuckFailure + 1) } });

    const report = await runRetention(c);
    expect(report).toMatchObject({ draftsPurged: 1, stuckToReview: 1, failures: 1 });
    expect((await db.game.findUniqueOrThrow({ where: { id: abandoned.gameId } })).status).toBe("CANCELLED");
    expect((await db.asset.findUniqueOrThrow({ where: { id: abandoned.assetId } })).status).toBe("DELETED");
    expect((await db.game.findUniqueOrThrow({ where: { id: failing.id } })).status).toBe("MANUAL_REVIEW");

    const [run] = await runs();
    expect(JSON.parse(run!.metaJson!)).toMatchObject({ failures: 1, failed: [{ step: "abandoned-draft", id: broken.gameId, error: "Error" }] });

    expect(send).toHaveBeenCalledOnce();
    const [mail] = send.mock.calls[0]! as unknown as [{ to: string; tag: string; subject: string; text: string; idempotencyKey: string }];
    expect(mail).toMatchObject({ to: "alerts@example.invalid", tag: "admin-alert" });
    expect(mail.subject).toContain("1");
    expect(mail.text).toContain(broken.gameId);
    expect(mail.text).not.toContain("Synthetic");
    expect(mail.idempotencyKey).toMatch(/^retention-failed:/);
    expect(await db.auditLog.count({ where: { action: RETENTION_ALERT_ACTION } })).toBe(1);

    // The same broken item an hour later: recorded again, but the inbox is not mailed again the same day.
    await runRetention(c, new Date(Date.now() + 61 * 60_000));
    expect(await runs()).toHaveLength(2);
    expect(send).toHaveBeenCalledOnce();
  });

  it("a mail that cannot be sent never undoes the run", async () => {
    const { c, send } = container();
    send.mockRejectedValueOnce(new Error("provider down"));
    await draftWithPhoto("NOT_A_STATUS", RETENTION_DAYS.abandonedDraft + 1);
    await expect(runRetention(c)).resolves.toMatchObject({ failures: 1 });
    expect(await runs()).toHaveLength(1);
  });
});
