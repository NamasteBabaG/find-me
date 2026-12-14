import { alertRecipients } from "@/domain/team-notices";
import { mockPhotoSafety } from "@/infra/photo-safety/types";
import { getDict } from "@/i18n";
import { flowError, type FlowError, type FlowErrorCode } from "@/i18n/errors";
import { hashToken } from "@/lib/ids";
import { audit, SYSTEM } from "./audit.service";
import type { Container } from "./container";
import { escapeHtml } from "./email/html";

const outageWindowMs = 10 * 60_000;
const unavailable = "photo_content_check_unavailable";
const outageAlert = "photo_content_outage_alert";
type SafetyCode = Extract<FlowErrorCode, "UNREADABLE" | "NO_FACE" | "MULTIPLE_FACES" | "UNCLEAR_FACE" | "PHOTO_NOT_ALLOWED" | "PHOTO_CHECK_UNAVAILABLE">;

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

export async function checkUploadSafety(c: Container, gameId: string, buffer: Buffer): Promise<FlowError | null> {
  const verdict = await (c.photoSafety ?? mockPhotoSafety).check(buffer).catch(() => ({ kind: "content-unavailable" as const }));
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
  if (!verdict.face.realPhoto || verdict.face.faceCount === 0) return reject("NO_FACE");
  if (verdict.face.faceCount === 2) return reject("MULTIPLE_FACES");
  if (!verdict.face.faceClear) return reject("UNCLEAR_FACE");
  return null;
}
