import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { alertRecipients } from "@/domain/team-notices";
import { mockPhotoSafety, type PhotoFace, type PhotoSafetyVerdict } from "@/infra/photo-safety/types";
import type { CropBox } from "@/infra/generation/types";
import { getDict } from "@/i18n";
import { flowError, type FlowError, type FlowErrorCode } from "@/i18n/errors";
import { hashToken } from "@/lib/ids";
import { audit, SYSTEM, type Actor } from "./audit.service";
import type { Container } from "./container";
import { escapeHtml } from "./email/html";

const outageWindowMs = 10 * 60_000;
const unavailable = "photo_content_check_unavailable";
const outageAlert = "photo_content_outage_alert";
type SafetyCode = Extract<FlowErrorCode, "UNREADABLE" | "NO_FACE" | "MULTIPLE_FACES" | "UNCLEAR_FACE" | "ADULT_FACE" | "NOT_A_PHOTO" | "PHOTO_NOT_ALLOWED" | "PHOTO_CHECK_UNAVAILABLE">;

const reject = (code: SafetyCode) => flowError(code, getDict("he").errors[code] ?? code);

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

async function noteOutage(c: Container, gameId: string, now: Date): Promise<void> {
  const recent = { gte: new Date(+now - outageWindowMs) };
  await audit(c, SYSTEM, unavailable, "Game", gameId);
  const count = await c.db.auditLog.count({ where: { action: unavailable, createdAt: recent } });
  if (count <= 5 || await c.db.auditLog.count({ where: { action: outageAlert, createdAt: recent } })) return;
  const id = `aud_photo_safety_${Math.floor(+now / outageWindowMs)}`;
  try {
    await c.db.auditLog.create({ data: { id, actorType: "SYSTEM", action: outageAlert, entityType: "Game", entityId: gameId } });
  } catch (error) {
    if ((error as { code?: string }).code !== "P2002") throw error;
    return;
  }
  await sendSafetyNotice(c, "שירות בדיקת התוכן לתמונות אינו זמין",
    `${count} בדיקות תוכן לא הושלמו בעשר דקות.\n${now.toISOString()}`, id);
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

/**
 * One paid screening per photo, circle, age and game (Codex, 14.12: two identical uploads at once both paid).
 * The first request writes a claim row under a fixed id. A request for the same photo that finds the
 * claim waits for that screening's answer and reuses it, as does the same photo sent again later.
 * An outage answered nothing and paid for no face check, so it is not reused. A claim with no answer
 * after `screeningStaleMs` belonged to a request that died, and may be taken over.
 *
 * What is kept is only what saves a second payment (Codex, 15.12: a deleted game kept the face count and
 * adult estimate read from the child's photo): the answer's code ("OK" or the refusal), and its time. The
 * id is a hash over the game, the photo digest, the circle and the age the answer depends on, so neither
 * the picture nor its digest is stored. Nothing reads the provider's fields after the answer is made.
 * The rows go when the game is deleted or its photo is purged (`purgePhotoTrail`), and the photo guard below
 * keeps an answer that arrives after that from being written again.
 */
const screeningAction = "photo_screening";
const screenedAction = "photo_screened";
const screeningWaitMs = 10_000;
const screeningStaleMs = 60_000;
const screeningPollMs = 100;
const saveTries = 3;

type ScreeningCode = "OK" | SafetyCode;
const screeningCodes = new Set<string>(["OK", "UNREADABLE", "NO_FACE", "MULTIPLE_FACES", "UNCLEAR_FACE", "ADULT_FACE", "NOT_A_PHOTO", "PHOTO_NOT_ALLOWED", "PHOTO_CHECK_UNAVAILABLE"]);

export function photoScreeningId(gameId: string, buffer: Buffer, crop: CropBox | null, ageYears: number | null): string {
  const photo = createHash("sha256").update(buffer).digest("hex");
  return `aud_photo_screen_${hashToken(JSON.stringify([gameId, photo, crop, ageYears]))}`;
}
const screenedId = (claimId: string) => `${claimId}_done`;

/** The provider's verdict reduced to the one thing the upload acts on. */
function answerOf(verdict: PhotoSafetyVerdict, ageYears: number | null): ScreeningCode {
  if (verdict.kind === "unreadable") return "UNREADABLE";
  if (verdict.kind === "blocked") return "PHOTO_NOT_ALLOWED";
  if (verdict.kind === "content-unavailable") return "PHOTO_CHECK_UNAVAILABLE";
  return verdict.face ? faceRefusal(verdict.face, ageYears) ?? "OK" : "OK";
}

function readCode(metaJson: string | null): ScreeningCode | null {
  try {
    const code = (JSON.parse(metaJson ?? "null") as { code?: unknown } | null)?.code;
    return typeof code === "string" && screeningCodes.has(code) ? code as ScreeningCode : null;
  } catch { return null; }
}

const isDuplicate = (error: unknown) => (error as { code?: string }).code === "P2002";
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The photo guard (Codex, 15.12, second review: answers that arrived after a deletion or a retention purge wrote
 * the block category, an alert, the refusal code and even a new photo). One row per game holds an epoch and
 * nothing from the photo. An upload reads the epoch before it starts; every write it makes after that, screening
 * rows, block event, refusal, photo pointer, runs in a transaction that first takes the row (a write that changes
 * nothing locks it) and goes ahead only while the epoch is the one it read and the game is not deleted. Deleting a
 * game and purging its photo take the same row and move the epoch on: an upload already under way can no longer
 * write anything, and one that starts later reads the new epoch, so a parent can still send a new photo.
 * The row is never deleted: a fresh epoch 0 would let an old upload through.
 */
const guardAction = "photo_guard";
const guardId = (gameId: string) => `aud_photo_guard_${gameId}`;
const epochMeta = (epoch: number) => JSON.stringify({ epoch });

function readEpoch(metaJson: string | null | undefined): number {
  try {
    const epoch = (JSON.parse(metaJson ?? "null") as { epoch?: unknown } | null)?.epoch;
    return typeof epoch === "number" && Number.isInteger(epoch) ? epoch : 0;
  } catch { return 0; }
}

type GuardDb = Pick<Prisma.TransactionClient, "auditLog" | "game">;

async function ensureGuard(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<{ metaJson: string | null }> {
  const row = await db.auditLog.findUnique({ where: { id: guardId(gameId) }, select: { metaJson: true } });
  if (row) return row;
  try {
    return await db.auditLog.create({ data: { id: guardId(gameId), actorType: "SYSTEM", action: guardAction, entityType: "Game", entityId: gameId,
      metaJson: epochMeta(0) }, select: { metaJson: true } });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    return db.auditLog.findUniqueOrThrow({ where: { id: guardId(gameId) }, select: { metaJson: true } });
  }
}

/** Read before an upload starts; every later write of that upload is checked against it. */
export async function photoEpoch(c: Container, gameId: string): Promise<number> {
  return readEpoch((await ensureGuard(c.db, gameId)).metaJson);
}

/** Inside a transaction: lock the guard, and say whether this upload may still write. Take it before the Game row. */
export async function holdPhotoGuard(tx: GuardDb, gameId: string, epoch: number): Promise<boolean> {
  const held = await tx.auditLog.updateMany({ where: { id: guardId(gameId), metaJson: epochMeta(epoch) }, data: { actorType: "SYSTEM" } });
  if (held.count !== 1) return false;
  const game = await tx.game.findUnique({ where: { id: gameId }, select: { deletedAt: true, status: true } });
  return !!game && !game.deletedAt && game.status !== "DELETED";
}

/** The same question without a lock, to skip work (storing bytes, paying) whose write would be refused anyway. */
export async function photoUploadOpen(c: Container, gameId: string, epoch: number): Promise<boolean> {
  const [guard, game] = await Promise.all([
    c.db.auditLog.findUnique({ where: { id: guardId(gameId) }, select: { metaJson: true } }),
    c.db.game.findUnique({ where: { id: gameId }, select: { deletedAt: true, status: true } }),
  ]);
  return guard?.metaJson === epochMeta(epoch) && !!game && !game.deletedAt && game.status !== "DELETED";
}

/** Run `work` under the guard; null, with nothing written, when the upload may no longer write. */
async function guarded<T>(c: Container, gameId: string, epoch: number, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | null> {
  return c.db.$transaction(async tx => (await holdPhotoGuard(tx, gameId, epoch) ? work(tx) : null));
}

async function moveEpoch(tx: Prisma.TransactionClient, gameId: string): Promise<void> {
  await tx.auditLog.updateMany({ where: { id: guardId(gameId) }, data: { actorType: "SYSTEM" } });
  const row = await tx.auditLog.findUniqueOrThrow({ where: { id: guardId(gameId) }, select: { metaJson: true } });
  await tx.auditLog.update({ where: { id: guardId(gameId) }, data: { metaJson: epochMeta(readEpoch(row.metaJson) + 1) } });
}

/**
 * Turn away every upload already under way for this game. Taken before a deletion starts, for the owner or an
 * administrator only: a stranger's call, which the deletion will refuse, changes nothing.
 */
export async function closePhotoUploads(c: Container, gameId: string, actor: Actor): Promise<void> {
  await ensureGuard(c.db, gameId);
  await c.db.$transaction(async tx => {
    if (actor.type === "USER" && await tx.game.count({ where: { id: gameId, ownerId: actor.id } }) !== 1) return;
    await moveEpoch(tx, gameId);
  });
}

const refusalCodes = ["UNREADABLE", "NO_FACE", "MULTIPLE_FACES", "UNCLEAR_FACE", "ADULT_FACE", "NOT_A_PHOTO", "PHOTO_NOT_ALLOWED", "PHOTO_CHECK_UNAVAILABLE"];

/**
 * When the game is deleted or its photo purged: close the uploads under way, and take away what was read from
 * the photo: the screening rows, the block category, the refusal code in the PHOTO_REJECTED moves and in
 * `lastError`. The bare events stay. The paid-screening count stays: it holds nothing from the photo.
 */
export async function purgePhotoTrail(c: Container, gameId: string): Promise<void> {
  await ensureGuard(c.db, gameId);
  await c.db.$transaction(async tx => {
    await moveEpoch(tx, gameId);
    await tx.auditLog.deleteMany({ where: { entityType: "Game", entityId: gameId, action: { in: [screeningAction, screenedAction] } } });
    await tx.auditLog.updateMany({ where: { entityType: "Game", entityId: gameId, metaJson: { not: null },
      OR: [{ action: "photo_blocked" }, { action: { endsWith: "->PHOTO_REJECTED" } }] }, data: { metaJson: null } });
    await tx.game.updateMany({ where: { id: gameId, OR: [{ lastError: { in: refusalCodes } }, ...refusalCodes.map(code => ({ lastError: { startsWith: `${code}:` } }))] },
      data: { lastError: null } });
  });
}

/**
 * At most `paidPerDay` provider calls per game per UTC day, whatever the races, stale claims or failed saves:
 * each call first takes one of that many fixed ids, which the database lets exist once.
 */
const paidAction = "photo_paid";
const paidPerDay = 5;

async function takePaidSlot(tx: Prisma.TransactionClient, gameId: string, now: Date): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);
  const ids = Array.from({ length: paidPerDay }, (_, i) => `aud_photo_paid_${gameId}_${day}_${i + 1}`);
  const taken = new Set((await tx.auditLog.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(row => row.id));
  const free = ids.find(id => !taken.has(id));
  if (!free) return false;
  await tx.auditLog.create({ data: { id: free, actorType: "SYSTEM", action: paidAction, entityType: "Game", entityId: gameId } });
  return true;
}

type Step = { kind: "known"; code: ScreeningCode } | { kind: "wait" } | { kind: "capped" } | { kind: "screen" };

/** Under the guard: reuse a known answer, wait for a screening under way, or claim this one and a paid slot. */
function claimScreening(c: Container, gameId: string, epoch: number, claimId: string, doneId: string): Promise<Step | null> {
  return guarded(c, gameId, epoch, async (tx): Promise<Step> => {
    const done = await tx.auditLog.findUnique({ where: { id: doneId } });
    const known = done && readCode(done.metaJson);
    if (known && known !== "PHOTO_CHECK_UNAVAILABLE") return { kind: "known", code: known };
    const claim = await tx.auditLog.findUnique({ where: { id: claimId } });
    // An outage, or a record that cannot be read, judged nothing. A claim with no answer either is under way or died.
    if (!done && claim && Date.now() - claim.createdAt.getTime() <= screeningStaleMs) return { kind: "wait" };
    await tx.auditLog.deleteMany({ where: { id: { in: [doneId, claimId] } } });
    if (!await takePaidSlot(tx, gameId, new Date())) return { kind: "capped" };
    await tx.auditLog.create({ data: { id: claimId, actorType: "SYSTEM", action: screeningAction, entityType: "Game", entityId: gameId } });
    return { kind: "screen" };
  });
}

/**
 * Keep a paid answer under the guard. A save that keeps failing leaves the claim, so the same photo waits for
 * `screeningStaleMs` instead of paying; the daily cap bounds what a database refusing writes can cost.
 */
async function saveAnswer(c: Container, gameId: string, epoch: number, claimId: string, doneId: string, code: ScreeningCode): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      const saved = await guarded(c, gameId, epoch, async tx => {
        if (!await tx.auditLog.findUnique({ where: { id: doneId }, select: { id: true } })) {
          await tx.auditLog.create({ data: { id: doneId, actorType: "SYSTEM", action: screenedAction, entityType: "Game", entityId: gameId,
            metaJson: JSON.stringify({ code }) } });
        }
        return true;
      });
      // Turned away: the game or its photo went while the provider answered. Its claim holds nothing from the photo.
      if (!saved) await c.db.auditLog.deleteMany({ where: { id: claimId } });
      return;
    } catch {
      if (tries >= saveTries) { console.error("[photo-safety] screening record unavailable"); return; }
      await pause(screeningPollMs * tries);
    }
  }
}

/** The answer for this photo, and the verdict when this request paid for it (and so owns its alerts). */
async function sharedScreening(c: Container, gameId: string, buffer: Buffer, subject: UploadSubject, epoch: number): Promise<{ code: ScreeningCode; paid?: PhotoSafetyVerdict }> {
  const claimId = photoScreeningId(gameId, buffer, subject.crop, subject.ageYears);
  const doneId = screenedId(claimId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const step = await claimScreening(c, gameId, epoch, claimId, doneId);
    // The game or its photo is gone, or the day's paid screenings are spent: nothing is paid.
    if (!step || step.kind === "capped") return { code: "PHOTO_CHECK_UNAVAILABLE" };
    if (step.kind === "known") return { code: step.code };
    if (step.kind === "wait") {
      const waited = await awaitAnswer(c, claimId, doneId);
      if (waited) return { code: waited };
      continue;
    }
    const verdict = await (c.photoSafety ?? mockPhotoSafety).check(buffer, { crop: subject.crop }).catch(() => ({ kind: "content-unavailable" as const }));
    const code = answerOf(verdict, subject.ageYears);
    await saveAnswer(c, gameId, epoch, claimId, doneId, code);
    return { code, paid: verdict };
  }
  // Every claim was taken and no answer came: answer as an outage rather than pay again.
  return { code: "PHOTO_CHECK_UNAVAILABLE" };
}

/** Wait for another request's screening. Null when its claim went stale or was cleared: the caller may claim again. */
async function awaitAnswer(c: Container, claimId: string, doneId: string): Promise<ScreeningCode | null> {
  const until = Date.now() + screeningWaitMs;
  for (;;) {
    const done = await c.db.auditLog.findUnique({ where: { id: doneId } });
    if (done) return readCode(done.metaJson) ?? "PHOTO_CHECK_UNAVAILABLE";
    const claim = await c.db.auditLog.findUnique({ where: { id: claimId } });
    if (!claim || Date.now() - claim.createdAt.getTime() > screeningStaleMs) return null;
    if (Date.now() >= until) return "PHOTO_CHECK_UNAVAILABLE";
    await pause(screeningPollMs);
  }
}

export async function checkUploadSafety(c: Container, gameId: string, buffer: Buffer, subject: UploadSubject, epoch: number): Promise<FlowError | null> {
  const { code, paid: verdict } = await sharedScreening(c, gameId, buffer, subject, epoch);
  // The request that paid for the verdict audits and alerts; a reused answer only answers.
  if (!verdict) return code === "OK" ? null : reject(code);
  if (verdict.kind === "unreadable") return reject("UNREADABLE");
  if (verdict.kind === "blocked") {
    // The stored event keeps no category; the team's alert does, and goes only for a game still here.
    let live: boolean;
    try {
      live = !!await guarded(c, gameId, epoch, async tx => { await audit(c, SYSTEM, "photo_blocked", "Game", gameId, undefined, tx); return true; });
    } catch {
      console.error("[photo-safety] block audit unavailable");
      live = await photoUploadOpen(c, gameId, epoch).catch(() => true);
    }
    if (!live) return reject("PHOTO_NOT_ALLOWED");
    // Image moderation cannot distinguish sexual/minors. A sexual flag on the
    // child-photo surface calls for triage without asserting age or contents.
    if (verdict.category === "sexual" || verdict.category === "sexual/minors") {
      const time = new Date().toISOString();
      await sendSafetyNotice(c, "תמונה נחסמה במסלול תמונות ילדים",
        `${gameId}\n${time}\n${verdict.category}`, `${gameId}/${Date.now()}`);
    }
    return reject("PHOTO_NOT_ALLOWED");
  }
  if (verdict.kind === "content-unavailable") {
    try { await noteOutage(c, gameId, new Date()); }
    catch { console.error("[photo-safety] content check unavailable"); }
    return reject("PHOTO_CHECK_UNAVAILABLE");
  }
  if (!verdict.face) console.warn("[photo-safety] face check unavailable");
  return code === "OK" ? null : reject(code);
}
