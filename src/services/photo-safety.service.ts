import type { Prisma } from "@prisma/client";
import { alertRecipients } from "@/domain/team-notices";
import { mockPhotoSafety, type PhotoFace, type PhotoSafetyVerdict, type PreparedPhoto } from "@/infra/photo-safety/types";
import type { CropBox } from "@/infra/generation/types";
import { DbStorage } from "@/infra/storage/db";
import { getDict } from "@/i18n";
import { flowError, type FlowError, type FlowErrorCode } from "@/i18n/errors";
import { hashToken, newId } from "@/lib/ids";
import { audit, SYSTEM, type Actor } from "./audit.service";
import type { Container } from "./container";
import { escapeHtml } from "./email/html";

const outageWindowMs = 10 * 60_000;
const unavailable = "photo_content_check_unavailable";
const outageAlert = "photo_content_outage_alert";
export type SafetyCode = Extract<FlowErrorCode, "UNREADABLE" | "NO_FACE" | "MULTIPLE_FACES" | "UNCLEAR_FACE" | "ADULT_FACE" | "NOT_A_PHOTO" | "PHOTO_NOT_ALLOWED" | "PHOTO_CHECK_UNAVAILABLE">;

type Tx = Prisma.TransactionClient;

/** The parent-facing refusal for a code the screening decided. */
export const safetyRefusal = (code: SafetyCode): FlowError => flowError(code, getDict("he").errors[code] ?? code);

/**
 * Keren, 15.12 (round 4): Prisma's interactive transactions default to five seconds, and the screening holds one
 * for the provider's answer (at most four seconds), the writes and an alert (at most a second and a half).
 * A deletion or a retention purge waits on the same lock, so it allows for a whole screening before its own work.
 */
export const SCREENING_TX = { timeout: 20_000, maxWait: 10_000 } as const;
export const WAITING_TX = { timeout: 30_000, maxWait: 10_000 } as const;

/** The screening's own connection (production: a second client, one connection), so normal traffic never waits behind a provider call. */
const screeningClient = (c: Container) => c.screeningDb?.() ?? c.db;

/** One step's view of the container: its writes, the photo's bytes included when they live in the database, join the step. */
export function withinStep(c: Container, tx: Tx): Container {
  return { ...c, db: tx as Container["db"], storage: c.storage instanceof DbStorage ? new DbStorage(tx) : c.storage };
}

async function sendSafetyNotice(c: Container, subject: string, text: string, id: string): Promise<void> {
  const deadlineAt = Date.now() + 1_500;
  for (const to of alertRecipients(c)) {
    try {
      await c.email.send({
        to, subject, text, html: `<p>${escapeHtml(text).replaceAll("\n", "<br>")}</p>`,
        tag: "admin-alert", idempotencyKey: `photo-safety/${hashToken(JSON.stringify([id, to]))}`,
      }, { deadlineAt });
    } catch {
      console.error("[photo-safety] notice delivery unconfirmed");
    }
  }
}

type Notice = { subject: string; text: string; id: string };

/** Inside the screening: count the failure, and say whether this one owns the window's alert. */
async function noteOutage(tx: Tx, gameId: string, now: Date): Promise<Notice | null> {
  const recent = { gte: new Date(+now - outageWindowMs) };
  await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: unavailable, entityType: "Game", entityId: gameId } });
  const count = await tx.auditLog.count({ where: { action: unavailable, createdAt: recent } });
  if (count <= 5 || await tx.auditLog.count({ where: { action: outageAlert, createdAt: recent } })) return null;
  // One alert a window across games: a fixed id, taken with an upsert (a refused insert would end a PostgreSQL transaction).
  const id = `aud_photo_safety_${Math.floor(+now / outageWindowMs)}`, marker = newId("aud");
  const row = await tx.auditLog.upsert({ where: { id }, update: { actorType: "SYSTEM" },
    create: { id, actorType: "SYSTEM", action: outageAlert, entityType: "Game", entityId: gameId, metaJson: JSON.stringify({ marker }) } });
  if (row.metaJson !== JSON.stringify({ marker })) return null;
  return { subject: "שירות בדיקת התוכן לתמונות אינו זמין", text: `${count} בדיקות תוכן לא הושלמו בעשר דקות.\n${now.toISOString()}`, id };
}

/** What the upload is for: the circle the parent confirmed, and the age the game will draw. */
export interface UploadSubject { crop: CropBox | null; ageYears: number | null }

/**
 * The face verdict, judged on the region the game draws. Only a clear answer
 * refuses: an "unsure" adult judgement, or no answer at all, lets the photo
 * through to the identity gate. The age picker offers 4-10, so a profile with
 * no age is still a child's.
 */
export function faceRefusal(face: PhotoFace, ageYears: number | null): SafetyCode | null {
  if (face.faceCount === 0) return "NO_FACE";
  // A drawing, a screenshot or a photo of a printout: the game draws from a camera photo.
  if (!face.realPhoto) return "NOT_A_PHOTO";
  if (face.faceCount === 2) return "MULTIPLE_FACES";
  if (!face.faceClear) return "UNCLEAR_FACE";
  // A clear adult verdict contradicts the requested child age.
  if (face.apparentAdult === "yes" && (ageYears ?? 0) < 18) return "ADULT_FACE";
  return null;
}

/** The provider's verdict reduced to the one thing the upload acts on. */
function answerOf(verdict: PhotoSafetyVerdict, ageYears: number | null): "OK" | SafetyCode {
  if (verdict.kind === "unreadable") return "UNREADABLE";
  if (verdict.kind === "blocked") return "PHOTO_NOT_ALLOWED";
  if (verdict.kind === "content-unavailable") return "PHOTO_CHECK_UNAVAILABLE";
  return verdict.face ? faceRefusal(verdict.face, ageYears) ?? "OK" : "OK";
}

const isDuplicate = (error: unknown) => (error as { code?: string }).code === "P2002";

/**
 * The photo guard. One row per game holds an epoch and nothing from the photo.
 *
 * Codex, 15.12 (third review of the guard): a deletion between paying for a check and sending the photo still sent
 * it, and alerts, outage rows and refusals were written after a deletion had finished. Keren's shape (round 4): the
 * screening holds this row's lock from before it pays until after its last write, the alert included; a deletion and
 * a retention purge take the same lock first, so they wait for a screening under way, and move the epoch, so an
 * upload that read the old one is turned away. A deletion also closes the row until its engine has finished, so no
 * upload starts on a game being deleted. The row is never deleted: a fresh epoch 0 would let an old upload through.
 *
 * Lock order, everywhere: guard, then Game, then ChildProfile.
 */
const guardAction = "photo_guard";
const guardId = (gameId: string) => `aud_photo_guard_${gameId}`;
const guardMeta = (epoch: number, closed = false) => JSON.stringify(closed ? { epoch, closed } : { epoch });

function readEpoch(metaJson: string | null | undefined): number {
  try {
    const epoch = (JSON.parse(metaJson ?? "null") as { epoch?: unknown } | null)?.epoch;
    return typeof epoch === "number" && Number.isInteger(epoch) ? epoch : 0;
  } catch { return 0; }
}

async function ensureGuard(db: Pick<Tx, "auditLog">, gameId: string): Promise<{ metaJson: string | null }> {
  const row = await db.auditLog.findUnique({ where: { id: guardId(gameId) }, select: { metaJson: true } });
  if (row) return row;
  try {
    return await db.auditLog.create({ data: { id: guardId(gameId), actorType: "SYSTEM", action: guardAction, entityType: "Game", entityId: gameId,
      metaJson: guardMeta(0) }, select: { metaJson: true } });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    return db.auditLog.findUniqueOrThrow({ where: { id: guardId(gameId) }, select: { metaJson: true } });
  }
}

/** Read before an upload starts; every later write of that upload is checked against it. */
export async function photoEpoch(c: Container, gameId: string): Promise<number> {
  return readEpoch((await ensureGuard(c.db, gameId)).metaJson);
}

/** The first statement of a step: a write that changes nothing, which waits for (and then holds) the guard's lock. */
async function lockGuard(tx: Tx, gameId: string): Promise<string | null> {
  if ((await tx.auditLog.updateMany({ where: { id: guardId(gameId) }, data: { actorType: "SYSTEM" } })).count !== 1) return null;
  return (await tx.auditLog.findUniqueOrThrow({ where: { id: guardId(gameId) }, select: { metaJson: true } })).metaJson;
}

/** Inside a transaction, as its first statement: lock the guard, and say whether this upload may still write. */
export async function holdPhotoGuard(tx: Tx, gameId: string, epoch: number): Promise<boolean> {
  const held = await tx.auditLog.updateMany({ where: { id: guardId(gameId), metaJson: guardMeta(epoch) }, data: { actorType: "SYSTEM" } });
  if (held.count !== 1) return false;
  const game = await tx.game.findUnique({ where: { id: gameId }, select: { deletedAt: true, status: true } });
  return !!game && !game.deletedAt && game.status !== "DELETED";
}

/** Run `work` under the guard, on the main client; null, with nothing written, when the upload may no longer write. */
export async function guarded<T>(c: Container, gameId: string, epoch: number, work: (tx: Tx) => Promise<T>): Promise<T | null> {
  return c.db.$transaction(async tx => (await holdPhotoGuard(tx, gameId, epoch) ? work(tx) : null), WAITING_TX);
}

/** Every code an upload can leave on the game: the local checks, storage, and the screening. */
const photoCodes = ["TOO_LARGE", "BAD_TYPE", "TOO_SMALL", "UNREADABLE", "UPLOAD_FAILED", "NO_FACE", "MULTIPLE_FACES", "UNCLEAR_FACE",
  "ADULT_FACE", "NOT_A_PHOTO", "PHOTO_NOT_ALLOWED", "PHOTO_CHECK_UNAVAILABLE"];

/**
 * Under the guard's lock: turn away every upload that read an earlier epoch, and take away what was read from the
 * photo: the refusal code in `lastError`, and any code or category an older version kept on its events. The bare
 * events stay; the paid-screening count holds nothing from the photo and stays.
 */
export async function moveEpochAndClear(tx: Tx, gameId: string, metaJson: string | null, closed = false): Promise<void> {
  await tx.auditLog.update({ where: { id: guardId(gameId) }, data: { metaJson: guardMeta(readEpoch(metaJson) + 1, closed) } });
  await tx.auditLog.deleteMany({ where: { entityType: "Game", entityId: gameId, action: { in: ["photo_screening", "photo_screened"] } } });
  await tx.auditLog.updateMany({ where: { entityType: "Game", entityId: gameId, metaJson: { not: null },
    OR: [{ action: "photo_blocked" }, { action: { endsWith: "->PHOTO_REJECTED" } }] }, data: { metaJson: null } });
  await tx.game.updateMany({ where: { id: gameId, OR: [{ lastError: { in: photoCodes } }, ...photoCodes.map(code => ({ lastError: { startsWith: `${code}:` } }))] },
    data: { lastError: null } });
}

/** A step that purges a game's photo (retention): under the guard's lock, which waits for a screening under way. */
export async function underPhotoGuard<T>(c: Container, gameId: string, work: (tx: Tx, guard: string | null) => Promise<T>): Promise<T> {
  await ensureGuard(c.db, gameId);
  return c.db.$transaction(async tx => work(tx, await lockGuard(tx, gameId)), WAITING_TX);
}

const mayDelete = async (c: Container, gameId: string, actor: Actor, userId?: string) => {
  if (actor.type === "USER" || userId) {
    const owner = userId ?? (actor as { id: string }).id;
    return await c.db.game.count({ where: { id: gameId, ownerId: owner } }) === 1;
  }
  return await c.db.game.count({ where: { id: gameId } }) === 1;
};

/**
 * Before a deletion's engine runs: wait for a screening under way, close the game to new ones, and clear what the
 * photo left (`moveEpochAndClear`). For the owner or an administrator only: a stranger's call, which the deletion
 * will refuse, writes nothing, not even the guard row. Returns whether it closed; `reopenPhotoUploads` undoes it
 * when the engine did not delete the game.
 */
export async function closePhotoUploads(c: Container, gameId: string, actor: Actor, userId?: string): Promise<boolean> {
  if (!await mayDelete(c, gameId, actor, userId)) return false;
  await underPhotoGuard(c, gameId, (tx, guard) => moveEpochAndClear(tx, gameId, guard, true));
  return true;
}

export async function reopenPhotoUploads(c: Container, gameId: string): Promise<void> {
  await underPhotoGuard(c, gameId, async (tx, guard) => {
    const meta = JSON.parse(guard ?? "{}") as { closed?: unknown };
    if (meta.closed === true) await tx.auditLog.update({ where: { id: guardId(gameId) }, data: { metaJson: guardMeta(readEpoch(guard) + 1) } });
  });
}

/**
 * At most `paidPerDay` provider calls per game per UTC day: each call first takes one of that many fixed ids,
 * committed before the call, so a step that fails afterwards still counts.
 */
const paidAction = "photo_paid";
const paidPerDay = 5;
const dayMs = 24 * 60 * 60_000;

/** The slot, and the end of its UTC day: the provider starts no request after it (Codex, 15.12: 10 calls in one day). */
async function takePaidSlot(tx: Tx, gameId: string, now: Date): Promise<{ notAfter: number } | null> {
  const day = now.toISOString().slice(0, 10);
  const ids = Array.from({ length: paidPerDay }, (_, i) => `aud_photo_paid_${gameId}_${day}_${i + 1}`);
  const taken = new Set((await tx.auditLog.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(row => row.id));
  const free = ids.find(id => !taken.has(id));
  if (!free) return null;
  await tx.auditLog.create({ data: { id: free, actorType: "SYSTEM", action: paidAction, entityType: "Game", entityId: gameId } });
  return { notAfter: (Math.floor(+now / dayMs) + 1) * dayMs };
}

/** What the upload does with the answer, inside the screening's transaction. */
export interface ScreeningStep {
  gameId: string;
  epoch: number;
  ageYears: number | null;
  photo: PreparedPhoto;
  /** Read only: false when this upload can no longer be accepted (a newer upload, a moved status). Nothing is paid then. */
  ready(tx: Tx): Promise<boolean>;
  /** A pass: store the photo and point at it. Throw `ScreeningClosed` to undo the step when the game moved on. */
  accept(tx: Tx): Promise<void>;
  /** A refusal: record the code where the upload keeps it. False when the upload can no longer record it. */
  refuse(tx: Tx, code: SafetyCode): Promise<boolean>;
}

export type ScreeningResult = { kind: "accepted" } | { kind: "refused"; code: SafetyCode } | { kind: "closed" };

/** Thrown inside a step to undo it: the game moved on while the photo was checked. */
export class ScreeningClosed extends Error {
  constructor() { super("photo step closed"); }
}

/** A refusal, with its analytics, inside the step; the code alone, nothing the provider read. */
async function recordRefusal(c: Container, tx: Tx, step: ScreeningStep, code: SafetyCode): Promise<boolean> {
  if (!await step.refuse(tx, code)) return false;
  c.analytics.track("photo_rejected", { reason: code });
  return true;
}

/**
 * Screen an upload and act on the answer, all under the game's photo lock (Keren, 15.12, round 4). Two steps on the
 * screening connection: the first takes a paid slot and commits it, so a failure later still counts against the
 * day's five; the second calls the provider and writes everything that follows from the answer, the photo itself
 * included, then sends any alert last. Nothing about a pass is kept, and nothing the provider read beyond the
 * refusal code. A step that throws fails closed: nothing is accepted and no alert goes.
 *
 * A failure in the commit after an alert was sent leaves at most one admin alert without its record (accepted by
 * Keren, 15.12).
 */
export async function screenUpload(c: Container, step: ScreeningStep): Promise<ScreeningResult> {
  const db = screeningClient(c);
  const { gameId, epoch } = step;
  const paid = await db.$transaction(async tx => {
    if (!await holdPhotoGuard(tx, gameId, epoch) || !await step.ready(tx)) return { kind: "closed" } as const;
    const slot = await takePaidSlot(tx, gameId, new Date());
    if (slot) return { kind: "slot", notAfter: slot.notAfter } as const;
    // The day's paid screenings are spent: nothing is sent.
    return await recordRefusal(c, tx, step, "PHOTO_CHECK_UNAVAILABLE") ? { kind: "capped" } as const : { kind: "closed" } as const;
  }, SCREENING_TX);
  if (paid.kind === "closed") return paid;
  if (paid.kind === "capped") return { kind: "refused", code: "PHOTO_CHECK_UNAVAILABLE" };

  try {
    return await db.$transaction(async (tx): Promise<ScreeningResult> => {
      // A deletion or purge that came between the two steps moved the epoch: the slot is spent, the photo is not sent.
      if (!await holdPhotoGuard(tx, gameId, epoch) || !await step.ready(tx)) return { kind: "closed" };
      const verdict = await (c.photoSafety ?? mockPhotoSafety).check(step.photo, { notAfter: paid.notAfter })
        .catch((): PhotoSafetyVerdict => ({ kind: "content-unavailable" }));
      const code = answerOf(verdict, step.ageYears);
      if (code === "OK") {
        if (verdict.kind === "content-clear" && !verdict.face) console.warn("[photo-safety] face check unavailable");
        await step.accept(tx);
        return { kind: "accepted" };
      }
      const recorded = await recordRefusal(c, tx, step, code);
      const notices: Notice[] = [];
      if (verdict.kind === "blocked") {
        // The stored event keeps no category; the team's alert does.
        await audit(c, SYSTEM, "photo_blocked", "Game", gameId, undefined, tx);
        // Image moderation cannot distinguish sexual/minors. A sexual flag on the
        // child-photo surface calls for triage without asserting age or contents.
        if (verdict.category === "sexual" || verdict.category === "sexual/minors") {
          notices.push({ subject: "תמונה נחסמה במסלול תמונות ילדים", text: `${gameId}\n${new Date().toISOString()}\n${verdict.category}`, id: `${gameId}/${Date.now()}` });
        }
      }
      if (verdict.kind === "content-unavailable") {
        const notice = await noteOutage(tx, gameId, new Date());
        if (notice) notices.push(notice);
      }
      // Last, while the lock still holds the game: every write above is in place, and no deletion has begun.
      for (const notice of notices) await sendSafetyNotice(c, notice.subject, notice.text, notice.id);
      return recorded ? { kind: "refused", code } : { kind: "closed" };
    }, SCREENING_TX);
  } catch (error) {
    if (error instanceof ScreeningClosed) return { kind: "closed" };
    throw error;
  }
}

/** A refusal decided before the provider (the local checks, an undecodable file), recorded under the guard. */
export async function refuseUnderGuard(c: Container, gameId: string, epoch: number, refuse: (tx: Tx) => Promise<boolean>, code: FlowErrorCode): Promise<boolean> {
  return !!await guarded(c, gameId, epoch, async tx => {
    if (!await refuse(tx)) return false;
    c.analytics.track("photo_rejected", { reason: code });
    return true;
  });
}
