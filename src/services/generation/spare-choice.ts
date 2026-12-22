import type { Prisma } from "@prisma/client";
import { playerArtReviewOf } from "./identity-source-release";
import { z } from "zod";
import { canChooseSpare, DISTINCT_SPARE_PAIR, sameSparePair, spareCapacity, spareFailure, spareFailureSchema } from "../../domain/generation/spare-choice";
import { chooseSpareRoute } from "../../domain/generation/planner/decide";
import { auditWorldBudget } from "../../domain/generation/world-budget";
import { isQaPlacementSet, registeredSpares } from "../../../content/detectives/spare-release";
import { cropOf } from "../../domain/scene/local-patch-hides";
import { sourcePlacementCanonical as canonical, sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import type { SpareRelease } from "../../domain/scene/spare-placement";
import type { LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { PrismaWorldBudgetStore } from "../../infra/db/prisma-world-budget-store";

export const SPARE_FIRST = "local-patch:spare-first/v1", SPARE_CHOICE = "local-patch:spare-choice/v1";
const actionId = (gameId: string, action: string, release: SpareRelease) =>
  "aud_spare_" + hash([gameId, action, release.sha256, release.profile.hideId]);
type Reader = Pick<Prisma.TransactionClient, "auditLog">;
type Row = { id:string; status:string; attempts:number; judgeJson:string|null };
const choiceSchema = z.object({ first: spareFailureSchema, second: spareFailureSchema, requestKey: z.string(),
  placementId: z.string(), gameId: z.string(), releaseSha256: z.string(), choiceSha256: z.string(),
  pairPolicy: z.literal(DISTINCT_SPARE_PAIR).optional() }).strict();
export type SpareChoice = z.infer<typeof choiceSchema>;

async function immutable(tx: Reader, gameId: string, action: string, release: SpareRelease, value: unknown) {
  const id = actionId(gameId, action, release), metaJson = canonical(value);
  const row = await tx.auditLog.upsert({ where: { id }, update: {}, create: {
    id, actorType:"SYSTEM", action, entityType:"Game", entityId:gameId, metaJson } });
  if (row.metaJson !== metaJson || row.entityId !== gameId || row.action !== action ||
    row.actorType !== "SYSTEM" || row.actorId !== null || row.entityType !== "Game") throw Error("SPARE: conflicting decision");
}
async function read(db: Reader, gameId: string, action: string, release: SpareRelease) {
  const row = await db.auditLog.findUnique({ where:{ id:actionId(gameId, action, release) } });
  if (!row) return null;
  if (row.actorType !== "SYSTEM" || row.actorId !== null || row.entityType !== "Game" || row.entityId !== gameId
    || row.action !== action || !row.metaJson) throw Error("SPARE: foreign decision");
  const data: unknown = JSON.parse(row.metaJson);
  if (canonical(data) !== row.metaJson || !data) throw Error("SPARE: noncanonical decision");
  return data;
}
const replacementKey = ({profile:p}: SpareRelease) => [p.hideId,p.replacement.pose,"render",3].join(":");

// Called inside the attempt-2 CAS. Only the refusal actually superseded by
// that paint can count. Never search past reviews for a convenient pair.
export async function rememberFirstRefusal(tx: Reader, gameId: string, release: SpareRelease,
  row: Row, hide: LocalPatchHide) {
  const first = spareFailure(row, gameId, hide.id, hide.pose);
  if (first?.attempt === 1 && hide.id === release.profile.hideId) await immutable(tx,gameId,SPARE_FIRST,release,first);
}

export async function readSpareChoice(db: Reader, gameId: string, release: SpareRelease): Promise<SpareChoice | null> {
  const saved = await read(db,gameId,SPARE_CHOICE,release);
  if (!saved) return null;
  const choice = choiceSchema.parse(saved);
  const { choiceSha256, ...body } = choice, { first, second } = body;
  if (choiceSha256 !== hash(body) || body.gameId !== gameId || body.placementId !== release.profile.placementId
    || first.hideId !== release.profile.hideId || !sameSparePair(first,second,body.pairPolicy)
    || body.pairPolicy && !await playerArtReviewOf(db, gameId)
    || body.releaseSha256 !== release.sha256 || hash(release.profile) !== release.sha256
    || body.requestKey !== replacementKey(release) || hash(first) !== hash(await read(db,gameId,SPARE_FIRST,release)))
    throw Error("SPARE: invalid immutable choice");
  return choice;
}

// The ordinary board review already owns the game and worker lease fences.
// Commit the decision together with the second FAILED write, before any
// reservation. No fourth key, cap change, new review entitlement or free pass.
export async function chooseAfterReview(tx: Prisma.TransactionClient, gameId: string, release: SpareRelease,
  row: Row, hide: LocalPatchHide) {
  if (row.attempts !== 2 || hide.id !== release.profile.hideId) return;
  const second = spareFailure(row,gameId,hide.id,hide.pose);
  if (!second) return;
  const raw = await read(tx,gameId,SPARE_FIRST,release);
  if (!raw) return;
  const first = spareFailureSchema.parse(raw);
  const { singleMediumReviewPolicyOf } = await import("./single-medium-policy");
  const { detectiveFamilyV2Of } = await import("./source-family-scope");
  const { image26EnrollmentOf } = await import("./image26-enrollment");
  const family = await detectiveFamilyV2Of(tx,gameId);
  const pin = await image26EnrollmentOf(tx,gameId);
  const digest = family.sparePlacementSha256;
  const ledger = await PrismaWorldBudgetStore.forReadOnlyTransaction(tx).read(gameId + ":board-wizard");
  const policy = await singleMediumReviewPolicyOf(tx,gameId);
  if (!ledger || !digest || policy?.identitySha256 !== second.identitySha256 || policy.worldCapMicroUsd !== 6_000_000 ||
      policy.sceneVersion !== 13 || policy.worldId !== ledger.snapshot.worldId) return;
  const { countIsolated } = await import("./isolated-failures");
  const counted = await countIsolated(tx, ledger.snapshot,
    { hideId: hide.id, variantId: row.id, imageSha256: second.imageSha256 });
  const room = auditWorldBudget(ledger.snapshot, policy.worldCapMicroUsd, counted);
  const { profile } = release;
  const pairPolicy = await playerArtReviewOf(tx, gameId) ? DISTINCT_SPARE_PAIR : undefined;
  if (!chooseSpareRoute({
    enabled: isQaPlacementSet(digest) && family.worldSlug === "journey",
    authorized: pin?.world === "journey" && pin.level === "detectives" && pin.version === 13 &&
      spareCapacity(room) &&
      registeredSpares(digest).some(entry => entry.sha256 === release.sha256 && entry.sha256 === hash(profile)),
    refused: new Set([first.imageSha256,second.imageSha256]).size,
    differentGeometry: hash(cropOf(hide)) === hash(profile.originalCrop) &&
      (hide.left !== profile.replacement.left || hide.top !== profile.replacement.top),
    compatible: hide.targetId === profile.targetId && canChooseSpare(first,second,ledger.snapshot.requests,pairPolicy),
    alreadySelected: !!await readSpareChoice(tx,gameId,release),
    approved: row.status !== "FAILED",
  })) return;
  const body = { gameId, releaseSha256:release.sha256, placementId:release.profile.placementId,
    first, second, requestKey:replacementKey(release), ...(pairPolicy ? { pairPolicy } : {}) };
  await immutable(tx,gameId,SPARE_CHOICE,release,{ ...body, choiceSha256:hash(body) });
}
