import sharp from "sharp";
import { z } from "zod";
import type { Container } from "../container";
import { ownerArtBlockedEmail, ownerArtChoiceEmail } from "../email/owner-art-choice";
import { sceneBySlug } from "../scene-catalog.service";
import { ownerArtGame, ownerArtSettings, shotFor, verifiedOwnerArtCandidate } from "./owner-art-choice";
import { OWNER_ART_ACTION, OWNER_ART_LIFETIME_MS, ownerArtCheckpoint, ownerArtId, ownerArtIsPending, ownerArtMayRetry, ownerArtNoticeDue, ownerArtRecord, ownerArtToken,
  parseOwnerArtAudit, updateOwnerArtRequest, type OwnerArtAction, type OwnerArtChoice } from "./owner-art-choice-record";
import { deliverOwnerSheetChoices } from "./owner-sheet-choice";
import type { OwnerArtShot } from "./player-art-final-receipt";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { readShippedBoardArt } from "./local-patch-hide";

const rectSchema = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1),
  w: z.number().positive().max(1), h: z.number().positive().max(1) }).strict();

async function preview(board: Buffer, image: Buffer, shot: OwnerArtShot) {
  const rect = rectSchema.parse(JSON.parse(shot.rectJson));
  const { width, height } = await sharp(board).metadata();
  const left = Math.round(rect.x * width), top = Math.round(rect.y * height);
  const patchWidth = Math.round(rect.w * width), patchHeight = Math.round(rect.h * height);
  if (!patchWidth || !patchHeight || left + patchWidth > width || top + patchHeight > height)
    throw Error("Owner art crop is outside the authored board");
  const patch = await sharp(image).resize(patchWidth, patchHeight, { fit: "fill" }).png().toBuffer();
  const context = await sharp(board).composite([{ input: patch, left, top }]).png().toBuffer();
  const [smallBoard, close] = await Promise.all([
    sharp(context).resize(580, 330, { fit: "inside" }).png().toBuffer({ resolveWithObject: true }),
    sharp(image).resize(448, 448, { fit: "inside" }).png().toBuffer({ resolveWithObject: true }),
  ]);
  const canvasWidth = Math.max(smallBoard.info.width, close.info.width);
  return sharp({ create: { width: canvasWidth, height: smallBoard.info.height + 12 + close.info.height,
    channels: 3, background: "#FBF6EC" } }).composite([
    { input: smallBoard.data, left: Math.floor((canvasWidth - smallBoard.info.width) / 2), top: 0 },
    { input: close.data, left: Math.floor((canvasWidth - close.info.width) / 2), top: smallBoard.info.height + 12 },
  ]).png().toBuffer();
}

const noticeLink = (origin: string, choice: OwnerArtChoice, action: OwnerArtAction, secret: string) => {
  const url = new URL("/api/ops/art-choice", origin);
  url.searchParams.set("token", ownerArtToken(choice, action, secret));
  return url.toString();
};

/** One durable request per hide with at most one email per capability period.
 * A selectable request can renew. A request with only Stop expires. */
export async function deliverOwnerArtChoices(c: Container, options: { gameId?: string; deadlineAt: number }) {
  const config = ownerArtSettings(c);
  if (!config || !c.email) return;
  const candidates = await c.db.auditLog.findMany({ where: {
    action: OWNER_ART_ACTION, entityType: "Game", ...(options.gameId ? { entityId: options.gameId } : {}),
  }, orderBy: { id: "asc" } });
  let failed = 0;
  for (const audit of candidates) {
    if (Date.now() + 3_000 >= options.deadlineAt) break;
    try {
      let record = parseOwnerArtAudit(audit);
      if (!record || !ownerArtIsPending(record.choice) || record.choice.recipientSha256 !== config.recipientSha256) continue;
      let choice = record.choice;
      const now = Date.now();
      if (choice.open ? !ownerArtNoticeDue(choice, now) : choice.noticeAt !== undefined && (!choice.candidates.length || now < choice.issuedAt + OWNER_ART_LIFETIME_MS)) continue;
      if (!choice.open && now >= choice.issuedAt + OWNER_ART_LIFETIME_MS) {
        const renewed = { ...choice, issuedAt: now, noticeAt: undefined };
        if (!await updateOwnerArtRequest(c.db, record.metaJson, renewed)) continue;
        choice = renewed;
        record = await ownerArtRecord(c.db, audit.id);
        if (!record || record.choice.decision || record.choice.issuedAt !== now) continue;
      }
      const game = await ownerArtGame(c, c.db, choice);
      if (!game) continue;
      const row = await c.db.targetVariantAsset.findUnique({ where: { id: choice.variantId }, include: {
        targetInstance: { include: { gameScene: true } },
      } });
      if (!row || ownerArtCheckpoint(row) !== choice.stoppedShotSha256 ||
          row.targetInstance.gameScene.gameId !== game.id || row.targetInstance.gameScene.sceneVersion !== choice.sceneVersion) continue;
      const scene = sceneBySlug(row.targetInstance.gameScene.sceneSlug, choice.sceneVersion);
      const locale = game.locale === "he" ? "he" : "en";
      const base = { to: config.to, locale, gameId: game.id, boardTitle: scene.name[locale] } as const;
      const board = choice.candidates.length
        ? await readShippedBoardArt("public" + scene.art.base, scene.art.sha256 ?? "").catch(() => null) : null;
      const pictures = [];
      for (const candidate of choice.candidates) {
        const shot = await shotFor(c.db, choice, candidate.attempt);
        if (!shot || hash(shot) !== candidate.shotSha256) continue;
        const verified = await verifiedOwnerArtCandidate(c.db, choice, game, shot, choice.spareChoiceSha256, !!choice.open);
        if (!verified || verified.candidate.assetId !== candidate.assetId ||
            verified.candidate.imageSha256 !== candidate.imageSha256 || verified.candidate.geometrySha256 !== candidate.geometrySha256) continue;
        const image = board ? await preview(board, verified.bytes, shot).catch(() => verified.bytes) : verified.bytes;
        pictures.push({ attempt: candidate.attempt, image, mediaType: "image/png" as const,
          reason: candidate.reason, link: noticeLink(c.appUrl, choice, candidate.attempt, config.secret) });
      }
      const latest = await ownerArtRecord(c.db, audit.id);
      if (!latest || latest.metaJson !== record.metaJson || latest.choice.decision ||
          !await ownerArtGame(c, c.db, choice) || Date.now() + 1_000 >= options.deadlineAt) continue;
      const stopLink = noticeLink(c.appUrl, choice, "stop", config.secret);
      const retry = ownerArtMayRetry(choice) ? { retryLink: noticeLink(c.appUrl, choice, "retry", config.secret) } : {};
      const message = pictures.length ? ownerArtChoiceEmail({ ...base, candidates: pictures, ...retry, stopLink })
        : ownerArtBlockedEmail({ ...base, ...retry, stopLink });
      // Same logical request and capability period, including transport retries.
      const idempotencyKey = "findme-owner-art-" + hash([ownerArtId(choice), choice.issuedAt,
        ...(choice.open ? [choice.stoppedShotSha256, choice.noticeCount ?? 0] : [])]);
      await c.email.send({ ...message, idempotencyKey }, { deadlineAt: options.deadlineAt });
      await updateOwnerArtRequest(c.db, record.metaJson, { ...choice, noticeAt: Date.now(),
        ...(choice.open ? { noticeCount: (choice.noticeCount ?? 0) + 1 } : {}) });
    } catch { failed++; }
  }
  await deliverOwnerSheetChoices(c, options).catch(() => { failed++; });
  if (failed) throw Error("One or more owner art notices could not be delivered");
}
