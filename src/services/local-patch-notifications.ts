import { propagateWriteConflict, retryDatabaseWrite, withTransactionRetry } from "../infra/db/retry-write-conflict";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { GameConfig } from "../domain/game/config";
import { gameAssetId } from "../domain/adventure/image-binding";
import type { EmailMessage } from "../infra/email/types";
import type { Container } from "./container";
import { ensurePlayerLink, tokenForLink } from "./share-link.service";
import { hashToken } from "../lib/ids";
import { gameReadyEmail } from "./email/templates";
import { readyMailHero } from "./email/ready-hero";
import { routeMail } from "./email/fallback";
import { image26PublicationAllowed } from "./generation/image26-publication";
import { IDENTITY_GATE_ACTION, identityGateReceiptOf } from "./generation/board-wizard-identity-gate";
import { JUDGE_CHECKS } from "./generation/local-patch-judge";
import { DbStorage } from "../infra/storage/db";
import { requireCanonicalIdentityReuse } from "./generation/local-patch-identity-reuse";
import { alertRecipients } from "../domain/team-notices";
import { AVATAR_REPAIR_LINEAGE_ACTION } from "./generation/avatar-repair-lineage";

const ACTION = "local-patch:notification-pending";
const REBIND = "local-patch:notification-config/v1";
const MAX_ATTEMPTS = 3;
// Resend's deduplication window is 24h. Never automatically retry an uncertain
// delivery beyond it: a new delivery there could duplicate a received message.
const RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const LEASE_MS = 60_000;
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export const localPatchNotificationPrefix = (gameId: string) => `private/local-patch-notification/${gameId}/`;
type Notice = { kind: "ready" | "concerns"; state: "pending" | "sending" | "sent" | "failed" | "unknown" | "cancelled";
  key: string; payloadSha256: string; configSha256: string; recipientSha256: string; viaFallback: boolean;
  shareLinkId: string | null; shareTokenSha256: string | null;
  attempts: number; firstAttemptAt: number | null; nextAttemptAt: number; leaseUntil: number; providerId?: string; error?: string };

type Edit = "gift" | "avatar";
type Transition = { envelope: string; sequence: number; edit: Edit; before: string; after: string };
type AuditReader = Pick<Prisma.TransactionClient, "auditLog">;
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const envelopeOf = (id: string, n: Notice) => sha(JSON.stringify([id, n.kind, n.key, n.payloadSha256,
  n.recipientSha256, n.viaFallback, n.shareLinkId, n.shareTokenSha256]));
const transitionId = (gameId: string, meta: string) => "aud_lpr_" + sha(JSON.stringify([REBIND, gameId, meta]));

/** A new row for every changed envelope. Sequence is independent of clock
 * precision and permits a parent to revert an earlier dedication. No text,
 * link, avatar ID or recipient is copied into the edit history. */
async function transitions(db: AuditReader, gameId: string) {
  const rows = await db.auditLog.findMany({ where: { action: REBIND, entityType: "Game", entityId: gameId } });
  const chains = new Map<string, Transition[]>();
  for (const row of rows) {
    if (row.actorType !== "SYSTEM" || row.actorId !== null || !row.metaJson || row.id !== transitionId(gameId, row.metaJson)) return null;
    let entry: Transition;
    try { entry = JSON.parse(row.metaJson); } catch { return null; }
    if (!entry || !digest(entry.envelope) || !Number.isSafeInteger(entry.sequence) ||
        (entry.edit !== "gift" && entry.edit !== "avatar") || !digest(entry.before) || !digest(entry.after) ||
        entry.before === entry.after) return null;
    const chain = chains.get(entry.envelope) ?? [];
    chain.push(entry);
    chains.set(entry.envelope, chain);
  }
  for (const chain of chains.values()) {
    chain.sort((a, b) => a.sequence - b.sequence);
    if (chain.some((entry, i) => entry.sequence !== i + 1 || (i > 0 && chain[i - 1]!.after !== entry.before))) return null;
  }
  return chains;
}

/** The original READY evidence is immutable. Only a pending envelope with a
 * complete, authorized transition history can use a different config hash. */
export async function verifyLocalPatchNoticeConfig(db: AuditReader, gameId: string,
  publishedSha256: string, currentConfigJson: string): Promise<boolean> {
  if (!digest(publishedSha256)) return false;
  const current = sha(currentConfigJson);
  if (publishedSha256 === current) return true;
  const chains = await transitions(db, gameId);
  if (!chains?.size) return false;
  const rows = await db.auditLog.findMany({ where: { action: ACTION, entityType: "Game", entityId: gameId } });
  let verified = false;
  for (const row of rows) {
    let notice: Notice;
    try { notice = JSON.parse(row.metaJson ?? "null"); } catch { return false; }
    if (!notice || row.actorType !== "SYSTEM" || row.actorId !== null) return false;
    if (notice.configSha256 !== current) continue;
    const chain = chains.get(envelopeOf(row.id, notice));
    if (chain?.[0]?.before !== publishedSha256 || chain.at(-1)?.after !== current) return false;
    verified = true;
  }
  return verified;
}

/** Display repair does not change a ready link or the reviewed-hide report.
 * Move only their expected config digest, atomically with the avatar URL edit.
 * Never change the mail bytes, key, attempt history or recipient. A live sender
 * owns its metadata until it finishes; the admin can retry the free repair then. */
export async function rebindLocalPatchNotificationAvatar(tx: Prisma.TransactionClient, input: {
  gameId: string; previousConfig: string; nextConfig: string; previousAvatarId: string; avatarId: string;
}): Promise<boolean> {
  const prior = JSON.parse(input.previousConfig) as GameConfig;
  const next = JSON.parse(input.nextConfig) as GameConfig;
  if ((prior.gameId !== undefined && prior.gameId !== input.gameId) ||
      typeof prior.child?.avatarUrl !== "string" || !prior.child.avatarUrl.startsWith("/api/assets/") ||
      typeof next.child?.avatarUrl !== "string" || !next.child.avatarUrl.startsWith("/api/assets/") ||
      input.previousAvatarId === input.avatarId || gameAssetId(prior.child.avatarUrl) !== input.previousAvatarId ||
      gameAssetId(next.child.avatarUrl) !== input.avatarId ||
      (prior.adventure && prior.adventure.avatarAssetId !== input.previousAvatarId)) return false;
  prior.child.avatarUrl = next.child.avatarUrl;
  if (prior.adventure) prior.adventure.avatarAssetId = input.avatarId;
  if (JSON.stringify(prior) !== JSON.stringify(next)) return false;
  return rebindPendingNotifications(tx, input, "avatar", input);
}

/** Neither ready mail nor the review report contains the dedication. Verify that
 * only the top-level gift changed before updating pending delivery bindings. */
export async function rebindLocalPatchNotificationGift(tx: Prisma.TransactionClient, input: {
  gameId: string; previousConfig: string; nextConfig: string;
}): Promise<boolean> {
  const previous = JSON.parse(input.previousConfig) as GameConfig;
  const next = JSON.parse(input.nextConfig) as GameConfig;
  if (previous.gameId !== input.gameId || JSON.stringify({ ...previous, gift: undefined }) !== JSON.stringify({ ...next, gift: undefined })) return false;
  return rebindPendingNotifications(tx, input, "gift");
}

async function rebindPendingNotifications(tx: Prisma.TransactionClient, input: {
  gameId: string; previousConfig: string; nextConfig: string;
}, edit: Edit, repair?: { previousAvatarId: string; avatarId: string }): Promise<boolean> {
  const events = await tx.auditLog.findMany({ where: { action: ACTION, entityType: "Game", entityId: input.gameId } });
  if (!events.length || input.previousConfig === input.nextConfig) return true;
  // Gift edits write the game first. Admin recuts have attached the new
  // avatar and recorded their lineage, then write the game after this check.
  const game = await tx.game.findUnique({ where: { id: input.gameId }, select: { ownerId: true, deletedAt: true,
    configJson: true, childProfile: { select: { id: true, ownerId: true, deletedAt: true, avatarAssetId: true, identityAssetId: true } } } });
  if (!game || game.deletedAt || !game.ownerId || game.configJson !== (repair ? input.previousConfig : input.nextConfig)) return false;
  if (repair) {
    const child = game.childProfile;
    if (!child || child.deletedAt || child.ownerId !== game.ownerId || child.avatarAssetId !== repair.avatarId || !child.identityAssetId) return false;
    const lineage = await tx.auditLog.findMany({ where: { action: AVATAR_REPAIR_LINEAGE_ACTION, actorType: "SYSTEM",
      actorId: null, entityType: "ChildProfile", entityId: child.id }, select: { metaJson: true } });
    if (!lineage.some(row => {
      try {
        const value = JSON.parse(row.metaJson ?? "null");
        return value?.version === AVATAR_REPAIR_LINEAGE_ACTION && value.ownerId === game.ownerId && value.childId === child.id &&
          value.identityAssetId === child.identityAssetId && digest(value.sourceSha256) && value.previousAvatarId === repair.previousAvatarId &&
          value.avatarId === repair.avatarId && Array.isArray(value.gameIds) && value.gameIds.includes(input.gameId);
      } catch { return false; }
    })) return false;
  }
  const before = sha(input.previousConfig), after = sha(input.nextConfig);
  const chains = await transitions(tx, input.gameId);
  if (!chains) return false;
  for (const event of events) {
    let notice: Notice;
    try { notice = JSON.parse(event.metaJson ?? "null"); } catch { return false; }
    if (!notice || notice.configSha256 !== before) continue;
    if (event.actorType !== "SYSTEM" || event.actorId !== null || notice.leaseUntil > Date.now()) return false;
    const envelope = envelopeOf(event.id, notice);
    const chain = chains.get(envelope) ?? [];
    if (chain.length && chain.at(-1)?.after !== before) return false;
    const changed = await tx.auditLog.updateMany({ where: { id: event.id, action: ACTION, actorType: "SYSTEM", actorId: null,
      entityType: "Game", entityId: input.gameId, metaJson: event.metaJson },
      data: { metaJson: JSON.stringify({ ...notice, configSha256: after }) } });
    if (changed.count !== 1) return false;
    const metaJson = JSON.stringify({ envelope, sequence: chain.length + 1, edit, before, after } satisfies Transition);
    await tx.auditLog.create({ data: { id: transitionId(input.gameId, metaJson), actorType: "SYSTEM",
      action: REBIND, entityType: "Game", entityId: input.gameId, metaJson } });
  }
  return true;
}
export type LocalPatchConcern = { board: string; hide: string; targetId: string; reason: string; uncertainty: boolean };
type ReviewedRow = { assetId: string | null; judgeJson: string | null; targetId: string; board: string };

/** Counts the CURRENT shipped hide, once, not its faults or historical attempts. */
export function localPatchConcerns(rows: readonly ReviewedRow[]): LocalPatchConcern[] {
  const concerns = new Map<string, LocalPatchConcern>();
  for (const row of rows) {
    if (!row.assetId) continue;
    let receipt: Record<string, any> | null = null;
    try { receipt = JSON.parse(row.judgeJson ?? "null"); } catch { /* unavailable review */ }
    const verdict = receipt?.verdict;
    const contradicted = verdict?.verdictOverridden === true;
    const claimedConcern = verdict?.claimedVerdict === "fail" || verdict?.claimedVerdict === "unsure";
    const checkConcern = JUDGE_CHECKS.some(check => verdict?.[check] === "fail" || verdict?.[check] === "unsure");
    const hasFaults = Array.isArray(verdict?.faults) && verdict.faults.length > 0;
    // The aggregate is a report of what the judge actually said, not the old
    // acceptance gate. A derived pass must not erase a contrary raw summary,
    // a non-blocking uncertain check, or a located complaint.
    if (verdict?.verdict === "pass" && !receipt?.wireFault && !contradicted && !claimedConcern && !checkConcern && !hasFaults) continue;
    const hide = typeof receipt?.hide === "string" ? receipt.hide : row.targetId;
    concerns.set(`${row.board}:${row.targetId}`, { board: row.board, hide, targetId: row.targetId,
      uncertainty: !verdict || verdict.verdict === "unsure" || verdict.claimedVerdict === "unsure" || contradicted || !!receipt?.wireFault || JUDGE_CHECKS.some(check => verdict?.[check] === "unsure"),
      reason: (typeof verdict?.reason === "string" ? verdict.reason : "השיפוט לא הושלם או לא הכריע").slice(0, 800),
    });
  }
  return [...concerns.values()];
}

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function concernsMail(appUrl: string, gameId: string, to: string, concerns: LocalPatchConcern[], identityConcern: string | null): EmailMessage {
  const adminUrl = `${appUrl}/admin/orders/${encodeURIComponent(gameId)}`;
  const subject = `השופט סימן ${concerns.length} מחבואים לבדיקה — המשחק כבר פורסם`;
  const lead = "המשחק פורסם והמחבואים שנכללו בו זמינים למשחק. אלו הסתייגויות של השופט בלבד; אין צורך לאשר כדי לשחק.";
  const lines = concerns.map(item => `${item.board} / ${item.hide} — ${item.uncertainty ? "אי־הכרעה" : "הסתייגות"}: ${item.reason}`);
  const identity = identityConcern ? [`זהות ראשונית (אינה נספרת כמחבוא): ${identityConcern}`] : [];
  return { to, tag: "admin-alert", subject,
    text: [subject, lead, ...lines, ...identity, `אדמין: ${adminUrl}`].join("\n"),
    html: `<html dir="rtl" lang="he"><body><h1>${escape(subject)}</h1><p>${lead}</p><ul>${concerns.map((item, index) =>
      `<li>${escape(lines[index]!)} <a href="${escape(`${adminUrl}?board=${encodeURIComponent(item.board)}&target=${encodeURIComponent(item.targetId)}#hide-${encodeURIComponent(item.board)}-${encodeURIComponent(item.targetId)}`)}">צפייה באדמין</a></li>`).join("")}</ul>${identity.map(line => `<p>${escape(line)}</p>`).join("")}<p><a href="${escape(adminUrl)}">לפתוח באדמין</a></p></body></html>`,
  };
}

/** Immutable payload + outbox metadata commit with READY. No sending in this transaction. */
export async function enqueueLocalPatchNotifications(c: Container, tx: Prisma.TransactionClient, gameId: string, config: GameConfig) {
  const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, include: { owner: true, childProfile: true,
    scenes: { include: { targets: { include: { variants: true } } } } } });
  if (game.deletedAt || !game.childProfile || !["READY", "DELIVERED"].includes(game.status)) throw new Error("Notifications require a published owned game");
  const configSha256 = sha(JSON.stringify(config));
  const link = await ensurePlayerLink({ ...c, db: tx as Container["db"] }, gameId);
  const locale = game.locale === "he" ? "he" : "en";
  const ready = routeMail(gameReadyEmail({ to: game.owner?.email ?? "", childName: game.childProfile.displayName,
    playLink: link.url, libraryLink: `${c.appUrl}/library/${gameId}`, helpLink: `${c.appUrl}/support?order=${encodeURIComponent(gameId)}`, sceneCount: config.scenes.length,
    targetCount: config.scenes.reduce((total, scene) => total + scene.targets.length, 0),
    locale, playMode: "find-any", hero: readyMailHero(c.appUrl, game.scenes, locale) }), c.emailFallbackTo);
  const shippedTargets = new Map(config.scenes.map(scene => [scene.slug, new Set(scene.targets.map(target => target.id))]));
  const rows = game.scenes.flatMap(scene => scene.targets.filter(target => shippedTargets.get(scene.sceneSlug)?.has(target.targetId)).flatMap(target => target.variants.filter(row => row.variant === "A" && row.status === "GENERATED")
    .map(row => ({ assetId: row.assetId, judgeJson: row.judgeJson, board: scene.sceneSlug, targetId: target.targetId }))));
  const concerns = localPatchConcerns(rows);
  const identity = await tx.auditLog.findFirst({ where: { action: IDENTITY_GATE_ACTION, entityType: "Asset", entityId: game.childProfile.identityAssetId ?? "" }, orderBy: { createdAt: "desc" } });
  let identityConcern: string | null = null;
  try {
    const reused = !identity && game.scenes.every(scene => scene.sceneVersion === 8 || scene.sceneVersion === 9)
      ? await requireCanonicalIdentityReuse({ ...c, db: tx as Container["db"], storage: new DbStorage(tx as Container["db"]) }, { gameId }) : null;
    const receipt = reused?.ageReview ? { approved: reused.ageReview.state === "pass", reason: reused.ageReview.reason }
      : reused?.sourceReceipt ?? await identityGateReceiptOf(tx, game.childProfile.identityAssetId ?? "");
    const settledByOwner = !!receipt && "ownerSheet" in receipt && !!receipt.ownerSheet;
    if (!receipt?.approved && !settledByOwner) identityConcern = typeof receipt?.reason === "string" ? receipt.reason.slice(0, 800) : "ביקורת הזהות לא אישרה את האיור; התוצר פורסם לפי מדיניות ההתראות";
  } catch (error) { propagateWriteConflict(error); identityConcern = "ביקורת הזהות אינה זמינה לפענוח"; }
  const messages: { kind: Notice["kind"]; message: EmailMessage; viaFallback: boolean }[] = [];
  if (ready) messages.push({ kind: "ready", message: ready.message, viaFallback: ready.viaFallback });
  // team-notices/v1: the concerns go to the alerts inbox (the admins when it is unset).
  if (concerns.length || identityConcern) for (const to of alertRecipients(c)) {
    messages.push({ kind: "concerns", message: concernsMail(c.appUrl, gameId, to, concerns, identityConcern), viaFallback: false });
  }
  for (const item of messages) {
    const id = `aud_lpn_${sha(JSON.stringify([gameId, configSha256, item.kind, item.message.to.toLowerCase()])).slice(0, 32)}`;
    const key = `${localPatchNotificationPrefix(gameId)}${id}.json`;
    const message = { ...item.message, idempotencyKey: id };
    const bytes = Buffer.from(JSON.stringify(message));
    const meta: Notice = { kind: item.kind, state: "pending", key, payloadSha256: sha(bytes), configSha256,
      recipientSha256: sha(item.message.to.toLowerCase()), viaFallback: item.viaFallback,
      shareLinkId: item.kind === "ready" ? link.id : null, shareTokenSha256: item.kind === "ready" ? hashToken(link.token) : null,
      attempts: 0, firstAttemptAt: null, nextAttemptAt: 0, leaseUntil: 0 };
    const existing = await tx.auditLog.findUnique({ where: { id } });
    if (existing) continue; // An already persisted event is never re-minted or sent twice.
    await tx.fileBlob.create({ data: { key, contentType: "application/json", data: new Uint8Array(bytes) } });
    await tx.auditLog.create({ data: { id, actorType: "SYSTEM", action: ACTION, entityType: "Game", entityId: gameId, metaJson: JSON.stringify(meta) } });
  }
}

/** Two independent deliveries. Failure of either never changes the playable config. */
/** Review P1-7: the owner's own resend reached the parent with the current link; a ready notice still waiting in the
 * outbox would otherwise send a second copy later. Waiting ones are cancelled; one a sender holds right now keeps its claim. */
export async function supersedePendingReadyNotices(c: Pick<Container, "db">, gameId: string): Promise<number> {
  const events = await c.db.auditLog.findMany({ where: { action: ACTION, entityType: "Game", entityId: gameId } });
  const saveNotice = (args: Prisma.AuditLogUpdateManyArgs) => retryDatabaseWrite(() => c.db.auditLog.updateMany(args));
  let cancelled = 0;
  for (const event of events) {
    let notice: Notice;
    try { notice = JSON.parse(event.metaJson ?? "null"); } catch { continue; }
    if (!notice || notice.kind !== "ready" || notice.leaseUntil > Date.now()) continue;
    cancelled += (await saveNotice({ where: { id: event.id, action: ACTION, metaJson: event.metaJson }, data: {
      action: "local-patch:notification-cancelled",
      metaJson: JSON.stringify({ ...notice, state: "cancelled", leaseUntil: 0, error: "superseded by the owner's resend" }) } })).count;
  }
  return cancelled;
}

export async function deliverLocalPatchNotifications(c: Container, gameId?: string, options: { deadlineAt?: number } = {}): Promise<{ sent: number; failed: number }> {
  const outcome = { sent: 0, failed: 0 };
  const deadlineAt = Math.min(options.deadlineAt ?? Infinity, Date.now() + 20_000);
  // Keep three seconds for the durable outcome after the provider returns.
  // A slow claim still needs to be released without sending. Never let the
  // dispatch deadline prevent a release or an acknowledgement of prior work.
  const saveNotice = (args: Prisma.AuditLogUpdateManyArgs, until?: number) =>
    retryDatabaseWrite(() => c.db.auditLog.updateMany(args), { deadlineAt: until });
  const canDispatch = () => deadlineAt - Date.now() >= 4_000;
  if (!canDispatch()) return outcome;
  const events = await c.db.auditLog.findMany({ where: { action: ACTION, actorType: "SYSTEM", actorId: null,
    entityType: "Game", ...(gameId ? { entityId: gameId } : {}) }, orderBy: { createdAt: "asc" }, take: 50 });
  for (const event of events) {
    if (!canDispatch()) break;
    let notice: Notice;
    try { notice = JSON.parse(event.metaJson ?? "null"); } catch { continue; }
    if (!notice || notice.nextAttemptAt > Date.now() || notice.leaseUntil > Date.now()) continue;
    const pending = { id: event.id, action: ACTION, actorType: "SYSTEM", actorId: null, entityType: "Game", entityId: event.entityId };
    const finish = async (state: Notice["state"], extra: Partial<Notice> = {}) => {
      const result = await saveNotice({ where: { ...pending, metaJson: event.metaJson }, data: { action: `local-patch:notification-${state}`, metaJson: JSON.stringify({ ...notice, ...extra, state, leaseUntil: 0 }) } });
      return result.count === 1;
    };
    try {
      const game = await c.db.game.findUnique({ where: { id: event.entityId }, include: { owner: true } });
      if (!game || game.deletedAt || !["READY", "DELIVERED"].includes(game.status) || !game.configJson || sha(game.configJson) !== notice.configSha256) { await finish("cancelled"); continue; }
      if (notice.kind === "ready") {
        const link = notice.shareLinkId ? await c.db.shareLink.findUnique({ where: { id: notice.shareLinkId } }) : null;
        if (!link || link.gameId !== game.id || link.kind !== "PLAYER" || !link.active || link.revokedAt
          || (link.expiresAt && link.expiresAt.getTime() <= Date.now()) || link.tokenHash !== notice.shareTokenSha256
          || hashToken(tokenForLink(c, link)) !== notice.shareTokenSha256) {
          // Do not rewrite an already attempted body under its idempotency key.
          // The owner's explicit resend can issue a fresh current-link email.
          await finish("cancelled", { error: "player link revoked, expired or changed" }); continue;
        }
      }
      if (notice.attempts >= MAX_ATTEMPTS || (notice.firstAttemptAt !== null && Date.now() - notice.firstAttemptAt >= RETRY_WINDOW_MS)) {
        const recorded = await finish("unknown");
        // The game is playable at READY, but the parent was never told: a person must know (review P1-7).
        if (recorded && notice.kind === "ready") await import("./admin-alert.service").then(m => m.sendAdminAlert(c, { gameId: game.id, kind: "ready-mail-failed" })).catch(() => undefined);
        continue;
      }
      const blob = await c.db.fileBlob.findUnique({ where: { key: notice.key } });
      if (!blob || sha(Buffer.from(blob.data)) !== notice.payloadSha256) { await finish("cancelled", { error: "notification payload unavailable or changed" }); continue; }
      const mail: EmailMessage = JSON.parse(Buffer.from(blob.data).toString());
      const authorized = notice.kind === "concerns" ? alertRecipients(c).includes(mail.to.toLowerCase())
        : (notice.viaFallback ? c.emailFallbackTo : game.owner?.email)?.toLowerCase() === mail.to.toLowerCase();
      if (!authorized || sha(mail.to.toLowerCase()) !== notice.recipientSha256 || mail.idempotencyKey !== event.id) { await finish("cancelled", { error: "recipient authorization changed" }); continue; }
      if (!canDispatch()) break;
      const now = Date.now();
      const sending = { ...notice, state: "sending" as const, attempts: notice.attempts + 1, firstAttemptAt: notice.firstAttemptAt ?? now, leaseUntil: now + LEASE_MS };
      const claim = await saveNotice({ where: { ...pending, metaJson: event.metaJson }, data: { metaJson: JSON.stringify(sending) } }, deadlineAt);
      if (claim.count !== 1) continue;
      // Restore this exact claim when authority changed or a slow lookup
      // exhausted the dispatch window. No attempt or new mail key was used.
      const unclaim = () => saveNotice({ where: { ...pending, metaJson: JSON.stringify(sending) },
        data: { metaJson: event.metaJson } });
      if (!canDispatch()) { await unclaim(); break; }
      if (notice.kind === "ready") {
        let allowed: boolean;
        try {
          allowed = await image26PublicationAllowed(c, c.db, game.id, { kind: "ready-mail", ownerId: game.ownerId,
            recipient: mail.to, viaFallback: notice.viaFallback, configJson: game.configJson });
        } catch (error) { await unclaim(); throw error; }
        if (!allowed) {
          await unclaim(); outcome.failed++;
          // production-hold/v1: a refusal releases and retries silently; a production world counts it (QA: no read, no write).
          await (await import("./generation/production-holds")).noteProductionReadyMailRefusal(c, game.id);
          continue;
        }
        if (!canDispatch() || Date.now() >= sending.leaseUntil) { await unclaim(); break; }
      }
      notice = sending;
      try {
        const receipt = await c.email.send(mail, { deadlineAt: deadlineAt - 3_000 });
        if (typeof receipt?.id !== "string" || !receipt.id.trim()) throw Error("Missing delivery acknowledgement");
        const saved = await withTransactionRetry(c.db, async tx => {
          const recorded = await tx.auditLog.updateMany({ where: { ...pending, metaJson: JSON.stringify(sending) }, data: {
            action: "local-patch:notification-sent", metaJson: JSON.stringify({ ...notice, state: "sent", providerId: receipt.id, leaseUntil: 0 }),
          } });
          if (recorded.count !== 1) return false;
          if (notice.kind === "ready" && !notice.viaFallback) await tx.game.updateMany({ where: { id: game.id, status: "READY", deletedAt: null, configJson: game.configJson }, data: { status: "DELIVERED", deliveredAt: new Date() } });
          return true;
        });
        // A late acknowledgement cannot release or claim another sender's
        // lease. It counts only when this transaction persisted its receipt.
        if (saved) outcome.sent++;
        else outcome.failed++;
      } catch (err) {
        // A timeout can mean that the provider sent it. Same key+body is safe
        // inside its retention window; outside it the event needs reconciliation.
        const failed = { ...notice, state: "failed" as const, nextAttemptAt: Date.now() + 60_000, leaseUntil: 0,
          error: "email-delivery-unconfirmed" };
        await saveNotice({ where: { ...pending, metaJson: JSON.stringify(sending) }, data: { metaJson: JSON.stringify(failed) } });
        outcome.failed++;
      }
    } catch (err) {
      console.error(`[local-patch notification] ${event.id}:`, err instanceof Error ? err.message : String(err));
      outcome.failed++;
    }
  }
  return outcome;
}
