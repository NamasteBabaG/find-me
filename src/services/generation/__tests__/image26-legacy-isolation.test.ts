import { c, db, draft, state } from "./image26-fixture";
import { expect, it, vi } from "vitest";
import { markTargetForRegeneration, retryGeneration } from "../../admin.service";
import { BOARD_WIZARD_STYLE } from "../board-conditioned-wizard";
import { LOCAL_PATCH_STYLE } from "../local-patch-world";
import { runGenerationPipeline } from "../pipeline";
import { seedApprovedGame } from "./local-patch-fixtures";

const actor = { type: "ADMIN", id: "synthetic-admin" } as const;
const enqueue = vi.fn(async () => {});
const admin = { ...c, jobs: { ...c.jobs, enqueue } };

it.each([
  ["legacy-sprite", "NEEDS_REGENERATION"],
  [BOARD_WIZARD_STYLE, "TARGETS_GENERATING"],
  [LOCAL_PATCH_STYLE, "PAID"],
])("declines direct jobs for %s without a trial seal before lease or purchase", async (styleVersion, status) => {
  const gameId = "old-" + state.trial;
  const { email, userId } = await seedApprovedGame(c, db, { gameId, approved: false, styleVersion, status });
  state.testers.push(email);
  // A prior avatar can skip createCharacter and reach the historical slot editor directly.
  await db.asset.create({ data: { id: "avatar-" + gameId, ownerId: userId, type: "AVATAR", status: "READY",
    visibility: "PRIVATE", storagePath: "private/avatar-" + gameId, mimeType: "image/png", bytes: 1 } });
  await db.childProfile.update({ where: { id: "chl-" + gameId }, data: { avatarAssetId: "avatar-" + gameId } });
  const game = await db.game.findUniqueOrThrow({ where: { id: gameId } });
  await runGenerationPipeline(c, gameId);
  expect(await db.game.findUniqueOrThrow({ where: { id: gameId } })).toEqual(game);
  expect(await db.generationJob.count({ where: { gameId } })).toBe(0);
  expect(await db.auditLog.count({ where: { entityId: gameId } })).toBe(0);
});

it("does not reset historical attempts or enqueue inline work from either admin control", async () => {
  const gameId = "old-admin", target = "synthetic-target";
  await seedApprovedGame(c, db, { gameId, approved: false, styleVersion: "legacy-sprite", status: "NEEDS_REGENERATION" });
  const before = await db.targetInstance.create({ data: { id: target, gameSceneId: "gsc-" + gameId + "-sydney",
    targetId: "hide-1", targetType: "child", slotAId: "A", slotBId: "B", status: "FAILED", attempts: 3,
    variants: { create: { id: "old-variant", variant: "A", slotId: "A", status: "FAILED", attempts: 3, costCents: 13 } },
  }, include: { variants: true } });
  await expect(markTargetForRegeneration(admin, target, actor)).rejects.toMatchObject({ code: "unsupported" });
  await expect(retryGeneration(admin, gameId, actor)).rejects.toMatchObject({ code: "unsupported" });
  expect(await db.targetInstance.findUniqueOrThrow({ where: { id: target }, include: { variants: true } })).toEqual(before);
  expect(await db.auditLog.count({ where: { entityId: gameId } })).toBe(0);
  expect(enqueue).not.toHaveBeenCalled();
});

it("keeps the independent worker as the sole dispatcher even for an enrolled game", async () => {
  const f = await draft("sealed-admin", "kingdom", false);
  await f.checkout();
  const before = await db.auditLog.count({ where: { entityId: f.gameId } });
  await expect(retryGeneration(admin, f.gameId, actor)).rejects.toMatchObject({ code: "unsupported" });
  expect(await db.auditLog.count({ where: { entityId: f.gameId } })).toBe(before);
  expect(enqueue).not.toHaveBeenCalled();
});
