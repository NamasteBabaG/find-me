import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { IMAGE_CAPACITY_PROBE_MS, imageCapacityRetryAt } from "../../domain/generation/image-capacity";
import type { WorldBudgetRequest } from "../../domain/generation/world-budget";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { retainedPurchaseKey } from "../../infra/db/prisma-retained-purchase-store";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import type { Container } from "../container";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import type { ImageCapacityBinding, ImageCapacityPermit } from "./paid-operation";
import { qaSandboxTrafficOpen } from "./qa-sandbox-traffic";
import { recordQaProviderWait } from "./qa-progress-waits";

export const IMAGE_CAPACITY_WAIT_ACTION = "generation:image-capacity-wait/v1";
const notice = z.object({
  worldId: z.string().min(1),
  requestKey: z.string().min(1),
  operationFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  reserveMicroUsd: z.number().int().positive(),
  refusedAt: z.number().int().positive(),
  firstRefusedAt: z.number().int().positive().optional(),
  retryAt: z.number().int().positive(),
  refusals: z.number().int().positive(),
  state: z.enum(["waiting", "claimed"]),
  retryProhibited: z.literal(true).optional(),
}).strict();
type Notice = z.infer<typeof notice>;
type Row = { id: string; actorId: string | null; actorType: string; action: string; entityType: string; entityId: string; metaJson: string | null };

const idOf = (worldId: string, requestKey: string) => "aud_image_capacity_" +
  createHash("sha256").update(JSON.stringify([worldId, requestKey])).digest("hex");

function read(row: Row, gameId: string): Notice {
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== IMAGE_CAPACITY_WAIT_ACTION ||
      row.entityType !== "Game" || row.entityId !== gameId) throw Error("IMAGE_CAPACITY: wrong audit scope");
  const value = notice.parse(JSON.parse(row.metaJson ?? "null"));
  if (value.worldId !== gameId + ":board-wizard" || idOf(value.worldId, value.requestKey) !== row.id ||
      value.retryAt <= value.refusedAt || (value.firstRefusedAt ?? value.refusedAt) > value.refusedAt)
    throw Error("IMAGE_CAPACITY: wrong audit binding");
  return value;
}

function matches(wait: Notice, binding: ImageCapacityBinding) {
  return wait.worldId === binding.worldId && wait.requestKey === binding.requestKey &&
    wait.operationFingerprint === binding.operationFingerprint && wait.reserveMicroUsd === binding.reserveMicroUsd;
}

// A provider veto leaves a diagnosable queued game and the original reserve.
// Recheck state on a later turn without claiming or submitting this request.
function capacityWakeTime(wait: Notice, now: number) {
  return wait.retryProhibited ? Math.max(wait.retryAt, now + IMAGE_CAPACITY_PROBE_MS) : wait.retryAt;
}

async function waitingImages(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  const rows = await db.auditLog.findMany({
    where: { action: IMAGE_CAPACITY_WAIT_ACTION, entityType: "Game", entityId: gameId },
  });
  return rows.flatMap(row => {
    try {
      const wait = read(row, gameId);
      return wait.state === "waiting" ? [wait] : [];
    } catch {
      // One damaged scheduling hint cannot stop unrelated appearances. The
      // dispatch permit still refuses to claim a malformed row.
      return [];
    }
  });
}

/** Read scheduling hints only. Recheck the image and paid reservation before a send. */
export async function pendingImageCapacity(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  const now = Date.now();
  return new Map((await waitingImages(db, gameId)).map(wait => [wait.requestKey, capacityWakeTime(wait, now)]));
}

function pendingImageMatches(line: WorldBudgetRequest | undefined, binding: ImageCapacityBinding) {
  return line?.state === "pending" && line.origin === "reserved" && line.scope === "image" &&
    line.operationFingerprint === binding.operationFingerprint && line.reserveMicroUsd === binding.reserveMicroUsd &&
    !line.conflicts.length && !line.unknownReasons.length;
}

/** A world checkpoint may wait on a proved refusal only while the matching
 * reservation is still funded. An overdue, unclaimed wait is still owed work. */
export async function nextFundedImageCapacity(db: Prisma.TransactionClient, gameId: string, now: number) {
  const waits = await waitingImages(db, gameId);
  if (!waits.length) return null;
  const worldId = gameId + ":board-wizard";
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (ledger?.snapshot.worldId !== worldId) return null;
  const requests = new Map(ledger.snapshot.requests.map(request => [request.requestKey, request]));
  const active = waits.filter(wait => pendingImageMatches(requests.get(wait.requestKey), wait));
  return active.length ? Math.min(...active.map(wait => capacityWakeTime(wait, now))) : null;
}

/** Alert only on current, proved waits for unclaimed reservations. */
export async function providerImageCapacitySince(db: Prisma.TransactionClient, gameId: string) {
  const rows = await db.auditLog.findMany({ where: { action: IMAGE_CAPACITY_WAIT_ACTION, entityType: "Game", entityId: gameId } });
  if (!rows.length) return null;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(gameId + ":board-wizard");
  const pending = new Map(ledger?.snapshot.requests.filter(request => request.state === "pending" && request.scope === "image"
    && request.origin === "reserved" && !request.unknownReasons.length && !request.conflicts.length).map(request => [request.requestKey, request]));
  let oldest = Infinity;
  for (const row of rows) {
    let wait: Notice;
    try { wait = read(row, gameId); } catch { continue; }
    const request = pending.get(wait.requestKey);
    if (wait.state === "waiting" && request && wait.operationFingerprint === request.operationFingerprint &&
        wait.reserveMicroUsd === request.reserveMicroUsd) oldest = Math.min(oldest, wait.firstRefusedAt ?? wait.refusedAt);
  }
  return Number.isFinite(oldest) ? oldest : null;
}

/** A refused physical call leaves the original reservation pending. This proof
 * can be claimed once after the wait, under the current game lease. A crash
 * after claiming, before a new refusal or retained result, leaves no retry grant. */
export function localPatchImageCapacity(c: Container, gameId: string,
  fence?: (tx: Prisma.TransactionClient) => Promise<void>): ImageCapacityPermit {
  const lock = async (tx: Prisma.TransactionClient, binding: ImageCapacityBinding) => {
    if (binding.worldId !== gameId + ":board-wizard") throw Error("IMAGE_CAPACITY: wrong game");
    await fenceLocalPatchImages(tx, gameId);
    await fence?.(tx);
    const budget = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(binding.worldId);
    const line = budget?.snapshot.requests.find(row => row.requestKey === binding.requestKey);
    if (!pendingImageMatches(line, binding) ||
        await tx.fileBlob.findUnique({ where: { key: retainedPurchaseKey(binding.worldId, binding.requestKey) }, select: { key: true } }))
      throw Error("IMAGE_CAPACITY: expected a pending image and no retained outcome");
  };

  return {
    async claim(binding) {
      const id = idOf(binding.worldId, binding.requestKey);
      const observed = await c.db.auditLog.findUnique({ where: { id } });
      if (!observed) return null;
      const wait = read(observed, gameId);
      if (!matches(wait, binding) || wait.state !== "waiting") return null;
      const now = Date.now(), retryAt = capacityWakeTime(wait, now);
      if (retryAt > now) return { retryAt };
      // A resumed call is a new send even though its financial reservation
      // already exists. Use the same sandbox fence as a new reservation.
      const { env } = await import("../../lib/env");
      if (env().QA_IMAGE26_TRIAL && !await qaSandboxTrafficOpen())
        return { retryAt: Date.now() + 60_000 };
      return withTransactionRetry(c.db, async tx => {
        await lock(tx, binding);
        const consumed = await tx.auditLog.updateMany({
          where: { id, metaJson: observed.metaJson },
          data: { metaJson: JSON.stringify({ ...wait, state: "claimed" }) },
        });
        return consumed.count === 1 ? "claimed" : null;
      });
    },
    async defer(binding, retryAfterMs, retryProhibited) {
      const refusedAt = Date.now();
      const id = idOf(binding.worldId, binding.requestKey);
      return withTransactionRetry(c.db, async tx => {
        await lock(tx, binding);
        const existing = await tx.auditLog.findUnique({ where: { id } });
        const old = existing ? read(existing, gameId) : null;
        if (old && (!matches(old, binding) || old.state !== "claimed"))
          throw Error("IMAGE_CAPACITY: refusal does not follow the claimed operation");
        const retryAt = imageCapacityRetryAt(refusedAt, old?.refusals ?? 0,
          retryProhibited ? Math.max(IMAGE_CAPACITY_PROBE_MS, retryAfterMs) : retryAfterMs);
        const metaJson = JSON.stringify({ ...binding, refusedAt, firstRefusedAt: old?.firstRefusedAt ?? old?.refusedAt ?? refusedAt,
          retryAt, refusals: (old?.refusals ?? 0) + 1, state: "waiting",
          ...(retryProhibited ? { retryProhibited: true } : {}) });
        if (existing) await tx.auditLog.update({ where: { id }, data: { metaJson } });
        else await tx.auditLog.create({ data: { id, action: IMAGE_CAPACITY_WAIT_ACTION, actorType: "SYSTEM",
          entityType: "Game", entityId: gameId, metaJson } });
        await recordQaProviderWait(tx, { gameId, reason: "image-capacity", from: refusedAt,
          until: Math.min(retryAt, refusedAt + 6 * 60 * 60_000) });
        return retryAt;
      });
    },
  };
}
