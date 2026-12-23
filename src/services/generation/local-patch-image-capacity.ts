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
  scope: z.enum(["identity", "judge"]).optional(),
  refusedAt: z.number().int().positive(),
  retryAt: z.number().int().positive(),
  refusals: z.number().int().positive(),
  state: z.enum(["waiting", "claimed"]),
  retryProhibited: z.literal(true).optional(),
}).strict();
type Notice = z.infer<typeof notice>;
type Row = { id: string; actorId: string | null; actorType: string; action: string; entityType: string; entityId: string; metaJson: string | null };
export type IdentityCapacityBinding = ImageCapacityBinding & { readonly scope: "identity" | "judge" };

const idOf = (worldId: string, requestKey: string) => "aud_image_capacity_" +
  createHash("sha256").update(JSON.stringify([worldId, requestKey])).digest("hex");

function read(row: Row, gameId: string): Notice {
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== IMAGE_CAPACITY_WAIT_ACTION ||
      row.entityType !== "Game" || row.entityId !== gameId) throw Error("IMAGE_CAPACITY: wrong audit scope");
  const value = notice.parse(JSON.parse(row.metaJson ?? "null"));
  if (value.worldId !== gameId + ":board-wizard" || idOf(value.worldId, value.requestKey) !== row.id ||
      value.retryAt <= value.refusedAt) throw Error("IMAGE_CAPACITY: wrong audit binding");
  return value;
}

function matches(wait: ImageCapacityBinding, binding: ImageCapacityBinding) {
  return wait.worldId === binding.worldId && wait.requestKey === binding.requestKey &&
    wait.operationFingerprint === binding.operationFingerprint && wait.reserveMicroUsd === binding.reserveMicroUsd &&
    wait.scope === binding.scope;
}

function isIdentityCapacity(binding: ImageCapacityBinding): binding is IdentityCapacityBinding {
  return binding.scope === "identity" && /^wizard:identity:[1-9]\d*$/.test(binding.requestKey) ||
    binding.scope === "judge" && /^wizard:identity-style:[12]:[A-Za-z0-9_-]+$/.test(binding.requestKey);
}

function readIdentityWait(row: Row | null, gameId: string) {
  if (!row) return null;
  try {
    const wait = read(row, gameId);
    return wait.state === "waiting" && isIdentityCapacity(wait) ? wait : null;
  } catch { return null; }
}

/** Used only to account for the extra pending sheet in a retained identity
 * checkpoint. A fresh dispatch must still claim and authorize the exact key. */
export async function waitingIdentityCapacity(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string,
  binding: ImageCapacityBinding) {
  if (binding.scope !== "identity") return false;
  const wait = readIdentityWait(await db.auditLog.findUnique({ where: { id: idOf(binding.worldId, binding.requestKey) } }), gameId);
  return !!wait && matches(wait, binding);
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
      return wait.state === "waiting" && wait.scope === undefined ? [wait] : [];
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
  return line?.state === "pending" && line.origin === "reserved" && line.scope === (binding.scope ?? "image") &&
    line.operationFingerprint === binding.operationFingerprint && line.reserveMicroUsd === binding.reserveMicroUsd &&
    !line.conflicts.length && !line.unknownReasons.length;
}

/** A budget preflight may admit an already counted request at the exact daily
 * ceiling. This read is not a dispatch grant. The permit and final spend fence
 * claim and recheck the exact operation after the current avatar lease. */
export async function identityCapacityStillFunded(db: Prisma.TransactionClient, gameId: string, binding: IdentityCapacityBinding) {
  const wait = readIdentityWait(await db.auditLog.findUnique({ where: { id: idOf(binding.worldId, binding.requestKey) } }), gameId);
  if (!wait || wait.retryAt > Date.now() || !matches(wait, binding)) return false;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(binding.worldId);
  return pendingImageMatches(ledger?.snapshot.requests.find(row => row.requestKey === binding.requestKey), binding) &&
    !await db.fileBlob.findUnique({ where: { key: retainedPurchaseKey(binding.worldId, binding.requestKey) }, select: { key: true } });
}

export async function fundedIdentityCapacityAtWake(db: Prisma.TransactionClient, gameId: string,
  identityAssetId: string | null, nextEligibleAt: Date): Promise<IdentityCapacityBinding | undefined> {
  if (nextEligibleAt.getTime() > Date.now()) return;
  const rows = await db.auditLog.findMany({ where: { action: IMAGE_CAPACITY_WAIT_ACTION, entityType: "Game", entityId: gameId } });
  const waiting = rows.flatMap(row => {
    const wait = readIdentityWait(row, gameId);
    if (!wait || wait.retryAt > nextEligibleAt.getTime() || wait.scope === "judge" &&
        (!identityAssetId || wait.requestKey.split(":").at(-1) !== identityAssetId)) return [];
    return [wait];
  });
  const wait = waiting.length === 1 ? waiting[0] : undefined;
  if (!wait) return;
  const { worldId, requestKey, operationFingerprint, reserveMicroUsd, scope } = wait;
  const binding = { worldId, requestKey, operationFingerprint, reserveMicroUsd, scope };
  if (await identityCapacityStillFunded(db, gameId, binding)) return binding;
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

/** A refused physical call leaves the original reservation pending. This proof
 * can be claimed once after the wait, under the current game lease. A crash
 * after claiming, before a new refusal or retained result, leaves no retry grant. */
export function localPatchImageCapacity(c: Container, gameId: string,
  fence?: (tx: Prisma.TransactionClient) => Promise<void>,
  onWait?: (tx: Prisma.TransactionClient, retryAt: number) => Promise<void>): ImageCapacityPermit {
  const lock = async (tx: Prisma.TransactionClient, binding: ImageCapacityBinding) => {
    if (binding.worldId !== gameId + ":board-wizard" || binding.scope !== undefined && (!fence || !isIdentityCapacity(binding)))
      throw Error("IMAGE_CAPACITY: wrong request scope");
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
      if (retryAt > now) {
        // Recheck a veto on its scheduled wake, keeping the obligation visible
        // to the watchdog. A veto never grants another physical POST.
        if (wait.scope && wait.retryProhibited && wait.retryAt <= now) await withTransactionRetry(c.db, async tx => {
          await lock(tx, binding);
          const saved = await tx.auditLog.updateMany({ where: { id, metaJson: observed.metaJson },
            data: { metaJson: JSON.stringify({ ...wait, retryAt }) } });
          if (saved.count !== 1) throw Error("IMAGE_CAPACITY: veto changed before its wake");
          await recordQaProviderWait(tx, { gameId, reason: wait.scope === "judge" ? "judge-capacity" : "image-capacity",
            from: now, until: retryAt });
        });
        return { retryAt };
      }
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
        const metaJson = JSON.stringify({ ...binding, refusedAt, retryAt, refusals: (old?.refusals ?? 0) + 1, state: "waiting",
          ...(retryProhibited ? { retryProhibited: true } : {}) });
        if (existing) await tx.auditLog.update({ where: { id }, data: { metaJson } });
        else await tx.auditLog.create({ data: { id, action: IMAGE_CAPACITY_WAIT_ACTION, actorType: "SYSTEM",
          entityType: "Game", entityId: gameId, metaJson } });
        await recordQaProviderWait(tx, { gameId, reason: binding.scope === "judge" ? "judge-capacity" : "image-capacity", from: refusedAt,
          until: Math.min(retryAt, refusedAt + 6 * 60 * 60_000) });
        await onWait?.(tx, retryAt);
        return retryAt;
      });
    },
  };
}
