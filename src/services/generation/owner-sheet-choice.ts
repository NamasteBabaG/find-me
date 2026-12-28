import type { Prisma } from "@prisma/client";
import sharp from "sharp";
import { getDict } from "../../i18n";
import { ownerSheetFixes, assessOwnerSheet, OWNER_SHEET_OPEN } from "../../domain/generation/owner-sheet-open";
import { IDENTITY26_LIMIT } from "../../domain/generation/identity-recovery26";
import { SOFT_IDENTITY_MAX_SHEETS } from "../../domain/generation/identity-sheet-decision";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { productionPaidOrder } from "../../domain/spend-policy";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { hmacSign, hmacVerify, newId } from "../../lib/ids";
import type { Container } from "../container";
import { ownerArtBlockedEmail, ownerArtChoiceEmail } from "../email/owner-art-choice";
import { boardWizardBudgetOf, boardWizardWorldId } from "./board-conditioned-wizard";
import { IDENTITY_GATE_ACTION, IDENTITY_SELECTION_POLICY, identityGateReceiptOf, identityGateReceiptSchema, identityReceiptReadyForPublication,
  identityReviewReserveMicroUsd } from "./board-wizard-identity-gate";
import { queueBoardWizardIdentityCapacity, withBoardWizardIdentityClaim, type BoardWizardIdentityClaim } from "./board-wizard-identity-lifecycle";
import { sha256Bytes } from "./fixed-sprite";
import { image26EnrollmentOf } from "./image26-enrollment";
import { image26Runtime, productionAuthorityLive } from "./image26-financial";
import { qaTrialStopped } from "./qa-trial-stop";
import { ownerArtSettings, type OwnerArtPickView } from "./owner-art-choice";
import { ownerArtNoticeDue } from "./owner-art-choice-record";
import { OWNER_SHEET_ACTION, OWNER_SHEET_DECIDED, ownerSheetId, ownerSheetRecord, parseOwnerSheetAudit, ownerSheetSchema,
  type OwnerSheetAction, type OwnerSheetChoice } from "./owner-sheet-record";

type Db = Prisma.TransactionClient;
type Sheet = { identityAssetId: string; avatarAssetId: string };
/** A waiting game looks again this often even if nobody answers. Looking buys nothing. */
const OWNER_SHEET_CHECK_MS = 6 * 60 * 60_000;
const SHEET_RESERVE_MICRO_USD = 500_000;

const bound = (choice: OwnerSheetChoice, action: OwnerSheetAction) => {
  const selected = choice.candidates.find(candidate => candidate.attempt === action);
  if (!selected && action !== "stop" && !(action === "retry" && choice.mayRetry)) return null;
  return hash([choice.recipientSha256, choice.issuedAt, choice.sheets, selected ?? null, action]);
};
const signed = (id: string, action: OwnerSheetAction, binding: string) => JSON.stringify([OWNER_SHEET_ACTION, id, action, binding]);

export function ownerSheetToken(choice: OwnerSheetChoice, action: OwnerSheetAction, secret: string) {
  const id = ownerSheetId(choice), binding = bound(choice, action);
  if (!binding) throw Error("Invalid owner sheet action");
  return [id, action, binding, hmacSign(signed(id, action, binding), secret)].join(".");
}

export function parseOwnerSheetToken(token: string) {
  const match = /^(aud_owner_sheet_[a-f0-9]{64})\.([1-6]|retry|stop)\.([a-f0-9]{64})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  return { id: match[1]!, action: (match[2] === "retry" || match[2] === "stop" ? match[2] : Number(match[2])) as OwnerSheetAction,
    binding: match[3]!, mac: match[4]! };
}

/** The paid, live game whose last painted base character is still the one its owner was asked about. */
async function waitingGame(c: Container, db: Db, choice: Pick<OwnerSheetChoice, "gameId" | "childId" | "sheets">) {
  const game = await db.game.findUnique({ where: { id: choice.gameId }, include: { childProfile: true,
    scenes: { select: { sceneVersion: true } }, orders: { include: { events: true } } } });
  const child = game?.childProfile;
  if (!game?.ownerId || game.styleVersion !== "local-patch-world-v1" || game.status !== "AVATAR_GENERATING" || !game.paidAt || game.deletedAt ||
      game.readyAt || game.configJson || !child || child.id !== choice.childId || child.deletedAt || child.ownerId !== game.ownerId ||
      !child.originalPhotoAssetId || child.identityAssetId !== choice.sheets.at(-1)!.identityAssetId) return null;
  const enrollment = await image26EnrollmentOf(db, game.id);
  if (!enrollment || !game.scenes.length || game.scenes.some(scene => scene.sceneVersion !== enrollment.version)) return null;
  if (enrollment.authority.kind === "production"
    ? !productionAuthorityLive(enrollment, image26Runtime(c)) || !productionPaidOrder(game.orders, game.ownerId)
    : await qaTrialStopped(db, enrollment.trial, game.id)) return null;
  return { ...game, ownerId: game.ownerId, child, version: enrollment.version };
}

/** The drawn sheet and its own paid review, read again for every offer and once more at the decision. */
async function reviewedSheet(db: Db, ownerId: string, photoAssetId: string, sheet: Sheet) {
  const receipt = await identityGateReceiptOf(db, sheet.identityAssetId);
  if (!receipt?.soft || receipt.provenance.photoAssetId !== photoAssetId) return null;
  const { approvable, concern } = assessOwnerSheet(receipt.soft.decision);
  const asset = approvable ? await db.asset.findUnique({ where: { id: sheet.identityAssetId } }) : null;
  if (!asset || asset.ownerId !== ownerId || asset.type !== "IDENTITY_SHEET" || asset.visibility !== "PRIVATE" || asset.status !== "READY" || asset.deletedAt) return null;
  const blob = await db.fileBlob.findUnique({ where: { key: asset.storagePath }, select: { data: true } });
  const bytes = blob && Buffer.from(blob.data);
  return bytes && sha256Bytes(bytes) === receipt.sheetSha256 ? { receipt, concern, bytes } : null;
}

/** Called when the review has stopped without an approval. The game waits for its owner instead of ending:
 * null means the old hold applies, "waiting" that the question stands, and fixes that one more sheet was bought. */
export async function askOwnerAboutSheet(c: Container, claim: BoardWizardIdentityClaim, sheets: readonly Sheet[], nextAttempt: number):
    Promise<"waiting" | { fixes: readonly string[] } | null> {
  const config = ownerArtSettings(c), last = sheets.at(-1);
  if (!config?.open || !last) return null;
  const scope = { gameId: claim.gameId, childId: claim.childId, sheets: [...sheets] };
  const saved = (await ownerSheetRecord(c.db, ownerSheetId(scope)))?.choice;
  if (saved?.decision?.action === "stop") return null;
  const latest = await identityGateReceiptOf(c.db, last.identityAssetId);
  if (!latest?.soft) return null;
  if (saved?.decision?.action === "retry") return { fixes: ownerSheetFixes(latest.outcome?.rawContent, latest.soft.policy, latest.provenance.style.render) };
  let request = saved;
  if (!request) {
    const game = await waitingGame(c, c.db, scope);
    if (!game) return null;
    const candidates = [];
    for (const [index, sheet] of sheets.entries()) {
      const reviewed = await reviewedSheet(c.db, game.ownerId, game.child.originalPhotoAssetId!, sheet);
      if (reviewed) candidates.push({ attempt: index + 1, sheetSha256: reviewed.receipt.sheetSha256,
        reviewFingerprint: reviewed.receipt.fingerprint, reason: reviewed.concern });
    }
    request = ownerSheetSchema.parse({ ...scope, policy: OWNER_SHEET_OPEN, issuedAt: Date.now(), recipientSha256: config.recipientSha256, candidates,
      mayRetry: nextAttempt <= IDENTITY26_LIMIT && sheets.length < SOFT_IDENTITY_MAX_SHEETS,
      costMicroUsd: SHEET_RESERVE_MICRO_USD + identityReviewReserveMicroUsd(latest.provenance, game.version) });
  }
  const stored = request;
  await withBoardWizardIdentityClaim(c, claim, async tx => {
    const id = ownerSheetId(stored);
    await tx.auditLog.upsert({ where: { id }, update: {}, create: { id, action: OWNER_SHEET_ACTION, actorType: "SYSTEM",
      entityType: "Game", entityId: claim.gameId, metaJson: JSON.stringify(stored) } });
    await queueBoardWizardIdentityCapacity(tx, claim, Date.now() + OWNER_SHEET_CHECK_MS);
  });
  await deliverOwnerSheetChoices(c, { gameId: claim.gameId, deadlineAt: Date.now() + 10_000 })
    .catch(() => console.warn("[owner-sheet-choice] first notice will be retried"));
  return "waiting";
}

const noticeLink = (origin: string, choice: OwnerSheetChoice, action: OwnerSheetAction, secret: string) => {
  const url = new URL("/api/ops/art-choice", origin);
  url.searchParams.set("token", ownerSheetToken(choice, action, secret));
  return url.toString();
};

/** The same mail, reminders and confirmation screen as a doubted hide, for the character every drawing starts from. */
export async function deliverOwnerSheetChoices(c: Container, options: { gameId?: string; deadlineAt: number }) {
  const config = ownerArtSettings(c);
  if (!config?.open || !c.email) return;
  const rows = await c.db.auditLog.findMany({ where: { action: OWNER_SHEET_ACTION, entityType: "Game",
    ...(options.gameId ? { entityId: options.gameId } : {}) }, orderBy: { id: "asc" } });
  let failed = 0;
  for (const row of rows) {
    if (Date.now() + 3_000 >= options.deadlineAt) break;
    try {
      const record = parseOwnerSheetAudit(row), choice = record?.choice;
      if (!choice || choice.decision || choice.recipientSha256 !== config.recipientSha256 || !ownerArtNoticeDue(choice, Date.now())) continue;
      const game = await waitingGame(c, c.db, choice);
      if (!game) continue;
      const locale = game.locale === "he" ? "he" : "en";
      const pictures = [];
      for (const candidate of choice.candidates) {
        const reviewed = await reviewedSheet(c.db, game.ownerId, game.child.originalPhotoAssetId!, choice.sheets[candidate.attempt - 1]!);
        if (reviewed?.receipt.sheetSha256 !== candidate.sheetSha256) continue;
        pictures.push({ attempt: candidate.attempt, reason: candidate.reason, mediaType: "image/png" as const,
          image: await sharp(reviewed.bytes).resize(944, 944, { fit: "inside", withoutEnlargement: true }).png().toBuffer(),
          link: noticeLink(c.appUrl, choice, candidate.attempt, config.secret) });
      }
      const base = { to: config.to, locale, gameId: game.id, boardTitle: getDict(locale).email.ownerArtChoice.sheet.name, sheet: true } as const;
      const links = { stopLink: noticeLink(c.appUrl, choice, "stop", config.secret),
        ...(choice.mayRetry ? { retryLink: noticeLink(c.appUrl, choice, "retry", config.secret) } : {}) };
      const message = pictures.length ? ownerArtChoiceEmail({ ...base, ...links, candidates: pictures }) : ownerArtBlockedEmail({ ...base, ...links });
      if ((await ownerSheetRecord(c.db, row.id))?.metaJson !== record.metaJson ||
          // Preparing pictures takes time. The game may have been deleted, refunded or answered meanwhile.
          !await waitingGame(c, c.db, choice) || Date.now() + 1_000 >= options.deadlineAt) continue;
      await c.email.send({ ...message, idempotencyKey: "findme-owner-sheet-" + hash([row.id, choice.noticeCount ?? 0]) }, { deadlineAt: options.deadlineAt });
      await c.db.auditLog.updateMany({ where: { id: row.id, action: OWNER_SHEET_ACTION, metaJson: record.metaJson },
        data: { metaJson: JSON.stringify(ownerSheetSchema.parse({ ...choice, noticeAt: Date.now(), noticeCount: (choice.noticeCount ?? 0) + 1 })) } });
    } catch { failed++; }
  }
  if (failed) throw Error("One or more owner sheet notices could not be delivered");
}

type SheetView = Omit<OwnerArtPickView, "action"> & { action: OwnerSheetAction; sheet: true };
function sheetView(choice: OwnerSheetChoice, action: OwnerSheetAction, locale: string): SheetView {
  const decided = choice.decision?.action;
  return { sheet: true, action, gameId: choice.gameId, locale: locale === "he" ? "he" : "en",
    state: decided === undefined ? "pending" : decided === "stop" ? "stopped" : decided === "retry" ? "retrying" : "approved",
    ...(action === "retry" ? { costMicroUsd: choice.costMicroUsd } : {}) };
}

async function authorized(c: Container, token: string) {
  const config = ownerArtSettings(c), parsed = parseOwnerSheetToken(token);
  if (!config?.open || !parsed || !hmacVerify(signed(parsed.id, parsed.action, parsed.binding), parsed.mac, config.secret)) return null;
  const record = await ownerSheetRecord(c.db, parsed.id);
  return record && record.choice.recipientSha256 === config.recipientSha256 && bound(record.choice, parsed.action) === parsed.binding
    ? { ...record, ...parsed } : null;
}

const retryFits = async (c: Container, choice: OwnerSheetChoice) =>
  (await boardWizardBudgetOf(c).audit(boardWizardWorldId(choice.gameId))).remainingMicroUsd >= choice.costMicroUsd;

export async function readOwnerSheetChoice(c: Container, token: string): Promise<SheetView | null> {
  const found = await authorized(c, token);
  if (!found) return null;
  const game = await c.db.game.findUnique({ where: { id: found.choice.gameId }, select: { locale: true, deletedAt: true } });
  if (!game || game.deletedAt) return null;
  const view = sheetView(found.choice, found.action, game.locale);
  if (view.state !== "pending") return view;
  if (!await waitingGame(c, c.db, found.choice)) return null;
  return found.action !== "retry" || await retryFits(c, found.choice) ? view : { ...view, state: "no-room" };
}

/** The first answer wins. An approval keeps the review's own words and records who overruled them. */
export async function decideOwnerSheetChoice(c: Container, token: string): Promise<SheetView | null> {
  const found = await authorized(c, token);
  if (!found) return null;
  const { id, action } = found;
  const room = action !== "retry" || await retryFits(c, found.choice);
  return withTransactionRetry(c.db, async tx => {
    const { gameId, childId } = found.choice;
    // Game, then job, then child: the order of deletion and of the identity claim.
    await tx.game.updateMany({ where: { id: gameId, deletedAt: null }, data: { styleVersion: "local-patch-world-v1" } });
    const record = await ownerSheetRecord(tx, id);
    const locale = (await tx.game.findUnique({ where: { id: gameId }, select: { locale: true } }))?.locale;
    if (!record || !locale) return null;
    const { choice } = record, view = sheetView(choice, action, locale);
    if (view.state !== "pending") return view;
    const game = await waitingGame(c, tx, choice);
    if (!game) return null;
    if (!room) return { ...view, state: "no-room" as const };
    const next = ownerSheetSchema.parse({ ...choice, decision: { action, at: Date.now() } });
    const decided = await tx.auditLog.updateMany({ where: { id, action: OWNER_SHEET_ACTION, metaJson: record.metaJson },
      data: { action: OWNER_SHEET_DECIDED, metaJson: JSON.stringify(next) } });
    const job = await tx.generationJob.findUnique({ where: { id: "job_" + gameId } });
    // A worker that is looking at this game right now finishes first; the page can be opened again.
    if (decided.count !== 1 || job?.status !== "QUEUED") throw Error("The base character is being checked right now");
    let stepsJson = job.stepsJson;
    if (typeof action === "number") {
      const sheet = choice.sheets[action - 1]!, offered = choice.candidates.find(candidate => candidate.attempt === action)!;
      const reviewed = await reviewedSheet(tx, game.ownerId, game.child.originalPhotoAssetId!, sheet);
      const steps = JSON.parse(stepsJson), saved = steps.identityBestOfTwo;
      if (!reviewed || reviewed.receipt.sheetSha256 !== offered.sheetSha256 || reviewed.receipt.fingerprint !== offered.reviewFingerprint ||
          JSON.stringify(saved?.soft?.sheets) !== JSON.stringify(choice.sheets) || saved.selected) throw Error("The base character changed");
      const receipt = identityGateReceiptSchema.parse({ ...reviewed.receipt, ownerSheet: { policy: OWNER_SHEET_OPEN, choiceId: id },
        automaticSelection: { policy: IDENTITY_SELECTION_POLICY, sourceFingerprint: reviewed.receipt.fingerprint,
          candidates: [sheet.identityAssetId], selectedIdentityAssetId: sheet.identityAssetId, reason: "owner-decision" } });
      if (!identityReceiptReadyForPublication(receipt, game.version)) throw Error("The base character cannot be used");
      await tx.auditLog.create({ data: { id: newId("aud"), actorType: "SYSTEM", action: IDENTITY_GATE_ACTION, entityType: "Asset",
        entityId: sheet.identityAssetId, createdAt: new Date(), metaJson: JSON.stringify(receipt) } });
      stepsJson = JSON.stringify({ ...steps, identityBestOfTwo: { ...saved, selected: sheet } });
    }
    const woken = await tx.generationJob.updateMany({ where: { id: job.id, status: "QUEUED", updatedAt: job.updatedAt },
      data: { stepsJson, nextEligibleAt: null, lastError: null } });
    if (woken.count !== 1) throw Error("The base character is being checked right now");
    if (typeof action === "number") await tx.childProfile.update({ where: { id: childId }, data: choice.sheets[action - 1]! });
    return { ...sheetView(next, action, locale), resumed: true };
  }, { timeout: 30_000 });
}
