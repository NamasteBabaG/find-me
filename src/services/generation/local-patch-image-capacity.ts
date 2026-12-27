import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { IMAGE_CAPACITY_PROBE_MS, imageCapacityRetryAt, UNSENT_PAINT_FAILURE_MIN_COUNT, UNSENT_PAINT_FAILURE_MIN_MS, UNSENT_PAINT_REASONS } from "../../domain/generation/image-capacity";
import { QA_PROVIDER_WAIT_DISCOUNT_MS, QA_STALL_AFTER_MS } from "../../domain/generation/qa-generation-watch";
import type { WorldBudgetRequest } from "../../domain/generation/world-budget";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";
import { retainedPurchaseKey } from "../../infra/db/prisma-retained-purchase-store";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import type { Container } from "../container";
import type { Actor } from "../audit.service";
import { QA_PLANNER_FAULT } from "../../domain/generation/qa-generation-watch";
import { productionPaidOrder, verifiedRetryOrder } from "../../domain/spend-policy";
import { UNSENT_PAINT_STOP } from "./structured-server-marker";
import { fenceLocalPatchImages } from "./local-patch-lifecycle";
import type { ImageCapacityBinding, ImageCapacityPermit } from "./paid-operation";
import { qaSandboxTrafficOpen } from "./qa-sandbox-traffic";
import { recordQaProviderWait } from "./qa-progress-waits";
import type { BoardWizardIdentityClaim } from "./board-wizard-identity-lifecycle";

const AVATAR_CLAIM_LIFETIME_MS = 6 * 60_000;

export const IMAGE_CAPACITY_WAIT_ACTION = "generation:image-capacity-wait/v1";
const notice = z.object({
  worldId: z.string().min(1),
  requestKey: z.string().min(1),
  operationFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  reserveMicroUsd: z.number().int().positive(),
  scope: z.enum(["identity", "judge"]).optional(),
  refusedAt: z.number().int().positive(),
  firstRefusedAt: z.number().int().positive().optional(),
  retryAt: z.number().int().positive(),
  refusals: z.number().int().positive(),
  state: z.enum(["waiting", "claimed"]),
  retryProhibited: z.literal(true).optional(),
  unsent: z.object({ reason: z.enum(UNSENT_PAINT_REASONS), count: z.number().int().positive(), since: z.number().int().positive() }).strict().optional(),
  avatar: z.object({ childId: z.string().min(1), photoAssetId: z.string().min(1), identityAssetId: z.string().min(1).nullable(),
    jobAttempt: z.number().int().positive(), claimedAt: z.number().int().positive().optional() }).strict().optional(),
}).strict();
type Notice = z.infer<typeof notice>;
type AvatarSubject = NonNullable<Notice["avatar"]>;
type Row = { id: string; actorId: string | null; actorType: string; action: string; entityType: string; entityId: string; metaJson: string | null };
export type IdentityCapacityBinding = ImageCapacityBinding & { readonly scope: "identity" | "judge" };
export type AvatarCapacityState = Readonly<{
  waiting: { since: number; retryAt: number; code: "identity-image" | "identity-review"; veto: boolean; retrying: boolean } | null;
  resumeUntil: number | null;
}>;
const emptyAvatarCapacity: AvatarCapacityState = { waiting: null, resumeUntil: null };

const idOf = (worldId: string, requestKey: string) => "aud_image_capacity_" +
  createHash("sha256").update(JSON.stringify([worldId, requestKey])).digest("hex");

function read(row: Row, gameId: string): Notice {
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== IMAGE_CAPACITY_WAIT_ACTION ||
      row.entityType !== "Game" || row.entityId !== gameId) throw Error("IMAGE_CAPACITY: wrong audit scope");
  const value = notice.parse(JSON.parse(row.metaJson ?? "null"));
  if (value.worldId !== gameId + ":board-wizard" || idOf(value.worldId, value.requestKey) !== row.id ||
      value.unsent && (value.scope || value.avatar || value.unsent.since > value.refusedAt ||
        value.unsent.count > value.refusals || shouldBlock(value.unsent, value.refusedAt) !== !!value.retryProhibited) ||
      value.retryAt <= value.refusedAt || (value.firstRefusedAt ?? value.refusedAt) > value.refusedAt ||
      value.avatar && (!isIdentityCapacity(value) || (value.state === "claimed") !== (value.avatar.claimedAt !== undefined) ||
        value.avatar.claimedAt !== undefined && value.avatar.claimedAt < value.retryAt))
    throw Error("IMAGE_CAPACITY: wrong audit binding");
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

function sameAvatarSource(a: AvatarSubject, b: AvatarSubject) {
  return a.childId === b.childId && a.photoAssetId === b.photoAssetId && a.identityAssetId === b.identityAssetId;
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

async function capacityNotices(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  const rows = await db.auditLog.findMany({
    where: { action: IMAGE_CAPACITY_WAIT_ACTION, entityType: "Game", entityId: gameId },
  });
  const waits: Notice[] = [];
  let malformed = 0;
  for (const row of rows) {
    try {
      waits.push(read(row, gameId));
    } catch {
      // The dispatch permit still refuses to claim a malformed row.
      malformed++;
    }
  }
  if (malformed) console.warn("[generation/capacity] ignored malformed wait records", { count: malformed });
  return waits;
}

async function waitingImages(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  return (await capacityNotices(db, gameId)).filter(wait => wait.state === "waiting" && wait.scope === undefined);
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

/** Read scheduling hints only. Recheck the image and paid reservation before a send. */
export async function pendingImageCapacity(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string) {
  const now = Date.now();
  return new Map((await waitingImages(db, gameId)).map(wait => [wait.requestKey, capacityWakeTime(wait, now)]));
}

function matchesReservation(line: WorldBudgetRequest, binding: ImageCapacityBinding) {
  return line.origin === "reserved" && line.scope === (binding.scope ?? "image") &&
    line.operationFingerprint === binding.operationFingerprint && line.reserveMicroUsd === binding.reserveMicroUsd &&
    !line.conflicts.length && !line.unknownReasons.length;
}

function pendingImageMatches(line: WorldBudgetRequest | undefined, binding: ImageCapacityBinding) {
  return line?.state === "pending" && matchesReservation(line, binding);
}

async function fundedWaitingImages(db: Prisma.TransactionClient, gameId: string) {
  const waits = await waitingImages(db, gameId);
  if (!waits.length) return [];
  const worldId = gameId + ":board-wizard";
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(worldId);
  if (ledger?.snapshot.worldId !== worldId) return [];
  const requests = new Map(ledger.snapshot.requests.map(request => [request.requestKey, request]));
  return waits.filter(wait => pendingImageMatches(requests.get(wait.requestKey), wait));
}

/** No reply can still arrive for an unclaimed, funded wait. Never infer
 * this from the key shape alone or ignore another send still in flight. */
export async function onlyDeferredPaints(db: Prisma.TransactionClient, gameId: string, keys: readonly string[]) {
  if (!keys.length) return false;
  const waiting = new Set((await fundedWaitingImages(db, gameId)).map(wait => wait.requestKey));
  return keys.every(key => waiting.has(key));
}

/** A world checkpoint may wait on a proved refusal only while the matching
 * reservation is still funded. An overdue, unclaimed wait is still owed work. */
export async function nextFundedImageCapacity(db: Prisma.TransactionClient, gameId: string, now: number) {
  const active = (await fundedWaitingImages(db, gameId)).filter(wait =>
    now < (wait.firstRefusedAt ?? wait.refusedAt) + QA_PROVIDER_WAIT_DISCOUNT_MS || !wait.retryProhibited && now < wait.retryAt);
  return active.length ? Math.min(...active.map(wait => capacityWakeTime(wait, now))) : null;
}

function shouldBlock(failure: NonNullable<Notice["unsent"]>, now: number) {
  return failure.reason === "subject" || failure.reason === "authority" ||
    failure.count >= UNSENT_PAINT_FAILURE_MIN_COUNT && now - failure.since >= UNSENT_PAINT_FAILURE_MIN_MS;
}

/** The dispatch permit also vetoes this key. Only a still-funded, bound
 * paint can park its own enrolled world. Never infer this from an old error. */
export async function stoppedUnsentPaint(db: Prisma.TransactionClient, gameId: string) {
  const stopped = (await fundedWaitingImages(db, gameId)).find(w => w.unsent && w.retryProhibited);
  return stopped?.unsent?.reason;
}

/** Explicit internal operator action. No HTTP route, spend, new reservation
 * or automatic legacy release. Only re-enable the normal guard on the exact
 * still-pending claim inspected by the operator. A failed recheck stays
 * blocked. The previous proof is preserved in the audit trail. */
export async function recheckUnsentPaint(c: Container, actor: Actor, gameId: string,
  expected: { binding: ImageCapacityBinding; attempts: number; updatedAt: Date }) {
  if (actor.type !== "ADMIN" || !actor.id || expected.binding.scope) return false;
  const { image26EnrollmentOf } = await import("./image26-enrollment");
  return withTransactionRetry(c.db, async tx => {
    const admin = await tx.user.findUnique({ where: { id: actor.id }, select: { email: true } });
    if (!admin || !c.adminEmails?.some(v => v.trim().toLowerCase() === admin.email.trim().toLowerCase())) return false;
    const game = await tx.game.findUnique({ where: { id: gameId }, select: {
      status: true, paidAt: true, readyAt: true, deliveredAt: true, deletedAt: true, ownerId: true,
      childProfile: { select: { deletedAt: true, ownerId: true } },
      orders: { select: { userId: true, provider: true, providerPaymentId: true, paymentStatus: true,
        paidAt: true, refundedAt: true, events: { select: { kind: true, provider: true, providerEventId: true } } } },
    } });
    if (!game?.paidAt || game.status !== "TARGETS_GENERATING" || game.readyAt || game.deliveredAt || game.deletedAt ||
        !game.ownerId || !game.childProfile || game.childProfile.deletedAt || game.childProfile.ownerId !== game.ownerId) return false;
    const pin = await image26EnrollmentOf(tx, gameId);
    if (!pin || !(pin.authority.kind === "production" ? productionPaidOrder(game.orders, game.ownerId)
        : verifiedRetryOrder(game.orders, game.ownerId, "mock"))) return false;
    const { worldId, requestKey } = expected.binding;
    const id = idOf(worldId, requestKey);
    const row = await tx.auditLog.findUnique({ where: { id } });
    if (!row || row.entityId !== gameId) return false;
    const wait = read(row, gameId);
    if (!wait.unsent || !wait.retryProhibited || wait.state !== "waiting" || !matches(wait, expected.binding) ||
        !(await fundedWaitingImages(tx, gameId)).some(w => matches(w, wait)) ||
        await tx.fileBlob.findUnique({ where: { key: retainedPurchaseKey(worldId, requestKey) }, select: { key: true } })) return false;
    const wake = await tx.generationJob.updateMany({ where: { id: "job_" + gameId, gameId,
      status: "FAILED", currentStep: QA_PLANNER_FAULT, lastError: UNSENT_PAINT_STOP + wait.unsent.reason,
      attempts: expected.attempts, updatedAt: expected.updatedAt },
      data: { status: "QUEUED", currentStep: "local-patch", lastError: null, noProgressClaims: 0,
        noProgressSince: null, nextEligibleAt: null } });
    if (!wake.count) return false;
    await fenceLocalPatchImages(tx, gameId);
    const { unsent, retryProhibited, ...rest } = wait;
    const written = await tx.auditLog.updateMany({ where: { id, metaJson: row.metaJson }, data: {
      metaJson: JSON.stringify({ ...rest, retryAt: wait.refusedAt + 1 }),
    } });
    if (written.count !== 1) throw Error("IMAGE_CAPACITY: blocked paint changed");
    await tx.auditLog.create({ data: {
      id: "aud_unsent_recheck_" + createHash("sha256").update(JSON.stringify([id, expected.attempts, expected.updatedAt])).digest("hex"),
      actorType: "ADMIN", actorId: actor.id, entityType: "Game", entityId: gameId,
      action: "generation:unsent-paint-recheck/v1", metaJson: JSON.stringify({ id, previous: wait, attempts: expected.attempts }) } });
    return true;
  }, { isolationLevel: "Serializable" });
}

/** Alert only on current, proved waits for unclaimed reservations. */
export async function providerImageCapacitySince(db: Prisma.TransactionClient, gameId: string) {
  const active = await fundedWaitingImages(db, gameId);
  return active.length ? Math.min(...active.map(wait => wait.firstRefusedAt ?? wait.refusedAt)) : null;
}

/** An avatar has one active operation. After the ordinary watchdog allowance
 * ends the exact funded wait can remain queued, with an operator alert. A
 * claimed retry gives only that avatar phase a short window to finish. */
export async function observeAvatarCapacity(db: Prisma.TransactionClient, gameId: string, now: number): Promise<AvatarCapacityState> {
  const notices = (await capacityNotices(db, gameId)).filter(wait => isIdentityCapacity(wait) && wait.avatar);
  if (!notices.length) return emptyAvatarCapacity;
  const [game, ledger] = await Promise.all([
    db.game.findUnique({ where: { id: gameId }, select: { status: true, ownerId: true, paidAt: true, deletedAt: true,
      childProfile: { select: { id: true, ownerId: true, originalPhotoAssetId: true, identityAssetId: true, deletedAt: true } },
      jobs: { where: { id: "job_" + gameId }, select: { status: true, currentStep: true, attempts: true,
        nextEligibleAt: true, updatedAt: true } } } }),
    PrismaWorldBudgetStore.forReadOnlyTransaction(db).read(gameId + ":board-wizard"),
  ]);
  const child = game?.childProfile, job = game?.jobs[0];
  if (!game?.ownerId || !game.paidAt || game.deletedAt || !child?.originalPhotoAssetId || child.deletedAt ||
      child.ownerId !== game.ownerId || !job || !ledger) return emptyAvatarCapacity;
  const requests = new Map(ledger.snapshot.requests.map(request => [request.requestKey, request]));
  let waiting: AvatarCapacityState["waiting"] = null, resumeUntil: number | null = null;
  for (const wait of notices) {
    const avatar = wait.avatar!, line = requests.get(wait.requestKey);
    if (avatar.childId !== child.id || avatar.photoAssetId !== child.originalPhotoAssetId ||
        wait.refusedAt < game.paidAt.getTime() || wait.refusedAt > now || !line || !matchesReservation(line, wait)) continue;
    const avatarJob = job.status === "RUNNING" && (job.currentStep === null || job.currentStep === "avatar");
    const activeClaim = avatarJob && now - job.updatedAt.getTime() < AVATAR_CLAIM_LIFETIME_MS;
    const currentSheet = avatar.identityAssetId === child.identityAssetId;
    const claimedAt = wait.state === "claimed" && avatar.claimedAt !== undefined && avatar.claimedAt <= now ? avatar.claimedAt : null;
    const retrying = claimedAt !== null && line.state === "pending" && game.status === "AVATAR_GENERATING" && currentSheet &&
      avatarJob && job.attempts === avatar.jobAttempt && now - claimedAt < AVATAR_CLAIM_LIFETIME_MS;
    if (claimedAt !== null && (line.state === "settled" || retrying))
      resumeUntil = Math.max(resumeUntil ?? 0, claimedAt + QA_STALL_AFTER_MS);
    if (line.state !== "pending" || game.status !== "AVATAR_GENERATING" || !currentSheet) continue;
    const queued = job.status === "QUEUED" && job.attempts === avatar.jobAttempt &&
      (job.nextEligibleAt?.getTime() ?? 0) >= wait.retryAt;
    const claiming = activeClaim && (job.attempts === avatar.jobAttempt || job.attempts === avatar.jobAttempt + 1);
    const stillWaiting = wait.state === "waiting" && (queued || claiming);
    if (!retrying && !stillWaiting) continue;
    const retained = await db.fileBlob.findUnique({ where: {
      key: retainedPurchaseKey(wait.worldId, wait.requestKey),
    }, select: { key: true } });
    if (retained) continue;
    const since = wait.firstRefusedAt ?? wait.refusedAt;
    if (!waiting || since < waiting.since) waiting = { since, retryAt: wait.retryAt, veto: !!wait.retryProhibited, retrying,
      code: wait.scope === "judge" ? "identity-review" : "identity-image" };
  }
  return { waiting, resumeUntil };
}

/** A refused physical call leaves the original reservation pending. This proof
 * can be claimed once after the wait, under the current game lease. A crash
 * after claiming, before a new refusal or retained result, leaves no retry grant. */
export function localPatchImageCapacity(c: Container, gameId: string,
  fence?: (tx: Prisma.TransactionClient) => Promise<void>,
  onWait?: (tx: Prisma.TransactionClient, retryAt: number) => Promise<void>, claim?: BoardWizardIdentityClaim): ImageCapacityPermit {
  const subject = claim && { childId: claim.childId, photoAssetId: claim.photoAssetId,
    identityAssetId: claim.identityAssetId, jobAttempt: claim.jobAttempt };
  const lock = async (tx: Prisma.TransactionClient, binding: ImageCapacityBinding) => {
    if (binding.worldId !== gameId + ":board-wizard" || binding.scope !== undefined &&
        (!fence || !isIdentityCapacity(binding) || claim?.gameId !== gameId))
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
      if (!matches(wait, binding) || wait.state !== "waiting" || wait.avatar && (!subject || !sameAvatarSource(wait.avatar, subject))) return null;
      const now = Date.now(), retryAt = capacityWakeTime(wait, now);
      if (retryAt > now) {
        // Recheck a veto on its scheduled wake, keeping the obligation visible
        // to the watchdog. A veto never grants another physical POST.
        if (wait.scope && wait.retryProhibited && wait.retryAt <= now) await withTransactionRetry(c.db, async tx => {
          await lock(tx, binding);
          const saved = await tx.auditLog.updateMany({ where: { id, metaJson: observed.metaJson }, data: {
            metaJson: JSON.stringify({ ...wait, retryAt, ...(subject ? { avatar: subject } : {}) }),
          } });
          if (saved.count !== 1) throw Error("IMAGE_CAPACITY: veto changed before its wake");
          const until = Math.min(retryAt, (wait.firstRefusedAt ?? wait.refusedAt) + QA_PROVIDER_WAIT_DISCOUNT_MS);
          if (until > now) await recordQaProviderWait(tx, { gameId,
            reason: wait.scope === "judge" ? "judge-capacity" : "image-capacity", from: now, until });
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
          data: { metaJson: JSON.stringify({ ...wait, state: "claimed", ...(subject ? { avatar: { ...subject, claimedAt: now } } : {}) }) },
        });
        return consumed.count === 1 ? "claimed" : null;
      });
    },
    async defer(binding, retryAfterMs, retryProhibited, reason) {
      if (reason && (!fence || binding.scope || subject)) throw Error("IMAGE_CAPACITY: expected a fenced hide");
      const refusedAt = Date.now();
      const id = idOf(binding.worldId, binding.requestKey);
      return withTransactionRetry(c.db, async tx => {
        await lock(tx, binding);
        const existing = await tx.auditLog.findUnique({ where: { id } });
        const old = existing ? read(existing, gameId) : null;
        if (old && (!matches(old, binding) || old.state !== "claimed"))
          throw Error("IMAGE_CAPACITY: refusal does not follow the claimed operation");
        const count = (old?.unsent?.count ?? 0) + 1;
        // Count a continuous sequence only. A normal wait (including a
        // provider 429 after a successful guard) breaks that sequence.
        const unsent = reason ? { reason, count, since: old?.unsent?.since ?? refusedAt } : undefined;
        const blocked = !!unsent && shouldBlock(unsent, refusedAt);
        const retryAt = imageCapacityRetryAt(refusedAt, old?.refusals ?? 0,
          retryProhibited ? Math.max(IMAGE_CAPACITY_PROBE_MS, retryAfterMs) : retryAfterMs);
        const firstRefusedAt = old?.firstRefusedAt ?? old?.refusedAt ?? refusedAt;
        const metaJson = JSON.stringify({ ...binding, refusedAt, firstRefusedAt,
          retryAt, refusals: (old?.refusals ?? 0) + 1, state: "waiting",
          ...(subject ? { avatar: subject } : {}),
          ...(unsent ? { unsent } : {}),
          ...(retryProhibited || blocked ? { retryProhibited: true } : {}) });
        if (existing) await tx.auditLog.update({ where: { id }, data: { metaJson } });
        else await tx.auditLog.create({ data: { id, action: IMAGE_CAPACITY_WAIT_ACTION, actorType: "SYSTEM",
          entityType: "Game", entityId: gameId, metaJson } });
        if (reason) {
          console.warn("[generation/unsent-paint]", { reason, count, blocked });
          // Internal guard delays do not earn a provider outage discount.
          return blocked ? refusedAt + 1 : retryAt;
        }
        const until = Math.min(retryAt, firstRefusedAt + QA_PROVIDER_WAIT_DISCOUNT_MS);
        if (until > refusedAt) await recordQaProviderWait(tx, { gameId,
          reason: binding.scope === "judge" ? "judge-capacity" : "image-capacity", from: refusedAt, until });
        await onWait?.(tx, retryAt);
        return retryAt;
      });
    },
  };
}
