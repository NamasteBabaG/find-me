import { alertRecipients } from "@/domain/team-notices";
import { mockPhotoSafety, type PhotoFace } from "@/infra/photo-safety/types";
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
  // A drawing cannot be both this grown-up and an eight-year-old (game_x1b3g6estu9k3gt11nzz, 14.12).
  if (face.apparentAdult === "yes" && (ageYears ?? 0) < 18) return "ADULT_FACE";
  return null;
}

export async function checkUploadSafety(c: Container, gameId: string, buffer: Buffer, subject: UploadSubject): Promise<FlowError | null> {
  const verdict = await (c.photoSafety ?? mockPhotoSafety).check(buffer, { crop: subject.crop }).catch(() => ({ kind: "content-unavailable" as const }));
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
  if (!verdict.face) {
    console.warn("[photo-safety] face check unavailable");
    return null;
  }
  const refusal = faceRefusal(verdict.face, subject.ageYears);
  return refusal ? reject(refusal) : null;
}
