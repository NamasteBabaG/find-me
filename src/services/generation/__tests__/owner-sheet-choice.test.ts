import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { IDENTITY_FEATURES, SHEET_CHECKS } from "../../../domain/generation/identity-sheet-decision";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import type { EmailMessage } from "../../../infra/email/types";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import type { Container } from "../../container";
import { observeStall, stallFields } from "../../generation-stall-observation";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { identityGateReceiptOf, identityReceiptReadyForPublication, validateIdentityGateBill } from "../board-wizard-identity-gate";
import { loadSubjectPhoto } from "../local-patch-subject-review";
import { ownerArtWaitActive } from "../owner-art-choice-record";
import { deliverOwnerArtChoices } from "../owner-art-notices";
import { decideOwnerSheetChoice, deliverOwnerSheetChoices, readOwnerSheetChoice } from "../owner-sheet-choice";
import { runGenerationPipeline } from "../pipeline";
import { qaTrialPurchasesOpen, qaTrialStopped } from "../qa-trial-stop";
import { scheduledGenerationGames } from "../queue";
import type { SubjectUpgradeReceipt } from "../subject-enrollment";
import { syntheticImage26Wire } from "./image26-complete-wire";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const hour = 60 * 60_000;

/** What the review says about one sheet: the child, a doubt about the glasses, or another child's face. */
type Verdict = "same" | "doubt" | "wrong-child";
const answer = (verdict: Verdict) => JSON.stringify({
  sourcePhoto: { visibility: "clear", note: "Synthetic routing only." },
  features: Object.fromEntries(IDENTITY_FEATURES.map(f => [f, { source: "synthetic " + f, sheet: "synthetic " + f,
    match: verdict === "doubt" && f === "glasses" || verdict === "wrong-child" && f === "faceShape" ? "different" : "same" }])),
  checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: "none", note: "synthetic " + k }])),
  fixes: verdict === "same" ? [] : ["Remove the glasses: the photograph shows none."], reason: "Synthetic routing only.",
});

/** One paid synthetic game at its first stage. `verdicts` answers each painted sheet in turn. */
async function sheetGame(setting: "off" | "v1" | "v2", verdicts: Verdict[]) {
  vi.useFakeTimers({ toFake: ["Date"] });
  state.face = true; state.review = "soft-v2"; state.ownerChoice = setting;
  const source = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
  const { gameId, claim } = await prepare(source, "journey", false);
  const wire = syntheticImage26Wire(12), prompts: string[] = [];
  let images = 0;
  vi.stubGlobal("fetch", (async (url, init) => {
    if (String(url).endsWith("/images/edits")) { images++; return wire.send(url, init); }
    if (!String(url).endsWith("/chat/completions") || init?.method !== "POST") throw Error("Unexpected provider operation");
    prompts.push(String(init.body));
    return Response.json({ model: "gpt-6.1-sol", usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: answer(verdicts[images - 1]!) } }] },
      { headers: { "x-request-id": `req_synthetic_owner_sheet_${gameId}_${prompts.length}` } });
  }) as typeof fetch);
  const send = vi.fn(async (_message: EmailMessage) => ({ id: "synthetic-owner-sheet-message" }));
  const ctx: Container = { ...c, appUrl: "https://wizard.invalid", email: { id: "resend", send }, alertEmails: ["ops@example.invalid"],
    avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) } as Container;
  const where = { id: claim.jobId };
  await db.game.update({ where: { id: gameId }, data: { status: "PAID", locale: "he" } });
  await db.generationJob.update({ where, data: { status: "QUEUED", attempts: 0, currentStep: null } });
  const job = () => db.generationJob.findUniqueOrThrow({ where });
  const game = () => db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
  const work = async () => {
    for (let turn = 0; turn < 8 && ["PAID", "AVATAR_GENERATING"].includes((await game()).status); turn++) {
      if (((await job()).nextEligibleAt?.getTime() ?? 0) > Date.now()) return;
      await runGenerationPipeline(ctx, gameId, { hardDeadlineAt: Date.now() + 290_000 });
    }
  };
  const notices = () => send.mock.calls.map(([message]) => message).filter(message => message.tag === "owner-art-choice");
  const link = (action: string) => {
    const tokens = [...notices().at(-1)!.text!.matchAll(/token=(\S+)/g)].map(match => decodeURIComponent(match[1]!));
    const token = tokens.find(value => value.split(".")[1] === action);
    if (!token) throw Error("The notice has no such action");
    return token;
  };
  const remind = () => deliverOwnerArtChoices(ctx, { gameId, deadlineAt: Date.now() + 60_000 });
  return { gameId, ctx, job, game, work, notices, link, remind, bought: () => images };
}

it("waits for its owner instead of ending, and goes on with the character they approve", async () => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt"]);
  await world.work();
  expect(world.bought()).toBe(4);
  expect(await world.game()).toMatchObject({ status: "AVATAR_GENERATING", lastError: null });
  expect(await ownerArtWaitActive(db, world.gameId, await world.job())).toBe(true);
  expect(world.notices()).toHaveLength(1);
  expect(world.notices()[0]).toMatchObject({ to: "ops@example.invalid" });
  expect(world.notices()[0]!.attachments).toHaveLength(4);
  expect(world.notices()[0]!.text).toContain("דמות הבסיס");
  expect(JSON.stringify(world.notices()[0])).not.toContain((await world.game()).childProfile!.displayName);

  // Nobody answers for a day: nothing is bought, nothing stops, and the owner hears again.
  vi.setSystemTime(Date.now() + 25 * hour);
  expect(await qaTrialPurchasesOpen(db, state.trial, world.gameId)).toBe(false);
  expect(await qaTrialStopped(db, state.trial, world.gameId)).toBe(false);
  expect(await observeStall(world.ctx, await db.game.findUniqueOrThrow({ where: { id: world.gameId }, select: stallFields }), Date.now())).toBeNull();
  await world.remind();
  await world.remind();
  expect(world.notices()).toHaveLength(2);
  await runGenerationPipeline(world.ctx, world.gameId, { hardDeadlineAt: Date.now() + 290_000 });
  expect(await ownerArtWaitActive(db, world.gameId, await world.job())).toBe(true);
  expect(world.bought()).toBe(4);

  const second = world.link("2");
  expect(await readOwnerSheetChoice(world.ctx, second)).toMatchObject({ state: "pending", sheet: true });
  const answers = [await decideOwnerSheetChoice(world.ctx, second), await decideOwnerSheetChoice(world.ctx, second)];
  expect(answers.map(view => [view?.state, !!view?.resumed])).toEqual([["approved", true], ["approved", false]]);
  expect(await decideOwnerSheetChoice(world.ctx, world.link("retry"))).toMatchObject({ state: "approved" });
  expect(await scheduledGenerationGames(world.ctx)).toContain(world.gameId);
  await world.work();
  const game = await world.game(), chosen = game.childProfile!.identityAssetId!;
  expect(game.status).toBe("TARGETS_GENERATING");
  expect(world.bought()).toBe(4);
  expect(await qaTrialPurchasesOpen(db, state.trial, world.gameId)).toBe(true);
  const receipt = await identityGateReceiptOf(db, chosen);
  // The review's own answer is kept as it was. Only the owner's decision lets the sheet through.
  expect(receipt).toMatchObject({ approved: false, soft: { attempt: 2 }, automaticSelection: { reason: "owner-decision" }, ownerSheet: { policy: "owner-sheet-open/v1" } });
  expect(identityReceiptReadyForPublication(receipt, 12)).toBe(true);
  await validateIdentityGateBill(boardWizardBudgetOf(world.ctx), world.gameId, receipt!);
  // Every later question about a drawing starts from this photograph and this character.
  const child = game.childProfile!, { photoAssetId, photoSha256 } = receipt!.provenance;
  const subject = { gameId: world.gameId, ownerId: child.ownerId, photoAssetId, photoSha256, ageYears: child.ageYears,
    identityAssetId: chosen, identitySha256: receipt!.sheetSha256 } as SubjectUpgradeReceipt;
  expect(await loadSubjectPhoto(world.ctx, { game: { id: world.gameId, ownerId: child.ownerId }, child }, subject)).toBeInstanceOf(Buffer);
}, 120_000);

it.each(["same", "doubt"] as const)("buys exactly one more character per press (%s)", async verdict => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt", verdict]);
  await world.work();
  vi.setSystemTime(Date.now() + 9 * hour);
  await world.remind();
  const retry = world.link("retry"), old = world.link("1");
  expect(await readOwnerSheetChoice(world.ctx, retry)).toMatchObject({ state: "pending", costMicroUsd: expect.any(Number) });
  const answers = [await decideOwnerSheetChoice(world.ctx, retry), await decideOwnerSheetChoice(world.ctx, retry)];
  expect(answers.map(view => [view?.state, !!view?.resumed])).toEqual([["retrying", true], ["retrying", false]]);
  expect(await qaTrialPurchasesOpen(db, state.trial, world.gameId)).toBe(true);
  await world.work();
  expect(world.bought()).toBe(5);
  expect(await boardWizardBudgetOf(world.ctx).audit(boardWizardWorldId(world.gameId))).toMatchObject({ held: false, pendingRequestKeys: [], unknownRequestKeys: [] });
  if (verdict === "same") {
    expect(await world.game()).toMatchObject({ status: "TARGETS_GENERATING" });
    return;
  }
  expect(await ownerArtWaitActive(db, world.gameId, await world.job())).toBe(true);
  expect(world.notices().at(-1)!.attachments).toHaveLength(5);
  expect(await readOwnerSheetChoice(world.ctx, old)).toMatchObject({ state: "retrying" });
}, 120_000);

it("reaches a person, and never pays twice, when the answer to one more character is lost", async () => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt", "same"]);
  await world.work();
  const answered = globalThis.fetch;
  vi.stubGlobal("fetch", (async (url, init) => {
    const response = await answered(url, init);
    if (String(url).endsWith("/images/edits")) throw new TypeError("fetch failed");
    return response;
  }) as typeof fetch);
  expect(await decideOwnerSheetChoice(world.ctx, world.link("retry"))).toMatchObject({ state: "retrying", resumed: true });
  await world.work();
  const budget = boardWizardBudgetOf(world.ctx), worldId = boardWizardWorldId(world.gameId), held = await budget.audit(worldId);
  expect(world.bought()).toBe(5);
  expect(held).toMatchObject({ held: true, pendingRequestKeys: [], unknownRequestKeys: [expect.any(String)] });
  expect(await world.game()).toMatchObject({ status: "MANUAL_REVIEW" });
  // A cold turn, hours later, changes nothing.
  vi.setSystemTime(Date.now() + 6 * hour);
  await runGenerationPipeline(world.ctx, world.gameId, { hardDeadlineAt: Date.now() + 290_000 }).catch(() => undefined);
  expect(world.bought()).toBe(5);
  expect(await budget.audit(worldId)).toEqual(held);
  expect(await world.game()).toMatchObject({ status: "MANUAL_REVIEW", readyAt: null });
}, 120_000);

it("buys nothing when the world has no room left, and says so", async () => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt"]);
  await world.work();
  const budget = boardWizardBudgetOf(world.ctx), id = boardWizardWorldId(world.gameId);
  await budget.reserve(id, { requestKey: "synthetic:rest-of-the-world", scope: "judge", operationFingerprint: "synthetic",
    reserveMicroUsd: (await budget.audit(id)).remainingMicroUsd - 100_000 });
  const retry = world.link("retry");
  expect(await readOwnerSheetChoice(world.ctx, retry)).toMatchObject({ state: "no-room" });
  expect(await decideOwnerSheetChoice(world.ctx, retry)).toMatchObject({ state: "no-room" });
  await world.work();
  expect(world.bought()).toBe(4);
  // The question still stands: a sheet can be approved without buying anything.
  expect(await decideOwnerSheetChoice(world.ctx, world.link("1"))).toMatchObject({ state: "approved" });
}, 120_000);

it("never offers another child's face, but still offers one more try", async () => {
  const world = await sheetGame("v2", ["wrong-child", "wrong-child", "doubt", "wrong-child"]);
  await world.work();
  expect(world.notices()[0]!.attachments).toHaveLength(1);
  expect(world.link("3")).toBeTruthy();
  expect(world.link("retry")).toBeTruthy();
  expect(() => world.link("1")).toThrow("no such action");
}, 120_000);

it.each(["DELETED", "REFUNDED"] as const)("sends nothing when the game becomes %s while its mail is being prepared", async status => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt"]);
  await world.work();
  vi.setSystemTime(Date.now() + 25 * hour);
  let prepared = 0;
  const during = db.$extends({ query: { fileBlob: { async findUnique({ args, query }) {
    if (!prepared++) await db.game.update({ where: { id: world.gameId }, data: { status, ...(status === "DELETED" ? { deletedAt: new Date() } : {}) } });
    return query(args);
  } } } });
  await deliverOwnerSheetChoices({ ...world.ctx, db: during as unknown as Container["db"] }, { gameId: world.gameId, deadlineAt: Date.now() + 60_000 });
  expect(prepared).toBeGreaterThan(0);
  expect(world.notices()).toHaveLength(1);
}, 120_000);

it("sends one reminder when two workers prepare it together", async () => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt"]);
  await world.work();
  vi.setSystemTime(Date.now() + 25 * hour);
  await Promise.all([world.remind(), world.remind()]);
  const keys = world.notices().slice(1).map(message => message.idempotencyKey);
  // Both may reach the mail provider. One key means it delivers one mail.
  expect(new Set(keys).size).toBe(1);
  await world.remind();
  expect(world.notices().slice(1)).toHaveLength(keys.length);
}, 120_000);

it("takes one answer when approve and one more try are pressed together", async () => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt", "same"]);
  await world.work();
  vi.setSystemTime(Date.now() + 60_000);
  const answers = await Promise.all([decideOwnerSheetChoice(world.ctx, world.link("2")), decideOwnerSheetChoice(world.ctx, world.link("retry"))]);
  expect(answers.filter(view => view?.resumed)).toHaveLength(1);
  expect(new Set(answers.map(view => view?.state)).size).toBe(1);
  await world.work();
  expect(world.bought()).toBe(answers[0]!.state === "retrying" ? 5 : 4);
  expect(await world.game()).toMatchObject({ status: "TARGETS_GENERATING" });
}, 120_000);

it("ends the game as before when its owner says stop", async () => {
  const world = await sheetGame("v2", ["doubt", "doubt", "doubt", "doubt"]);
  await world.work();
  expect(await decideOwnerSheetChoice(world.ctx, world.link("stop"))).toMatchObject({ state: "stopped" });
  await world.work();
  expect(await world.game()).toMatchObject({ status: "MANUAL_REVIEW" });
  expect(world.bought()).toBe(4);
}, 120_000);

it.each(["off", "v1"] as const)("keeps the old ending while the setting is %s", async setting => {
  const world = await sheetGame(setting, ["doubt", "doubt", "doubt", "doubt"]);
  await world.work();
  expect(await world.game()).toMatchObject({ status: "MANUAL_REVIEW" });
  expect(world.notices()).toHaveLength(0);
  expect(await db.auditLog.count({ where: { entityId: world.gameId, action: { startsWith: "local-patch:owner-sheet" } } })).toBe(0);
}, 120_000);
