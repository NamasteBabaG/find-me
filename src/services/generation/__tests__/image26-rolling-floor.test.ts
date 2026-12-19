import { c, db, prepare } from "./image26-fixture";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { trialPlayerChoiceFits } from "../../../domain/generation/image26-rolling-floor";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import type { WorldBudgetRequest } from "../../../domain/generation/world-budget";
import { localPatchBoardForVersion } from "../../../domain/scene/local-patch-catalog";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { playerQuestion, readPlayerChoice, requestPlayerChoice } from "../player-choice";
import { bill, reply } from "./local-patch-fixtures";

const first = (index: number) => "hide-" + index + ":standing:render:1";
const keys = new Set(Array.from({ length: 27 }, (_, i) => first(i)));
const spent = (key: string, amount: number, scope: "image" | "judge" = "image"): WorldBudgetRequest => ({
  scope, requestKey: key, operationFingerprint: "a".repeat(64), reserveMicroUsd: scope === "image" ? 150_000 : amount,
  origin: "reserved", state: "settled", unknownReasons: [], conflicts: [],
  evidence: { ...bill("synthetic-" + key, amount), model: IMAGE26 },
});

it("counts each real first painting once and protects the next assessment alongside current review debt", () => {
  const fits = (requests: WorldBudgetRequest[], owed = 1) =>
    trialPlayerChoiceFits({ worldId: "synthetic", requests }, keys, owed, 70_000);
  const prior = [spent(first(0), 30_000), spent("hide-0:standing:render:2", 70_000), spent("hide-0:standing:render:3", 100_000)];
  // 26 unstarted images plus the ready and next review require $4.40.
  expect(fits([...prior, spent("settled", 1_330_000, "judge")])).toBe(true);
  expect(fits([...prior, spent("settled", 1_330_001, "judge")])).toBe(false);
  const two = [...prior, spent(first(1), 40_000)];
  expect(fits([...two, spent("settled", 1_190_000, "judge")], 2)).toBe(true);
  expect(fits([...two, spent("settled", 1_190_001, "judge")], 2)).toBe(false);
  const complete = [...keys].map(key => spent(key, 100_000));
  // With every first paint paid, the next assessment allowance is not added again.
  expect(fits([...complete, spent("settled", 2_980_000, "judge")])).toBe(true);
  expect(fits([...complete, spent("settled", 2_980_001, "judge")])).toBe(false);
  for (const state of ["pending", "unknown"] as const) {
    expect(fits([...prior, { requestKey: first(1), operationFingerprint: "a".repeat(64), scope: "image", origin: "reserved",
      state, conflicts: [], unknownReasons: state === "unknown" ? ["uncertain"] : [], reserveMicroUsd: 150_000 }])).toBe(false);
  }
});

it.each([["journey", 1], ["kingdom", 0]] as const)("guards a real %s comparison at the exact live threshold", async (world, gap) => {
  const { gameId, userId: ownerId } = await prepare(undefined, world, true);
  await db.game.update({ where: { id: gameId }, data: { status: "TARGETS_GENERATING" } });
  const scene = await db.gameScene.findFirstOrThrow({ where: { gameId, orderIndex: 4 } });
  const hide = localPatchBoardForVersion(scene.sceneSlug, 13)!.hides[0]!;
  const shots = await Promise.all(["#5678ab", "#439eaa", "#aa73bd"].map(background =>
    sharp({ create: { width: 512, height: 768, channels: 4, background } }).png().toBuffer()));
  const view = await playerQuestion(shots, hide.id);
  if (!view.bound.ok) throw Error("Synthetic comparison must have a price");
  expect(view.bound.microUsd).toBeLessThanOrEqual(80_000);
  const request = vi.fn(async () => reply({ requestId: "req_choice_" + gameId, model: view.question.policy.model, raw: '{"choice":2}' }));
  const worldId = boardWizardWorldId(gameId), ledger = boardWizardBudgetOf(c);
  for (const attempt of [1, 2, 3]) {
    const key = hide.id + ":" + hide.pose + ":render:" + attempt;
    await ledger.reserve(worldId, { requestKey: key, scope: "image", reserveMicroUsd: 150_000, operationFingerprint: "a".repeat(64) });
    await ledger.settle(worldId, key, { ...bill("req_" + gameId + "_" + attempt, 50_000), model: IMAGE26 });
  }
  const expense = 6_000_000 - 150_000 - 4_400_000 - view.bound.microUsd + gap;
  await ledger.reserve(worldId, { requestKey: "prior", scope: "judge", reserveMicroUsd: expense, operationFingerprint: "e".repeat(64) });
  await ledger.settle(worldId, "prior", bill("req_prior_" + gameId, expense));
  const before = await ledger.audit(worldId);
  const act = () => requestPlayerChoice({ c: { ...c, visualReview: { request } }, gameId, ownerId, owed: 1,
    fence: async () => {}, unchanged: async () => true }, view);
  if (!gap) {
    // A selected candidate changed after the first fence. Refusing it inside
    // the CAS must roll back both the new pending hold and the ledger revision.
    const wallet = () => db.worldBudgetLedger.findUniqueOrThrow({ where: { worldId } });
    const prior = await wallet();
    const unchanged = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    await requestPlayerChoice({ c: { ...c, visualReview: { request } }, gameId, ownerId, owed: 1,
      fence: async () => {}, unchanged }, view);
    expect(unchanged).toHaveBeenCalledTimes(2);
    expect(await wallet()).toEqual(prior);
    expect(request).not.toHaveBeenCalled();
  }
  await act();
  await act();
  if (gap) {
    expect(request).not.toHaveBeenCalled();
    expect(await ledger.audit(worldId)).toEqual(before);
    expect(await ledger.readRequest(worldId, view.requestKey)).toBeNull();
    expect(await readPlayerChoice(db, gameId, view)).toBeNull();
    // An interrupted prior reservation is already counted, never released or re-purchased.
    await ledger.reserve(worldId, { requestKey: view.requestKey, scope: "judge", reserveMicroUsd: view.bound.microUsd,
      operationFingerprint: view.question.fingerprint });
    const pending = await ledger.audit(worldId);
    await act();
    expect(await ledger.audit(worldId)).toEqual(pending);
    expect(request).not.toHaveBeenCalled();
  } else {
    expect(request).toHaveBeenCalledTimes(1);
    expect(await readPlayerChoice(db, gameId, view)).toMatchObject({ attempt: 2 });
    expect((await ledger.audit(worldId)).remainingMicroUsd).toBeGreaterThanOrEqual(4_400_000);
  }
}, 30_000);
