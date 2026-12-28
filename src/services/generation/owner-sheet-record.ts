import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { SOFT_IDENTITY_MAX_SHEETS } from "../../domain/generation/identity-sheet-decision";
import { OWNER_SHEET_CONCERNS, OWNER_SHEET_OPEN } from "../../domain/generation/owner-sheet-open";
import { sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";

export const OWNER_SHEET_ACTION = "local-patch:owner-sheet-choice/v1";
export const OWNER_SHEET_DECIDED = "local-patch:owner-sheet-choice-decided/v1";
type Reader = Pick<Prisma.TransactionClient, "auditLog">;
type Audit = Pick<Prisma.AuditLogGetPayload<{}>, "id" | "entityId" | "entityType" | "action" | "actorId" | "actorType" | "metaJson">;

const digest = z.string().regex(/^[a-f0-9]{64}$/), time = z.int().nonnegative();
const sheetNumber = z.int().min(1).max(SOFT_IDENTITY_MAX_SHEETS);
/** One question about the base character: every sheet painted so far, and what its owner answered. */
export const ownerSheetSchema = z.strictObject({
  policy: z.literal(OWNER_SHEET_OPEN), gameId: z.string().min(1), childId: z.string().min(1),
  sheets: z.array(z.strictObject({ identityAssetId: z.string().min(1), avatarAssetId: z.string().min(1) })).min(1).max(SOFT_IDENTITY_MAX_SHEETS),
  candidates: z.array(z.strictObject({ attempt: sheetNumber, sheetSha256: digest, reviewFingerprint: digest, reason: z.enum(OWNER_SHEET_CONCERNS) })),
  mayRetry: z.boolean(), costMicroUsd: z.int().positive(), recipientSha256: digest, issuedAt: time,
  noticeAt: time.optional(), noticeCount: z.int().positive().optional(),
  decision: z.strictObject({ action: z.union([sheetNumber, z.literal("retry"), z.literal("stop")]), at: time }).optional(),
}).refine(r => r.candidates.every((c, index) => c.attempt <= r.sheets.length && (index === 0 || r.candidates[index - 1]!.attempt < c.attempt)) &&
  (!r.decision || r.decision.action === "stop" || (r.decision.action === "retry" ? r.mayRetry : r.candidates.some(c => c.attempt === r.decision!.action))));
export type OwnerSheetChoice = z.infer<typeof ownerSheetSchema>;
export type OwnerSheetAction = NonNullable<OwnerSheetChoice["decision"]>["action"];

/** Another sheet is another question, so an old link can only show what was answered then. */
export const ownerSheetId = (choice: { gameId: string; sheets: readonly { identityAssetId: string }[] }) =>
  "aud_owner_sheet_" + hash([choice.gameId, choice.sheets.map(sheet => sheet.identityAssetId)]);

export function parseOwnerSheetAudit(row: Audit) {
  if (![OWNER_SHEET_ACTION, OWNER_SHEET_DECIDED].includes(row.action) || row.entityType !== "Game" || row.actorType !== "SYSTEM" ||
      row.actorId !== null || !row.metaJson) return null;
  try {
    const choice = ownerSheetSchema.parse(JSON.parse(row.metaJson));
    return row.entityId === choice.gameId && row.id === ownerSheetId(choice) && (row.action === OWNER_SHEET_DECIDED) === !!choice.decision
      ? { choice, metaJson: row.metaJson } : null;
  } catch { return null; }
}

export async function ownerSheetRecord(db: Reader, id: string) {
  const row = await db.auditLog.findUnique({ where: { id } });
  return row ? parseOwnerSheetAudit(row) : null;
}

/** One press of "one more try" names one sheet: the next after exactly these, painted in this order for this child. */
export async function ownerSheetGranted(db: Reader, input: { gameId: string; childId: string; sheets: readonly string[]; attempt: number }) {
  if (input.sheets.length !== input.attempt - 1) return false;
  const id = ownerSheetId({ gameId: input.gameId, sheets: input.sheets.map(identityAssetId => ({ identityAssetId })) });
  const choice = (await ownerSheetRecord(db, id))?.choice;
  return choice?.childId === input.childId && choice.decision?.action === "retry";
}

/** An approved doubt stands only with the recorded answer about these exact pixels and this exact review. */
export async function ownerSheetApproved(db: Reader, receipt: { identityAssetId: string; sheetSha256: string; fingerprint: string; ownerSheet?: { choiceId: string } }) {
  const choice = receipt.ownerSheet && (await ownerSheetRecord(db, receipt.ownerSheet.choiceId))?.choice;
  const action = choice?.decision?.action;
  if (!choice || typeof action !== "number") return false;
  const offered = choice.candidates.find(candidate => candidate.attempt === action);
  return choice.sheets[action - 1]!.identityAssetId === receipt.identityAssetId &&
    offered?.sheetSha256 === receipt.sheetSha256 && offered.reviewFingerprint === receipt.fingerprint;
}

/** A game whose base character waits for its owner. Only the question about its current sheet counts. */
export async function ownerSheetWaitActive(db: Pick<Prisma.TransactionClient, "auditLog" | "game">, gameId: string) {
  const rows = await db.auditLog.findMany({ where: { entityType: "Game", entityId: gameId, action: OWNER_SHEET_ACTION } });
  if (!rows.length) return false;
  const game = await db.game.findUnique({ where: { id: gameId }, select: { status: true, childProfile: { select: { identityAssetId: true } } } });
  return game?.status === "AVATAR_GENERATING" && rows.some(row =>
    parseOwnerSheetAudit(row)?.choice.sheets.at(-1)!.identityAssetId === game.childProfile?.identityAssetId);
}
