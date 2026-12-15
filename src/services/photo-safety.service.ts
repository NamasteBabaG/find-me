import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { alertRecipients } from "@/domain/team-notices";
import { mockPhotoSafety, type PhotoFace, type PhotoSafetyVerdict } from "@/infra/photo-safety/types";
import type { CropBox } from "@/infra/generation/types";
import { getDict } from "@/i18n";
import { flowError, type FlowError, type FlowErrorCode } from "@/i18n/errors";
import { hashToken } from "@/lib/ids";
import { audit, SYSTEM } from "./audit.service";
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
 * The rows go when the game is deleted or its photo is purged (`purgePhotoScreening`), and an answer that
 * arrives for a game already deleted is not kept.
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

async function gameGone(c: Container, gameId: string): Promise<boolean> {
  const game = await c.db.game.findUnique({ where: { id: gameId }, select: { deletedAt: true, status: true } });
  return !game || !!game.deletedAt || game.status === "DELETED";
}

/** Every screening record of a game, and the category of a blocked photo. Called when the game or its photo goes. */
export async function purgePhotoScreening(db: Pick<Prisma.TransactionClient, "auditLog">, gameId: string): Promise<void> {
  await db.auditLog.deleteMany({ where: { entityType: "Game", entityId: gameId, action: { in: [screeningAction, screenedAction] } } });
  await db.auditLog.updateMany({ where: { entityType: "Game", entityId: gameId, action: "photo_blocked", metaJson: { not: null } }, data: { metaJson: null } });
}

/**
 * Keep a paid answer, unless its game is gone. The game is read again after the write: a deletion that ran
 * meanwhile has either removed the row already or is seen here. A save that keeps failing leaves the claim,
 * so for `screeningStaleMs` the same photo waits instead of paying; after that one more screening may be paid.
 */
async function saveAnswer(c: Container, gameId: string, claimId: string, doneId: string, code: ScreeningCode): Promise<void> {
  const drop = () => c.db.auditLog.deleteMany({ where: { id: { in: [claimId, doneId] } } });
  if (await gameGone(c, gameId)) { await drop(); return; }
  for (let tries = 1; ; tries++) {
    try {
      await c.db.auditLog.create({ data: { id: doneId, actorType: "SYSTEM", action: screenedAction, entityType: "Game", entityId: gameId,
        metaJson: JSON.stringify({ code }) } });
      break;
    } catch (error) {
      if (isDuplicate(error)) break;
      if (tries >= saveTries) { console.error("[photo-safety] screening record unavailable"); return; }
      await pause(screeningPollMs * tries);
    }
  }
  if (await gameGone(c, gameId)) await drop();
}

/** The answer for this photo, and the verdict when this request paid for it (and so owns its alerts). */
async function sharedScreening(c: Container, gameId: string, buffer: Buffer, subject: UploadSubject): Promise<{ code: ScreeningCode; paid?: PhotoSafetyVerdict }> {
  const claimId = photoScreeningId(gameId, buffer, subject.crop, subject.ageYears);
  const doneId = screenedId(claimId);
  for (let attempt = 0; attempt < 3; attempt++) {
    // Never pay to screen a photo for a game that is already gone.
    if (await gameGone(c, gameId)) return { code: "PHOTO_CHECK_UNAVAILABLE" };
    const done = await c.db.auditLog.findUnique({ where: { id: doneId } });
    const known = done && readCode(done.metaJson);
    if (known && known !== "PHOTO_CHECK_UNAVAILABLE") return { code: known };
    if (done) {
      // An outage, or a record that cannot be read: this photo was never judged. Clear exactly
      // that answer and its claim, never a newer claim another request has just written.
      await c.db.auditLog.deleteMany({ where: { id: doneId, createdAt: done.createdAt } });
      await c.db.auditLog.deleteMany({ where: { id: claimId, createdAt: { lte: done.createdAt } } });
    }
    try {
      await c.db.auditLog.create({ data: { id: claimId, actorType: "SYSTEM", action: screeningAction, entityType: "Game", entityId: gameId } });
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      const waited = await awaitAnswer(c, claimId, doneId);
      if (waited) return { code: waited };
      continue;
    }
    const verdict = await (c.photoSafety ?? mockPhotoSafety).check(buffer, { crop: subject.crop }).catch(() => ({ kind: "content-unavailable" as const }));
    const code = answerOf(verdict, subject.ageYears);
    await saveAnswer(c, gameId, claimId, doneId, code);
    return { code, paid: verdict };
  }
  // Every claim was taken and no answer came: answer as an outage rather than pay again.
  return { code: "PHOTO_CHECK_UNAVAILABLE" };
}

/** Wait for another request's screening. Null when its claim died or was cleared: the caller may claim again. */
async function awaitAnswer(c: Container, claimId: string, doneId: string): Promise<ScreeningCode | null> {
  const until = Date.now() + screeningWaitMs;
  for (;;) {
    const done = await c.db.auditLog.findUnique({ where: { id: doneId } });
    if (done) return readCode(done.metaJson) ?? "PHOTO_CHECK_UNAVAILABLE";
    const claim = await c.db.auditLog.findUnique({ where: { id: claimId } });
    if (!claim) return null;
    if (Date.now() - claim.createdAt.getTime() > screeningStaleMs) {
      await c.db.auditLog.deleteMany({ where: { id: claimId, createdAt: claim.createdAt } });
      return null;
    }
    if (Date.now() >= until) return "PHOTO_CHECK_UNAVAILABLE";
    await pause(screeningPollMs);
  }
}

export async function checkUploadSafety(c: Container, gameId: string, buffer: Buffer, subject: UploadSubject): Promise<FlowError | null> {
  const { code, paid: verdict } = await sharedScreening(c, gameId, buffer, subject);
  // The request that paid for the verdict audits and alerts; a reused answer only answers.
  if (!verdict) return code === "OK" ? null : reject(code);
  if (verdict.kind === "unreadable") return reject("UNREADABLE");
  if (verdict.kind === "blocked") {
    try {
      await audit(c, SYSTEM, "photo_blocked", "Game", gameId, { category: verdict.category });
    } catch {
      console.error("[photo-safety] block audit unavailable");
    }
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
