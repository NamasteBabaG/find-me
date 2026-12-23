import { c, db, prepare, sqliteCheckoutWriter, state } from "./image26-fixture";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { IDENTITY_FEATURES, SHEET_CHECKS } from "../../../domain/generation/identity-sheet-decision";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { DbStorage } from "../../../infra/storage/db";
import { boardWizardBudgetOf, boardWizardWorldId } from "../board-conditioned-wizard";
import { runScheduledGeneration, scheduledGenerationGames } from "../queue";
import { qaTrialStopped } from "../qa-trial-stop";
import { syntheticImage26Wire } from "./image26-complete-wire";

it("restarts a refused soft-v2 repaint using its funded second sheet and the settled first sheet", async () => {
  state.face = true;
  state.review = "soft-v2";
  const source = await sharp({ create: { width: 384, height: 384, channels: 4, background: "#8aa9ab" } }).png().toBuffer();
  const { gameId, claim } = await prepare(source, "journey", false);
  const where = { id: claim.jobId }, world = boardWizardWorldId(gameId);
  const wire = syntheticImage26Wire(12), images: FormData[] = [];
  let reviews = 0;
  vi.stubGlobal("fetch", (async (url, init) => {
    if (String(url).endsWith("/images/edits") && init?.body instanceof FormData) {
      images.push(init.body);
      if (images.length === 2) return Response.json({ error: { code: "rate_limit_exceeded", type: "rate_limit_error" } },
        { status: 429, headers: { "retry-after": "120" } });
      return wire.send(url, init);
    }
    if (!String(url).endsWith("/chat/completions") || init?.method !== "POST") throw Error("Unexpected provider operation");
    const first = ++reviews === 1;
    const answer = JSON.stringify({ sourcePhoto: { visibility: "clear", note: "Synthetic." },
      features: Object.fromEntries(IDENTITY_FEATURES.map(feature => [feature,
        { source: "synthetic " + feature, sheet: "synthetic " + feature, match: first && feature === "glasses" ? "different" : "same" }])),
      checks: Object.fromEntries(SHEET_CHECKS.map(check => [check, { severity: "none", note: "Synthetic " + check }])),
      fixes: first ? ["Remove the glasses: the photograph shows none."] : [], reason: "Synthetic." });
    return Response.json({ model: "gpt-6.1-sol", usage: { prompt_tokens: 2000, completion_tokens: 400 },
      choices: [{ finish_reason: "stop", message: { content: answer } }] }, { headers: { "x-request-id": "req_synthetic_repaint_" + reviews } });
  }) as typeof fetch);
  await db.game.update({ where: { id: gameId }, data: { status: "PAID" } });
  await db.generationJob.update({ where, data: { status: "QUEUED", attempts: 0, currentStep: null } });
  const worker = (database: typeof db) => ({ ...c, db: database, storage: new DbStorage(database),
    avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, quality: "medium" }) });
  const readGame = () => db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } });
  const hot = worker(db), coldDb = sqliteCheckoutWriter(), cold = worker(coldDb);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const wake = Date.now() + 120_000;
    await runScheduledGeneration(hot, gameId, 30_000, 290_000);
    expect(images).toHaveLength(2);
    expect(reviews).toBe(1);
    expect(await db.generationJob.findUniqueOrThrow({ where })).toMatchObject({ status: "QUEUED", nextEligibleAt: new Date(wake) });
    const first = (await readGame()).childProfile!.identityAssetId;
    expect(first).toBeTruthy();
    const budget = boardWizardBudgetOf(cold);
    const pending = await budget.readRequest(world, "wizard:identity:2");
    expect(pending).toMatchObject({ state: "pending", scope: "identity", reserveMicroUsd: 500_000 });
    vi.setSystemTime(wake - 1);
    expect(await scheduledGenerationGames(cold)).not.toContain(gameId);
    await runScheduledGeneration(cold, gameId, 30_000, 290_000);
    expect(images).toHaveLength(2);
    vi.setSystemTime(wake);
    await runScheduledGeneration(cold, gameId, 30_000, 290_000);
    expect(images).toHaveLength(3);
    expect(reviews).toBe(2);
    expect(images[1]!.get("prompt")).toBe(images[2]!.get("prompt"));
    expect(await budget.readRequest(world, "wizard:identity:2")).toMatchObject({ state: "settled", operationFingerprint: pending?.operationFingerprint });
    expect(await budget.readRequest(world, "wizard:identity:3")).toBeNull();
    const completed = await readGame();
    expect(completed.status).toBe("TARGETS_GENERATING");
    expect(completed.childProfile!.identityAssetId).not.toBe(first);
    expect(await qaTrialStopped(coldDb, state.trial, gameId)).toBe(false);
  } finally { vi.useRealTimers(); await coldDb.$disconnect(); }
}, 120_000);
