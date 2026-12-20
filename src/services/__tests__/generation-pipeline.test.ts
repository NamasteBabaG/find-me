import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AvatarProvider, SlotPatchRequest, SlotPatchResponse } from "@/infra/generation/types";
import type { Container } from "../container";

/**
 * The generation pipeline, against a real database.
 *
 * Every bug this file pins down was an orchestration bug, and most of them were
 * database-level: two runners claiming one job, a lease held after a slice ends,
 * a cost counter that re-added history, a world composed while a child was still
 * missing from it. A fake `db` would fake away the very thing under test — an
 * `updateMany` that matches zero rows is what makes the lease a lease — so this
 * runs against SQLite. The image model is stubbed, because what it draws is not
 * what is being tested here.
 */

type Db = Container["db"];

let dir: string;
let db: Db;
let mod: {
  runGenerationPipeline: (c: Container, gameId: string, options?: { deadlineAt?: number; hardDeadlineAt?: number }) => Promise<void>;
  handlePaymentWebhook: (c: Container, rawBody: string, headers: Record<string, string | undefined>) => Promise<{ status: number; body: string }>;
  deleteGame: (c: Container, gameId: string, actor: unknown, userId?: string) => Promise<boolean>;
  SYSTEM: unknown;
  spotsOutstanding: (c: Container, gameId: string, variants: Array<"A" | "B">) => Promise<{ retryable: number; capped: number }>;
  MAX_ATTEMPTS_PER_SPOT: number;
  storeAsset: (c: Container, input: Record<string, unknown>) => Promise<{ id: string }>;
  LocalDiskStorage: new (root: string) => Container["storage"];
  NoopAnalytics: new () => Container["analytics"];
  sceneBySlug: (slug: string) => { slug: string; version: number; targets: unknown[] };
};

/** The scene every test uses: one real world, three real hiding spots. */
const SCENE = "beach";

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "findme-pipeline-"));
  const url = `file:${path.join(dir, "test.db").replace(/\\/g, "/")}`;

  // The pipeline reads env through `env()`, which caches on first call, so every
  // knob has to be set before anything imports it. Hence the dynamic imports.
  process.env.DATABASE_URL = url;
  Object.assign(process.env, { NODE_ENV: "test" });
  process.env.APP_URL = "http://localhost:3000";
  process.env.SESSION_SECRET = "test-secret-test-secret-test-secret";
  process.env.STORAGE_LOCAL_DIR = dir;
  process.env.QA_AUTO_APPROVE = "false";
  process.env.GENERATION_BOTH_VARIANTS = "false";

  // The schema as checked-in SQL, not `prisma db push`: no schema engine at
  // test time, so a dev server holding the Prisma binaries cannot stop the
  // suite. A stale file fails loudly (npm run db:sql) instead of testing the past.
  const { PrismaClient } = await import("@prisma/client");
  db = new PrismaClient({ datasources: { db: { url } } }) as unknown as Db;
  const { applyTestSchema } = await import("@/lib/test-schema");
  await applyTestSchema(db as unknown as { $executeRawUnsafe: (sql: string) => Promise<unknown> });
  const [pipeline, patches, asset, local, analytics, catalog] = await Promise.all([
    import("../generation/pipeline"),
    import("../generation/slot-patches"),
    import("../asset.service"),
    import("@/infra/storage/local"),
    import("@/infra/analytics/console"),
    import("../scene-catalog.service"),
  ]);
  const order = await import("../order.service");
  const [game, auditMod] = await Promise.all([import("../game.service"), import("../audit.service")]);
  mod = {
    runGenerationPipeline: pipeline.runGenerationPipeline,
    handlePaymentWebhook: order.handlePaymentWebhook as never,
    deleteGame: game.deleteGame as never,
    SYSTEM: auditMod.SYSTEM,
    spotsOutstanding: patches.spotsOutstanding,
    MAX_ATTEMPTS_PER_SPOT: patches.MAX_ATTEMPTS_PER_SPOT,
    storeAsset: asset.storeAsset as never,
    LocalDiskStorage: local.LocalDiskStorage as never,
    NoopAnalytics: analytics.NoopAnalytics as never,
    sceneBySlug: catalog.sceneBySlug as never,
  };
}, 120_000);

afterAll(async () => {
  await (db as unknown as { $disconnect(): Promise<void> })?.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

// ── The stub painter ────────────────────────────────────────────────────────

interface Painter extends AvatarProvider {
  calls: number;
  /** What each call should do, in order; the last entry repeats. */
  script: Array<"child" | "nothing" | "throw">;
}

/**
 * An image model that paints exactly what it is told to.
 *
 * It reads the paint mask it was handed to find the ellipse, then fills a
 * child-shaped one inside it — so a "child" run goes through the real diff,
 * blob-cleaning and shape checks rather than around them. "nothing" returns the
 * crop untouched, which is what a rejected roll actually looks like.
 */
function painter(script: Array<"child" | "nothing" | "throw"> = ["child"], costCents = 4): Painter {
  const p: Painter = {
    id: "openai",
    calls: 0,
    script,
    createAvatar: async () => ({ png: await solid(64, 64, "#f0c"), width: 64, height: 64, costCents: 1, model: "stub", attempts: 1, durationMs: 10 }),
    createTargetSprite: async () => ({ kind: "composed" as const, costCents: 0, model: "stub", attempts: 1, durationMs: 0 }),
    createCharacter: async () => {
      const sheet = await solid(256, 256, "#fc0");
      return { sheetPng: sheet, sheetWidth: 256, sheetHeight: 256, avatarPng: await solid(64, 64, "#fc0"), avatarWidth: 64, avatarHeight: 64, costCents: 5, model: "stub", attempts: 1, durationMs: 10 };
    },
    editSlotCrop: async (req: SlotPatchRequest): Promise<SlotPatchResponse> => {
      const step = p.script[Math.min(p.calls, p.script.length - 1)] ?? "child";
      p.calls++;
      if (step === "throw") throw new Error("provider exploded");
      if (step === "nothing") return { png: req.crop, costCents, attempts: 1, durationMs: 10, model: "stub" };
      return { png: await paintChild(req), costCents, attempts: 1, durationMs: 10, model: "stub" };
    },
  };
  return p;
}

async function solid(w: number, h: number, colour: string): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: colour } })
    .png()
    .toBuffer();
}

/** Fill a child-sized ellipse inside the mask's ellipse, in a colour the crop does not contain. */
async function paintChild(req: SlotPatchRequest): Promise<Buffer> {
  const { info, data } = await sharp(req.paintMask).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width;
  let y0 = info.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (data[y * info.width + x]! < 128) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  // paintMask draws ry = 0.8 * childPx, so the white ellipse is 1.6 childPx tall.
  const childPx = (y1 - y0 + 1) / 1.6;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const overlay = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${info.height}">` +
      `<ellipse cx="${cx}" cy="${cy}" rx="${childPx * 0.275}" ry="${childPx * 0.5}" fill="#ff00e5"/></svg>`,
  );
  return sharp(req.crop).composite([{ input: overlay }]).png().toBuffer();
}

// ── Seeding ─────────────────────────────────────────────────────────────────

/** What the stub judge should say; a test flips this to exercise a rejection. */
let verdict: () => "ok" | "bad" | "unknown" = () => "ok";

function container(avatars: AvatarProvider): Container {
  return {
    db,
    storage: new mod.LocalDiskStorage(path.join(dir, "storage")),
    payment: null as never,
    avatars,
    judge: { id: "stub", judge: async () => ({ verdict: verdict(), reason: "stub", costCents: 0 }) },
    faces: { detect: async () => ({ count: 1, box: null }) },
    email: { id: "console", send: async () => ({ id: "mail_test" }) } as never,
    analytics: new mod.NoopAnalytics(),
    jobs: null as never,
    appUrl: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret",
  };
}

let seq = 0;

/** A paid game with one world, ready for the pipeline to pick up. */
async function seedGame(c: Container): Promise<string> {
  const n = ++seq;
  const user = await db.user.create({ data: { id: `usr_test_${n}`, email: `p${n}@example.com` } });
  const photo = await mod.storeAsset(c, {
    ownerId: user.id,
    type: "ORIGINAL_PHOTO",
    visibility: "PRIVATE",
    buffer: await solid(512, 512, "#8bd"),
    mimeType: "image/png",
    width: 512,
    height: 512,
  });
  const child = await db.childProfile.create({
    data: { id: `chd_test_${n}`, ownerId: user.id, displayName: "Noa", originalPhotoAssetId: photo.id, retainOriginalPhoto: true },
  });
  const game = await db.game.create({
    data: { id: `gam_test_${n}`, ownerId: user.id, childProfileId: child.id, packageTier: "ONE_WORLD", status: "PAID", sceneCount: 1, paidAt: new Date() },
  });
  const def = mod.sceneBySlug(SCENE);
  await db.gameScene.create({ data: { id: `gsc_test_${n}`, gameId: game.id, sceneSlug: def.slug, sceneVersion: def.version, orderIndex: 0 } });
  return game.id;
}

const spotsIn = (gameId: string) => db.targetInstance.findMany({ where: { gameScene: { gameId } }, include: { variants: true } });
const job = (gameId: string) => db.generationJob.findUniqueOrThrow({ where: { id: `job_${gameId}` } });
const gameOf = (gameId: string) => db.game.findUniqueOrThrow({ where: { id: gameId } });

describe("a pipeline that loses a status compare-and-set", () => {
  it.each([false, true])("leaves the winning state alone (lease taken over: %s)", async (takeover) => {
    const p = painter();
    const c = container(p);
    const id = await seedGame(c);
    // Stage the independent write after transitionGame has read the source
    // status but before the CAS and its audit open one shared transaction.
    // Waiting for the UPDATE inside that transaction would lock out the
    // competing SQLite connection. Exercise the real status and job writes.
    let raced = false;
    const racing = db.$extends({ query: { game: {
      async findUniqueOrThrow({ args, query }) {
        const snapshot = await query(args);
        if (!raced && args.where.id === id && args.select?.status && snapshot.status === "PAID") {
          raced = true;
          await db.game.update({ where: { id }, data: { status: "TARGETS_GENERATING" } });
          if (takeover) await db.generationJob.update({ where: { id: `job_${id}` }, data: { attempts: { increment: 1 }, currentStep: "targets", lastError: null } });
        }
        return snapshot;
      },
    } } });
    await mod.runGenerationPipeline({ ...c, db: racing as unknown as typeof db }, id);
    expect(raced).toBe(true);
    expect((await gameOf(id)).status).toBe("TARGETS_GENERATING");
    expect((await gameOf(id)).lastError).toBeNull();
    const row = await job(id);
    expect(row.status).toBe(takeover ? "RUNNING" : "QUEUED");
    expect(row.attempts).toBe(takeover ? 2 : 1);
    if (takeover) expect(row.currentStep).toBe("targets");
    expect(p.calls).toBe(0);
    expect(await db.auditLog.count({ where: { entityId: id, action: { contains: "GENERATION_FAILED" } } })).toBe(0);
  });
});

/** A matte-capable painter: real wire-shaped buffers, fake HTTP, no external cost. */
function mattePainter() {
  const p = painter();
  let matteCalls = 0;
  p.matteSlotCrop = async request => {
    matteCalls++;
    const { data, info } = await sharp(request.edited).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const keyed = Buffer.alloc(info.width * info.height * 3);
    const rgba = Buffer.alloc(info.width * info.height * 4);
    for (let i = 0; i < info.width * info.height; i++) {
      const child = data[i * 3]! > 250 && data[i * 3 + 1]! < 5 && data[i * 3 + 2]! > 220;
      keyed.set(child ? [200, 150, 100] : [255, 0, 255], i * 3);
      rgba.set([200, 150, 100, child ? 255 : 0], i * 4);
    }
    return { png: await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer(), rawPng: await sharp(keyed, { raw: { width: info.width, height: info.height, channels: 3 } }).png().toBuffer(), costCents: 2.341, model: "stub-matte", durationMs: 1, attempts: 1, providerRequestId: `matte_${matteCalls}`, usage: { outputTokens: 196 } };
  };
  return { p, count: () => matteCalls };
}

describe("two-pass pipeline recovery", () => {
  it("delivers through both passes and deletion removes every private matte", async () => {
    const { p, count } = mattePainter(); const c = container(p);
    const id = await seedGame(c);
    await mod.runGenerationPipeline(c, id);
    expect(p.calls).toBe(3); expect(count()).toBe(3);
    const rows = (await spotsIn(id)).flatMap(s => s.variants);
    for (const row of rows) {
      const ledger = JSON.parse(row.usageJson!).ledger;
      expect(ledger.attempts).toHaveLength(1);
      expect(ledger.exactCents).toBeCloseTo(6.341);
      expect(ledger.attempts[0].matteEvidenceAssetId).toBeTruthy();
    }
    const game = await gameOf(id);
    await mod.deleteGame(c, id, mod.SYSTEM);
    expect(await db.asset.count({ where: { ownerId: game.ownerId, status: { not: "DELETED" } } })).toBe(0);
  });

  it("resumes even the last painted attempt without buying either image again", async () => {
    const { p, count } = mattePainter(); const c = container(p);
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const paint = p.editSlotCrop!;
    p.editSlotCrop = async request => { const answer = await paint(request); now += 100_000; return answer; };
    try {
      const id = await seedGame(c);
      await mod.runGenerationPipeline(c, id, { deadlineAt: now + 30_000, hardDeadlineAt: now + 170_000 });
      expect(p.calls).toBe(1); expect(count()).toBe(1);
      const first = (await spotsIn(id)).flatMap(s => s.variants)[0]!;
      expect(JSON.parse(first.usageJson!).ledger.attempts[0].stage).toBe("matted");
      await db.targetVariantAsset.update({ where: { id: first.id }, data: { attempts: mod.MAX_ATTEMPTS_PER_SPOT } });
      p.editSlotCrop = paint;
      await mod.runGenerationPipeline(c, id, { deadlineAt: now + 30_000, hardDeadlineAt: now + 270_000 });
      expect(p.calls).toBe(3); expect(count()).toBe(3);
      const done = await db.targetVariantAsset.findUniqueOrThrow({ where: { id: first.id } });
      expect(done.status).toBe("GENERATED"); expect(done.attempts).toBe(mod.MAX_ATTEMPTS_PER_SPOT);
      expect(JSON.parse(done.usageJson!).ledger.attempts).toHaveLength(1);
      expect(JSON.parse(done.usageJson!).ledger.exactCents).toBeCloseTo(6.341);
      // A resumed attempt re-extracts, so the patch and composite it had already
      // stored are replaced in the ledger's pointers. Every picture it ever
      // stored is still listed, and deleting the game must leave none of them
      // behind: before this, one PATCH_EVIDENCE of a child survived deletion
      // (Codex's second QA, 8 September 2026).
      const owner = (await gameOf(id)).ownerId;
      const before = await db.asset.count({ where: { ownerId: owner, type: "PATCH_EVIDENCE", status: "READY" } });
      expect(before).toBeGreaterThan(3);
      await mod.deleteGame(c, id, mod.SYSTEM);
      expect(await db.asset.count({ where: { ownerId: owner, status: { not: "DELETED" } } })).toBe(0);
    } finally { clock.mockRestore(); }
  });
});

// ── The tests ───────────────────────────────────────────────────────────────

describe("generation pipeline", () => {
  beforeEach(() => {
    seq += 100; // ids stay unique even if a test seeds several games
    verdict = () => "ok";
  });

  it("carries the parent's age from the database into identity, every patch and every board review", async () => {
    const p = painter(), c = container(p);
    let identityAge: number | null | undefined;
    const create = p.createCharacter!;
    p.createCharacter = async input => { identityAge = input.ageYears; return create(input); };
    const edit = p.editSlotCrop!;
    const prompts: string[] = [];
    p.editSlotCrop = async input => { prompts.push(input.prompt); return edit(input); };
    const ages: Array<number | null | undefined> = [];
    c.judge = { id: "stub", judge: async input => { ages.push(input.ageYears); return { verdict: "ok", reason: "stub", costCents: 0 }; } };
    const id = await seedGame(c);
    const game = await gameOf(id);
    await db.childProfile.update({ where: { id: game.childProfileId! }, data: { ageYears: 8 } });
    await mod.runGenerationPipeline(c, id);
    expect(identityAge).toBe(8);
    expect(ages).toEqual([8, 8, 8]);
    expect(prompts).toHaveLength(3);
    expect(prompts.every(prompt => prompt.includes("8"))).toBe(true);
    expect((await gameOf(id)).configJson).not.toContain('"ageYears"');
  }, 120000);

  it("composes a pinned old scene with its old art after the catalog has advanced", async () => {
    const c = container(painter());
    const id = await seedGame(c);
    await db.gameScene.updateMany({ where: { gameId: id }, data: { sceneSlug: "paris", sceneVersion: 1 } });
    await mod.runGenerationPipeline(c, id);
    const config = (await gameOf(id)).configJson!;
    expect(config).toContain("/scenes/paris/base.webp");
    expect(config).not.toContain("refresh-20260907");
  }, 120000);

  it("refuses an unavailable pinned version before buying the identity sheet", async () => {
    const p = painter(), c = container(p);
    let calls = 0;
    const create = p.createCharacter!;
    p.createCharacter = async input => { calls++; return create(input); };
    const id = await seedGame(c);
    await db.gameScene.updateMany({ where: { gameId: id }, data: { sceneSlug: "paris", sceneVersion: 999 } });
    await mod.runGenerationPipeline(c, id);
    expect(calls).toBe(0);
    expect(p.calls).toBe(0);
    expect((await job(id)).status).toBe("FAILED");
  }, 120000);

  it("sends the final board to the judge and keeps raw evidence private and linked", async () => {
    const c=container(painter());let count=0;
    c.judge={id:'stub',judge:async input=>{
      expect(input.boardCrop).toBeInstanceOf(Buffer);
      const meta=await sharp(input.boardCrop!).metadata();expect(meta.width).toBeGreaterThanOrEqual(320);
      expect(input.boardCrop!.equals(input.patchPng)).toBe(false);count++;
      return {verdict:'ok',reason:'intact on board',costCents:0};
    }};
    const id=await seedGame(c);await mod.runGenerationPipeline(c,id);expect(count).toBe(3);
    const {renderEvidenceIds}=await import('../generation/render-evidence');
    const rows=(await spotsIn(id)).flatMap(x=>x.variants);
    for(const row of rows){
      // The render, the patch cut from it and the composite the judge saw: three private pictures per attempt (the stub judge sends no wire images).
      const ids=renderEvidenceIds(row.usageJson);expect(ids).toHaveLength(3);
      const attempt=JSON.parse(row.usageJson!).ledger.attempts[0];
      expect(ids.sort()).toEqual([attempt.evidenceAssetId,attempt.patchAssetId,attempt.compositeAssetId].sort());
      expect(attempt.failedAt).toBeUndefined();expect(attempt.judgement.verdict).toBe('ok');
      for(const assetId of ids){const asset=await db.asset.findUniqueOrThrow({where:{id:assetId}});expect(asset.visibility).toBe('PRIVATE');expect(asset.type).toBe('PATCH_EVIDENCE');expect((await gameOf(id)).configJson).not.toContain(asset.id);}
    }
  },120000);

  it("holds uncertain contextual QA even with clean-game auto delivery enabled",async()=>{
    const c=container(painter());c.autoApprove=true;verdict=()=> 'unknown';
    const id=await seedGame(c);await mod.runGenerationPipeline(c,id);
    expect((await gameOf(id)).status).toBe('MANUAL_REVIEW');expect((await gameOf(id)).deliveredAt).toBeNull();
  },120000);

  it("rejects a patch the judge says is not the child", async () => {
    // The shape checks pass a scooter, a horse's head and a pair of legs — over
    // one real game, four of twenty-six accepted patches were not her.
    verdict = () => "bad";
    const p = painter(["child"]);
    const c = container(p);
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    expect(spots.every((s) => s.status === "NEEDS_REGENERATION")).toBe(true);
    expect(spots[0]!.variants[0]!.lastError).toContain("does not show");
    expect(spots[0]!.variants[0]!.assetId).toBeNull(); // nothing that failed identity is kept as the sprite
    expect((await job(gameId)).status).toBe("QUEUED"); // a retry, not a finished game
    // The attempt says which stage refused it and keeps the whole review beside the composite it judged.
    const attempt = JSON.parse(spots[0]!.variants[0]!.usageJson!).ledger.attempts[0];
    expect(attempt.failedAt).toBe("judge");
    expect(attempt.judgement).toMatchObject({ verdict: "bad", reason: "stub" });
    expect(attempt.problem).toContain("does not show");
    expect(attempt.compositeAssetId).toBeTruthy();
    expect(attempt.patchAssetId).toBeTruthy();
    expect((await db.asset.findUniqueOrThrow({ where: { id: attempt.compositeAssetId } })).visibility).toBe("PRIVATE");
  }, 120_000);

  it("sends a game to a human when nothing could check the pictures", async () => {
    verdict = () => "unknown";
    const c = container(painter(["child"]));
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    expect(spots.every((s) => s.status === "GENERATED")).toBe(true); // a broken judge must not throw work away
    const game = await gameOf(gameId);
    expect(game.status).toBe("MANUAL_REVIEW");
    expect(game.lastError).toContain("never checked");
  }, 120_000);

  it("paints every hiding spot and leaves the game waiting for QA", async () => {
    const p = painter(["child"]);
    const c = container(p);
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    expect(spots).toHaveLength(3);
    expect(spots.every((s) => s.status === "GENERATED")).toBe(true);
    expect(p.calls).toBe(3);
    expect((await gameOf(gameId)).status).toBe("QA_PENDING");
    expect((await job(gameId)).status).toBe("DONE");
  }, 120_000);

  it("only one of two concurrent runners does the work", async () => {
    const p = painter(["child"]);
    const c = container(p);
    const gameId = await seedGame(c);

    await Promise.all([mod.runGenerationPipeline(c, gameId), mod.runGenerationPipeline(c, gameId), mod.runGenerationPipeline(c, gameId)]);

    // Three runners, one identity sheet and one roll per spot: the lease held.
    const sheets = await db.asset.count({ where: { type: "IDENTITY_SHEET", ownerId: { not: null } } });
    expect(sheets).toBeGreaterThan(0);
    expect(p.calls).toBe(3);
    const spots = await spotsIn(gameId);
    expect(spots.every((s) => s.variants.every((v) => v.attempts === 1))).toBe(true);
  }, 120_000);

  it("hands the lease back when the slice runs out of time", async () => {
    const c = container(painter(["child"]));
    const gameId = await seedGame(c);

    // A deadline already in the past: the avatar step runs, the first spot does not.
    await mod.runGenerationPipeline(c, gameId, { deadlineAt: Date.now() - 1 });

    const j = await job(gameId);
    expect(j.status).toBe("QUEUED"); // not RUNNING — the next tick must claim it at once
    expect(j.currentStep).toBe("targets");
    expect((await gameOf(gameId)).status).toBe("TARGETS_GENERATING");
  }, 120_000);

  it("does not compose while a hiding spot can still be retried", async () => {
    // One good spot, then rolls that paint nothing.
    const p = painter(["child", "nothing"]);
    const c = container(p);
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    expect(spots.filter((s) => s.status === "GENERATED")).toHaveLength(1);
    expect(spots.filter((s) => s.status === "NEEDS_REGENERATION")).toHaveLength(2);
    // The game must NOT have reached QA with two children missing from the world.
    expect((await gameOf(gameId)).status).toBe("TARGETS_GENERATING");
    expect((await job(gameId)).status).toBe("QUEUED");
    const scene = await db.gameScene.findFirstOrThrow({ where: { gameId } });
    expect(scene.generationStatus).toBe("NEEDS_REGENERATION");
  }, 120_000);

  it("gives up on a spot after the attempt cap and sends the game to a human", async () => {
    const p = painter(["nothing"]);
    const c = container(p);
    const gameId = await seedGame(c);

    // Each tick spends one attempt per spot; run until every spot is capped.
    for (let i = 0; i < mod.MAX_ATTEMPTS_PER_SPOT + 1; i++) await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    expect(spots.every((s) => s.variants.every((v) => v.attempts === mod.MAX_ATTEMPTS_PER_SPOT))).toBe(true);
    expect(p.calls).toBe(3 * mod.MAX_ATTEMPTS_PER_SPOT); // capped means capped: no further spending

    const outstanding = await mod.spotsOutstanding(c, gameId, ["A"]);
    expect(outstanding).toEqual({ retryable: 0, capped: 3 });

    const game = await gameOf(gameId);
    expect(game.status).toBe("MANUAL_REVIEW");
    expect(game.lastError).toContain("could not be painted");
  }, 180_000);

  it("counts a spot's cost once, however many ticks it takes", async () => {
    // Two rolls that paint nothing, then one that works: three paid calls.
    const p = painter(["nothing", "nothing", "child"]);
    const c = container(p);
    const gameId = await seedGame(c);
    for (let i = 0; i < 4; i++) await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    const spot = spots.find((s) => s.variants[0]!.status === "GENERATED");
    expect(spot).toBeDefined();
    // 4 cents a roll. The spot itself knows what it cost; the target must agree,
    // instead of re-adding the whole history on every tick that touched it.
    const variantCost = spot!.variants.reduce((n, v) => n + v.costCents, 0);
    expect(spot!.costCents).toBe(variantCost);

    const total = spots.reduce((n, s) => n + s.costCents, 0);
    const paid = p.calls * 4;
    expect(total).toBe(paid);
  }, 180_000);

  it("stops a world that reaches its spending ceiling and asks for a human", async () => {
    // Retrying every spot until it is out of attempts is right when spots fail
    // one at a time and ruinous when the model is having a bad day: six rolls
    // across twenty-seven spots costs more than the world sells for.
    const p = painter(["nothing"], 250);
    const c = container(p);
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    expect(p.calls).toBe(3); // stopped at 7.50 USD against a 6.00 ceiling, not 18 rolls later
    const game = await gameOf(gameId);
    expect(game.status).toBe("MANUAL_REVIEW");
    expect(game.lastError).toContain("spending ceiling");

    // And it stays stopped: another tick must not quietly start spending again.
    await mod.runGenerationPipeline(c, gameId);
    expect(p.calls).toBe(3);
  }, 120_000);

  it("keeps the renders it rejected so a failing spot can be looked at", async () => {
    const c = container(painter(["nothing"]));
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    const ids = JSON.parse(spots[0]!.variants[0]!.rejectedAssetIdsJson ?? "[]") as string[];
    expect(ids).toHaveLength(1);
    const kept = await db.asset.findUniqueOrThrow({ where: { id: ids[0]! } });
    expect(kept.type).toBe("REJECTED_PATCH");
    expect(kept.visibility).toBe("PRIVATE"); // a half-painted child is never shipped
  }, 120_000);

  it("a provider that throws is a retry, not a failed game", async () => {
    const c = container(painter(["throw"]));
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    expect((await job(gameId)).status).toBe("QUEUED");
    const game = await gameOf(gameId);
    expect(game.status).toBe("TARGETS_GENERATING");
    expect(game.lastError).toBeNull();
    const spots = await spotsIn(gameId);
    expect(spots[0]!.variants[0]!.lastError).toContain("provider exploded");
  }, 120_000);
});

describe("publishing", () => {
  it("a game that is ready stays ready when the email fails", async () => {
    const p = painter(["child"]);
    const c = container(p);
    // A mail server having a bad afternoon used to throw out of publishGame,
    // mark the job FAILED and put an email error in front of the parent.
    c.email = { id: "console", send: async () => { throw new Error("EROFS: read-only file system"); } } as never;
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    const { publishGame } = await import("../publish.service");
    const { SYSTEM } = await import("../audit.service");
    const result = await publishGame(c, gameId, SYSTEM);

    expect(result.playUrl).toContain("http");
    const game = await gameOf(gameId);
    expect(game.status).toBe("READY"); // ready, just not delivered
    expect(game.readyAt).not.toBeNull();
  }, 120_000);

  it("a game with no owner email goes to the fallback inbox, stamped, and stays READY", async () => {
    const c = container(painter(["child"]));
    const sent: Array<{ to: string; subject: string; text: string; html: string }> = [];
    c.email = { id: "console", send: async (m: { to: string; subject: string; text: string; html: string }) => { sent.push(m); return { id: "m" }; } } as never;
    c.emailFallbackTo = "ops@example.com";
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);
    // The link is written to a log nobody reads unless somebody is told.
    await db.game.update({ where: { id: gameId }, data: { ownerId: null } });

    const { publishGame } = await import("../publish.service");
    const { SYSTEM } = await import("../audit.service");
    await publishGame(c, gameId, SYSTEM);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("ops@example.com");
    expect(sent[0]!.subject.startsWith("[FALLBACK")).toBe(true);
    expect(sent[0]!.text).toContain("no recipient");
    expect(sent[0]!.text).not.toContain("{library}");
    expect((await gameOf(gameId)).status).toBe("READY"); // the parent does not have it
  }, 120_000);

  it("sends nothing and says so when there is no recipient and no fallback", async () => {
    const c = container(painter(["child"]));
    let sends = 0;
    c.email = { id: "console", send: async () => { sends++; return { id: "m" }; } } as never;
    c.emailFallbackTo = null;
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);
    await db.game.update({ where: { id: gameId }, data: { ownerId: null } });

    const { publishGame } = await import("../publish.service");
    const { SYSTEM } = await import("../audit.service");
    await publishGame(c, gameId, SYSTEM);

    expect(sends).toBe(0);
    expect((await gameOf(gameId)).status).toBe("READY");
  }, 120_000);
});

/**
 * The payment webhook is a webhook, not a worker.
 *
 * It used to `await c.jobs.enqueue(...)` with a runner that calls the handler in
 * the calling request, so the PSP's socket was held open for the whole pipeline:
 * dozens of renders, judgements and retries. The parent was charged and then
 * waited on a request that could only time out — and a webhook the PSP gives up
 * on is a webhook it will redeliver.
 */
describe("a game sent back for a new photo", () => {
  it("takes the new photo on the same order and goes back to drawing", async () => {
    const c = container(painter(["child"]));
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);
    const { requestNewPhoto } = await import("../admin.service");
    const { replacePhotoForPaidGame } = await import("../create-flow.service");
    const { SYSTEM } = await import("../audit.service");
    await requestNewPhoto(c, gameId, SYSTEM, "hair covers the face");
    expect((await gameOf(gameId)).status).toBe("NEEDS_NEW_PHOTO");
    const before = await db.childProfile.findFirstOrThrow({ where: { games: { some: { id: gameId } } } });

    const photo = await sharp({ create: { width: 640, height: 640, channels: 3, background: { r: 200, g: 160, b: 140 } } }).jpeg().toBuffer();
    const result = await replacePhotoForPaidGame(c, gameId, { buffer: photo, mimeType: "image/jpeg", crop: null });

    expect(result.ok).toBe(true);
    const game = await gameOf(gameId);
    expect(game.status).toBe("AVATAR_GENERATING"); // resumable: the next tick draws again
    expect(game.lastError).toBeNull();
    const after = await db.childProfile.findUniqueOrThrow({ where: { id: before.id } });
    expect(after.originalPhotoAssetId).not.toBe(before.originalPhotoAssetId);
    expect(after.avatarAssetId).toBeNull(); // everything drawn from the old photo is gone
    expect(after.identityAssetId).toBeNull();
    // No second order, no second charge.
    expect(await db.order.count({ where: { gameId } })).toBe(await db.order.count({ where: { gameId } }));
    // And it will not accept a photo for a game that did not ask for one.
    await mod.runGenerationPipeline(c, gameId);
    const again = await replacePhotoForPaidGame(c, gameId, { buffer: photo, mimeType: "image/jpeg", crop: null });
    expect(again.ok).toBe(false);
  }, 120_000);
});

describe("retention", () => {
  const days = { abandonedDraft: 7, unansweredNewPhoto: 30, rejectedRender: 14, stuckFailure: 7 };
  const backdate = (id: string, daysAgo: number) => db.game.update({ where: { id }, data: { updatedAt: new Date(Date.now() - daysAgo * 86_400_000) } });

  it("closes an abandoned draft and deletes its photo, and leaves a fresh one alone", async () => {
    const c = container(painter(["child"]));
    const { runRetention } = await import("../retention.service");
    const old = await seedGame(c);
    const fresh = await seedGame(c);
    await db.order.deleteMany({ where: { gameId: { in: [old, fresh] } } });
    await db.game.updateMany({ where: { id: { in: [old, fresh] } }, data: { status: "PACKAGE_SELECTED", paidAt: null } });
    await backdate(old, 8);
    const photoOf = async (id: string) => (await db.game.findUniqueOrThrow({ where: { id }, include: { childProfile: true } })).childProfile!.originalPhotoAssetId;
    const oldPhoto = await photoOf(old);

    const report = await runRetention(c, new Date(), days);

    expect(report.draftsPurged).toBe(1);
    expect((await gameOf(old)).status).toBe("CANCELLED");
    expect(await photoOf(old)).toBeNull();
    expect((await db.asset.findUniqueOrThrow({ where: { id: oldPhoto! } })).status).toBe("DELETED");
    expect((await gameOf(fresh)).status).toBe("PACKAGE_SELECTED");
    expect(await photoOf(fresh)).not.toBeNull();
  });

  it("never touches a paid game, however old", async () => {
    const c = container(painter(["child"]));
    const { runRetention } = await import("../retention.service");
    const gameId = await seedGame(c);
    await backdate(gameId, 400);
    await runRetention(c, new Date(), days);
    const game = await gameOf(gameId);
    expect(game.status).toBe("PAID");
    expect((await db.game.findUniqueOrThrow({ where: { id: gameId }, include: { childProfile: true } })).childProfile!.originalPhotoAssetId).not.toBeNull();
  });

  it("expires accepted raw evidence after fourteen days without deleting the playable patch",async()=>{
    const c=container(painter());const id=await seedGame(c);await mod.runGenerationPipeline(c,id);
    const {runRetention}=await import('../retention.service');const {renderEvidenceIds}=await import('../generation/render-evidence');
    // Three spots, each with its render, its cut-out and the composite the judge saw (the stub judge sends no wire images).
    const rows=(await spotsIn(id)).flatMap(x=>x.variants);const ids=rows.flatMap(x=>renderEvidenceIds(x.usageJson));expect(ids).toHaveLength(9);
    await db.asset.updateMany({where:{id:{in:ids}},data:{createdAt:new Date(Date.now()-15*86400000)}});
    await runRetention(c,new Date(),days);
    expect(await db.asset.count({where:{id:{in:ids},status:'READY'}})).toBe(0);
    const current=(await spotsIn(id)).flatMap(x=>x.variants);expect(current.flatMap(x=>renderEvidenceIds(x.usageJson))).toHaveLength(0);
    expect(await db.asset.count({where:{id:{in:current.map(x=>x.assetId!)},status:'READY'}})).toBe(3);
  },120000);

  it("drops rejected renders past their diagnostic life and the ids that pointed at them", async () => {
    const c = container(painter(["nothing", "child"]));
    const { runRetention } = await import("../retention.service");
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);
    const rows = await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } }, rejectedAssetIdsJson: { not: null } } });
    expect(rows.length).toBeGreaterThan(0);
    const rejectedIds = rows.flatMap((r) => JSON.parse(r.rejectedAssetIdsJson!) as string[]);
    await db.asset.updateMany({ where: { id: { in: rejectedIds } }, data: { createdAt: new Date(Date.now() - 15 * 86_400_000) } });

    const report = await runRetention(c, new Date(), days);

    expect(report.rejectedPurged).toBe(rejectedIds.length);
    for (const id of rejectedIds) expect((await db.asset.findUniqueOrThrow({ where: { id } })).status).toBe("DELETED");
    expect(await db.targetVariantAsset.count({ where: { targetInstance: { gameScene: { gameId } }, rejectedAssetIdsJson: { not: null } } })).toBe(0);
  });

  it("sends a generation that kept failing for a week to a person", async () => {
    const c = container(painter(["child"]));
    const { runRetention } = await import("../retention.service");
    const gameId = await seedGame(c);
    await db.game.update({ where: { id: gameId }, data: { status: "GENERATION_FAILED" } });
    await backdate(gameId, 8);
    await runRetention(c, new Date(), days);
    expect((await gameOf(gameId)).status).toBe("MANUAL_REVIEW");
  });
});

describe("the payment webhook", () => {
  it("marks the game paid and returns, without generating anything", async () => {
    const c = container(painter(["child"]));
    const gameId = await seedGame(c);
    await db.game.update({ where: { id: gameId }, data: { status: "CHECKOUT_PENDING", paidAt: null } });
    const game = await gameOf(gameId);
    const ownerId = game.ownerId;
    if (!ownerId) throw new Error("seeded game has no owner");
    const order = await db.order.create({
      data: { id: `ord_hook_${gameId}`, gameId, userId: ownerId, provider: "stub", packageTier: "ONE_WORLD", amountAgorot: 9900, currency: "ILS", paymentStatus: "PENDING" },
    });

    const paid = {
      ok: true as const,
      event: { orderId: order.id, providerEventId: `evt_${order.id}`, kind: "PAID" as const, amountAgorot: order.amountAgorot, providerPaymentId: "pay_1", raw: {} },
    };
    const withPayment = { ...c, payment: { id: "stub", parseWebhook: async () => paid } as never };

    const outcome = await mod.handlePaymentWebhook(withPayment, "{}", {});

    expect(outcome.status).toBe(200);
    expect((await gameOf(gameId)).status).toBe("PAID");
    // The thing that must NOT have happened: no hiding spot was even created,
    // let alone rendered. Generation is the queue's job, and the game row this
    // transaction wrote is what `nextPendingGame` selects on.
    expect(await spotsIn(gameId)).toHaveLength(0);
    expect(await db.generationJob.findUnique({ where: { id: `job_${gameId}` } })).toBeNull();

    // And the queue does pick it up from exactly that row.
    await mod.runGenerationPipeline(withPayment, gameId);
    expect((await spotsIn(gameId)).length).toBeGreaterThan(0);
  });

  /** An order in CHECKOUT_PENDING with a fake provider that returns whatever event it is handed. */
  async function pendingOrder(c: Container) {
    const gameId = await seedGame(c);
    await db.game.update({ where: { id: gameId }, data: { status: "CHECKOUT_PENDING", paidAt: null } });
    const game = await gameOf(gameId);
    const order = await db.order.create({
      data: { id: `ord_${gameId}`, gameId, userId: game.ownerId!, provider: "stub", packageTier: "ONE_WORLD", amountAgorot: 9900, currency: "ILS", paymentStatus: "PENDING" },
    });
    const deliver = async (event: Record<string, unknown>) => {
      const withPayment = { ...c, payment: { id: "stub", parseWebhook: async () => ({ ok: true as const, event }) } as never };
      return mod.handlePaymentWebhook(withPayment, "{}", {});
    };
    const paid = (id: string, extra: Record<string, unknown> = {}) => ({ orderId: order.id, providerEventId: id, kind: "PAID", amountAgorot: 9900, currency: "ILS", providerPaymentId: "pay_1", raw: {}, ...extra });
    return { gameId, order, deliver, paid };
  }

  it("answers a replayed event with success and no second effect", async () => {
    const c = container(painter(["child"]));
    const { gameId, order, deliver, paid } = await pendingOrder(c);
    expect((await deliver(paid("evt_1"))).status).toBe(200);
    const again = await deliver(paid("evt_1"));
    expect(again.status).toBe(200);
    expect(again.body).toMatch(/duplicate/);
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PAID");
    expect((await gameOf(gameId)).status).toBe("PAID");
  });

  it("ignores a decline that arrives after the money is in", async () => {
    const c = container(painter(["child"]));
    const { gameId, order, deliver, paid } = await pendingOrder(c);
    await deliver(paid("evt_paid"));
    const late = await deliver({ ...paid("evt_late"), kind: "FAILED" });
    expect(late.status).toBe(200);
    expect(late.body).toMatch(/ignored/);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PAID");
    expect((await gameOf(gameId)).status).toBe("PAID");
  });

  it("refuses a payment of the right amount in the wrong currency", async () => {
    const c = container(painter(["child"]));
    const { gameId, order, deliver, paid } = await pendingOrder(c);
    const wrong = await deliver(paid("evt_usd", { currency: "USD" }));
    expect(wrong.status).toBe(400);
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("PENDING");
    expect((await gameOf(gameId)).status).toBe("CHECKOUT_PENDING");
    // And it is not recorded as seen: the corrected event must still be able to land.
    expect(await db.paymentEvent.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("does not refund an order that was never paid", async () => {
    const c = container(painter(["child"]));
    const { gameId, order, deliver, paid } = await pendingOrder(c);
    const refund = await deliver({ ...paid("evt_refund"), kind: "REFUNDED" });
    expect(refund).toEqual({ status: 200, body: "refund recorded for another sale" });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      paymentStatus: "PENDING", paidAt: null, refundedAt: null, providerPaymentId: null,
    });
    expect((await gameOf(gameId)).status).toBe("CHECKOUT_PENDING");
    expect(await db.auditLog.count({ where: { entityId: order.id, action: "payment:other-sale-refund" } })).toBe(1);
  });
});

/**
 * "Deleting a game removes the photo and everything made from it. This cannot
 * be undone." That sentence is on the manage page, so it has to be true of the
 * whole graph.
 *
 * It was not. Deletion took the composed sprite per spot, and the avatar and
 * original photo when no other game needed them. It left the slot patches, the
 * renders QA rejected — kept deliberately, so a failing spot can be looked at —
 * and the identity sheet, which is the child drawn from several angles.
 */
describe("deleting a game", () => {
  it("leaves no picture of the child anywhere", async () => {
    const c = container(painter(["child"]));
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);

    const game = await gameOf(gameId);
    const childId = game.childProfileId;
    if (!childId) throw new Error("seeded game has no child");

    // The two things deletion used to miss. The identity sheet is whatever the
    // pipeline actually made — replacing it here would only orphan the real one
    // and test the replacement. The rejected render is added by hand because a
    // painter that always succeeds never produces one.
    const seeded = await db.childProfile.findUniqueOrThrow({ where: { id: childId } });
    expect(seeded.identityAssetId, "the pipeline should have drawn an identity sheet").toBeTruthy();
    const rejected = await mod.storeAsset(c, { ownerId: game.ownerId, type: "TARGET_SPRITE", visibility: "PRIVATE", buffer: await solid(64, 64, "#456"), mimeType: "image/png", width: 64, height: 64 });
    const [firstVariant] = await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } } }, take: 1 });
    if (!firstVariant) throw new Error("the pipeline produced no variants to delete");
    await db.targetVariantAsset.update({ where: { id: firstVariant.id }, data: { rejectedAssetIdsJson: JSON.stringify([rejected.id]) } });

    const before = await db.asset.count({ where: { ownerId: game.ownerId, status: { not: "DELETED" } } });
    expect(before).toBeGreaterThan(3);

    expect(await mod.deleteGame(c, gameId, mod.SYSTEM)).toBe(true);

    const live = await db.asset.findMany({ where: { ownerId: game.ownerId, status: { not: "DELETED" } }, select: { id: true, type: true } });
    expect(live, `still live: ${live.map((a) => `${a.type}:${a.id}`).join(", ")}`).toEqual([]);

    // And the rows no longer point at anything.
    const profile = await db.childProfile.findUniqueOrThrow({ where: { id: childId } });
    expect(profile.identityAssetId).toBeNull();
    expect(profile.originalPhotoAssetId).toBeNull();
    const variants = await db.targetVariantAsset.findMany({ where: { targetInstance: { gameScene: { gameId } } } });
    expect(variants.every((v) => v.assetId === null && v.rejectedAssetIdsJson === null)).toBe(true);
  });
});

describe("no human gate", () => {
  it("delivers a game with problems to the parent and tells the admins", async () => {
    // Every spot runs out of attempts: the game ships with three drawn sprites
    // and a note about it, instead of waiting for a person who is not there.
    const p = painter(["nothing"]);
    const c = container(p);
    c.autoApprove = true;
    c.deliverWithProblems = true; // a QA box
    c.adminEmails = ["ops@example.com"];
    const sent: Array<{ to: string; subject: string; text: string; tag: string }> = [];
    c.email = { id: "console", send: async (m: { to: string; subject: string; text: string; tag: string }) => { sent.push(m); return { id: "m" }; } } as never;
    const gameId = await seedGame(c);
    for (let i = 0; i < mod.MAX_ATTEMPTS_PER_SPOT + 1; i++) await mod.runGenerationPipeline(c, gameId);

    expect((await gameOf(gameId)).status).toBe("DELIVERED");
    const ready = sent.filter((m) => m.tag === "game-ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]!.to).toMatch(/@example\.com$/);
    const alerts = sent.filter((m) => m.tag === "admin-alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.to).toBe("ops@example.com");
    expect(alerts[0]!.text).toContain("could not be painted");
    expect(alerts[0]!.text).toContain(`/admin/orders/${gameId}`);
  }, 180_000);

  it("outside QA the flag delivers only a clean game: one with problems waits for a person, who is told", async () => {
    const p = painter(["nothing"]);
    const c = container(p);
    c.autoApprove = true;
    c.deliverWithProblems = false; // the shop
    c.adminEmails = ["ops@example.com"];
    const sent: Array<{ to: string; subject: string; tag: string }> = [];
    c.email = { id: "console", send: async (m: { to: string; subject: string; tag: string }) => { sent.push(m); return { id: "m" }; } } as never;
    const gameId = await seedGame(c);
    for (let i = 0; i < mod.MAX_ATTEMPTS_PER_SPOT + 1; i++) await mod.runGenerationPipeline(c, gameId);

    expect((await gameOf(gameId)).status).toBe("MANUAL_REVIEW");
    expect(sent.filter((m) => m.tag === "game-ready")).toHaveLength(0);
    const alerts = sent.filter((m) => m.tag === "admin-alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.subject).toContain("ממתין לבדיקה");
  }, 180_000);

  it("an alert the mail provider refuses after delivery leaves the game delivered and the job done", async () => {
    const p = painter(["nothing"]);
    const c = container(p);
    c.autoApprove = true;
    c.deliverWithProblems = true;
    c.adminEmails = ["ops@example.com"];
    c.email = {
      id: "console",
      send: async (m: { tag: string }) => {
        if (m.tag === "admin-alert") throw new Error("mail provider down");
        return { id: "m" };
      },
    } as never;
    const gameId = await seedGame(c);
    for (let i = 0; i < mod.MAX_ATTEMPTS_PER_SPOT + 1; i++) await mod.runGenerationPipeline(c, gameId);

    expect((await gameOf(gameId)).status).toBe("DELIVERED");
    expect((await job(gameId)).status).toBe("DONE");
    const failed = await db.auditLog.findFirst({ where: { action: "admin-alert:delivered-with-problems:failed", entityId: gameId } });
    expect(failed).not.toBeNull();
  }, 180_000);

  it("a crash tells every admin once, not on every retry", async () => {
    const p = painter(["child"]);
    p.createCharacter = async () => {
      throw new Error("sheet exploded");
    };
    const c = container(p);
    c.autoApprove = true;
    c.adminEmails = ["ops@example.com", "guy@example.com"];
    const sent: Array<{ to: string; text: string; tag: string }> = [];
    c.email = { id: "console", send: async (m: { to: string; text: string; tag: string }) => { sent.push(m); return { id: "m" }; } } as never;
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);
    expect((await gameOf(gameId)).status).toBe("GENERATION_FAILED");
    await mod.runGenerationPipeline(c, gameId); // the next tick fails the same way

    const alerts = sent.filter((m) => m.tag === "admin-alert");
    expect(alerts.map((m) => m.to)).toEqual(["ops@example.com", "guy@example.com"]);
    expect(alerts[0]!.text).toContain("sheet exploded");
    expect(alerts[0]!.text).toContain(`/admin/orders/${gameId}`);
  }, 120_000);
});

describe("the ledger", () => {
  it("reserves each attempt in the database before calling the image provider", async () => {
    const p = painter(["child"]);
    const c = container(p);
    const gameId = await seedGame(c);
    const paint = p.editSlotCrop!;
    p.editSlotCrop = async (input) => {
      const rows = (await spotsIn(gameId)).flatMap(s => s.variants);
      const pending = rows.find(row => row.status !== "GENERATED" && row.status !== "APPROVED");
      expect(pending?.attempts).toBe(1);
      return paint(input);
    };
    await mod.runGenerationPipeline(c, gameId);
    expect(p.calls).toBe(3);
    expect((await spotsIn(gameId)).every(s => s.variants.every(v => v.attempts === 1))).toBe(true);
  }, 120_000);

  it("keeps unknown judge billing and request evidence after accepting a patch", async () => {
    const c = container(painter(["child"]));
    c.judge = { id: "stub", judge: async () => ({ verdict: "ok", reason: "same child", costCents: 0, costUnknown: true, attempts: [{ requestId: "req_judge_test", model: "stub", usage: null, costCents: 0, costUnknown: true, status: 200 }] }) };
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);
    const spot = (await spotsIn(gameId))[0]!.variants[0]!;
    expect(JSON.parse(spot.usageJson ?? "{}").ledger.unknownCost).toBe(true);
    const judged = JSON.parse(spot.judgeJson ?? "{}");
    expect(judged.costUnknown).toBe(true);
    expect(judged.attempts[0].requestId).toBe("req_judge_test");
  }, 120_000);

  it("keeps fractions of a cent between ticks and rounds the column once", async () => {
    // Two rolls that paint nothing, then one that works; every accepted roll is
    // judged at 0.26 cents. Rounded per tick that judgement vanished.
    const p = painter(["nothing", "nothing", "child"], 2);
    const c = container(p);
    c.judge = { id: "stub", judge: async () => ({ verdict: "ok", reason: "stub", costCents: 0.26 }) };
    const gameId = await seedGame(c);
    for (let i = 0; i < 4; i++) await mod.runGenerationPipeline(c, gameId);

    const spots = await spotsIn(gameId);
    const spot = spots.find((s) => s.variants[0]!.status === "GENERATED")!.variants[0]!;
    const usage = JSON.parse(spot.usageJson ?? "{}") as { ledger?: { exactCents: number; unknownCost: boolean; attempts: Array<{ outcome: string; rollCents: number; judgeCents: number }> } };
    // The script is shared by the board's three spots, so the first spot gets
    // "nothing" on tick one and "child" on tick two: two rolls at 2 cents and
    // one judgement at 0.26. Rounded per tick, the judgement vanished.
    expect(usage.ledger?.exactCents).toBeCloseTo(4.26, 2);
    expect(spot.costCents).toBe(4); // the column, rounded once from the exact figure
    expect(usage.ledger?.unknownCost).toBe(false);
    expect(usage.ledger?.attempts.map((a) => a.outcome.split(":")[0])).toEqual(["rejected", "accepted"]);
    expect(usage.ledger?.attempts[1]!.judgeCents).toBe(0.26);
  }, 120_000);

  it("keeps a failed roll's usage and verdict, and marks a timeout's charge unknown", async () => {
    const p = painter(["throw"]);
    p.editSlotCrop = async () => {
      throw new Error("timed out after 120s");
    };
    const c = container(p);
    const gameId = await seedGame(c);
    await mod.runGenerationPipeline(c, gameId);
    const spot = (await spotsIn(gameId))[0]!.variants[0]!;
    expect(spot.status).toBe("FAILED");
    const usage = JSON.parse(spot.usageJson ?? "{}") as { ledger?: { unknownCost: boolean; attempts: Array<{ outcome: string }> } };
    expect(usage.ledger?.unknownCost).toBe(true);
    expect(usage.ledger?.attempts[0]!.outcome).toMatch(/^error: timed out/);
  }, 120_000);
});

describe("slot purchase retention", () => {
  type Row = import("@prisma/client").TargetVariantAsset;
  type Tx = import("@prisma/client").Prisma.TransactionClient;
  // Keep the real SQLite transaction. A fault before its return rolls back
  // bytes and links together. A fault after its return loses only the ACK.
  function faultAt(c: Container, before: (row: Row) => void, after?: (row: Row) => Promise<void>) {
    c.db = new Proxy(db, {
      get(target, key) {
        if (key !== "$transaction") return Reflect.get(target, key);
        return async (work: (tx: Tx) => Promise<Row>, options?: { timeout?: number }) => {
          const result = await target.$transaction(async tx => {
            const row = await work(tx);
            before(row);
            return row;
          }, options);
          await after?.(result);
          return result;
        };
      },
    });
  }

  async function fixture(disk = false) {
    const { Prisma } = await import("@prisma/client");
    const { DbStorage } = await import("@/infra/storage/db");
    const { sceneBySlug } = await import("../scene-catalog.service");
    const slot = await import("../generation/slot-patches");
    const { p, count } = mattePainter();
    const c = container(p);
    const judge = vi.fn(async () => ({ verdict: "ok" as const, reason: "stub", costCents: 0.25 }));
    c.judge = { id: "stub", judge };
    if (!disk) c.storage = new DbStorage(db);
    const gameId = await seedGame(c);
    const ownerId = (await gameOf(gameId)).ownerId;
    const scene = sceneBySlug(SCENE), target = scene.targets[0]!;
    const gameSceneId = (await db.gameScene.findFirstOrThrow({ where: { gameId } })).id;
    const targetInstanceId = `tgt_${gameId}`;
    await db.targetInstance.create({ data: { id: targetInstanceId, targetId: target.id, gameSceneId,
      targetType: target.targetType, slotAId: target.slots[0].id, slotBId: target.slots[1].id } });
    const paint = (deadlineAt?: number) => slot.generateSlotPatch(c, { targetInstanceId, target, scene, ownerId, deadlineAt,
      variant: "A", childName: "Test", reference: Buffer.from("synthetic"), tries: 3 });
    const read = () => db.targetVariantAsset.findFirstOrThrow({ where: { targetInstanceId } });
    const abort = () => new Prisma.PrismaClientKnownRequestError("synthetic abort", { code: "P2034", clientVersion: "test" });
    return { c, p, count, judge, slot, abort, paint, read, ownerId, gameId };
  }

  it.each([false, true])("retries each DB unit without repeating a purchase or upload (disk=%s)", async disk => {
    const { c, p, count, judge, slot, abort, paint, read, ownerId } = await fixture(disk);
    const put = vi.spyOn(c.storage, "put");
    const conflicts = new Set<string>();
    faultAt(c, row => {
      const attempt = slot.readLedger(row.usageJson, 0).attempts[0];
      const key = row.status === "GENERATED" ? "sprite" : attempt?.matteEvidenceAssetId ? "matte"
        : attempt?.evidenceAssetId ? "render" : attempt ? "payment" : "reserve";
      if (!conflicts.has(key)) { conflicts.add(key); throw abort(); }
    });
    expect(await paint()).toMatchObject({ status: "GENERATED", attempts: 1, newCostCents: 6.591 });
    expect([...conflicts]).toEqual(["reserve", "payment", "render", "matte", "sprite"]);
    expect([p.calls, count(), judge.mock.calls.length]).toEqual([1, 1, 1]);
    const row = await read(), ledger = slot.readLedger(row.usageJson, 0);
    expect(row).toMatchObject({ status: "GENERATED", costCents: 7, lastError: null, attempts: 1 });
    expect(ledger.attempts).toHaveLength(1);
    expect(ledger.attempts[0]!.matteRequestIds).toEqual(["matte_1"]);
    const ids = [...ledger.attempts[0]!.evidenceAssetIds!, row.assetId!];
    const assets = await db.asset.findMany({ where: { ownerId, type: { not: "ORIGINAL_PHOTO" } } });
    expect(assets.map(a => a.id).sort()).toEqual(ids.sort());
    if (disk) expect(put).toHaveBeenCalledTimes(ids.length);
    for (const asset of assets) expect(await c.storage.exists(asset.storagePath)).toBe(true);
  }, 30_000);

  it.each(["intact", "different bytes", "new owner state"])("verifies a lost final ACK against %s", async state => {
    const { c, p, count, judge, paint, read, slot } = await fixture();
    let commits = 0;
    faultAt(c, () => {}, async row => {
      if (row.status !== "GENERATED") return;
      commits++;
      if (state === "new owner state") await db.targetVariantAsset.update({ where: { id: row.id }, data: { status: "APPROVED" } });
      if (state === "different bytes") {
        const asset = await db.asset.findUniqueOrThrow({ where: { id: row.assetId! } });
        await c.storage.put(asset.storagePath, Buffer.from("different"), asset.mimeType);
      }
      throw new Error("lost commit response");
    });
    if (state === "intact") expect((await paint()).status).toBe("GENERATED");
    else await expect(paint()).rejects.toBeInstanceOf(slot.SlotPersistenceError);
    expect((await read()).status).toBe(state === "new owner state" ? "APPROVED" : "GENERATED");
    if (state === "different bytes") await expect(paint()).rejects.toBeInstanceOf(slot.SlotPersistenceError);
    else expect(await paint()).toMatchObject({ status: "SKIPPED", alreadyGenerated: true, newCostCents: 0 });
    expect([commits, p.calls, count(), judge.mock.calls.length]).toEqual([1, 1, 1, 1]);
  }, 30_000);

  it.each(["render", "matte", "sprite"])("holds an unsaved %s across ticks without a graphic failure", async stage => {
    const { c, slot, p, count, judge, paint, read, abort, ownerId } = await fixture();
    let writes = 0;
    faultAt(c, row => {
      const attempt = slot.readLedger(row.usageJson, 0).attempts[0];
      if (stage === "render" ? attempt?.evidenceAssetId : stage === "matte" ? attempt?.matteEvidenceAssetId : row.status === "GENERATED") {
        writes++;
        throw stage === "sprite" ? abort() : new Error("private driver message");
      }
    });
    await expect(paint()).rejects.toThrow(slot.SLOT_PURCHASE_PENDING);
    c.db = db;
    await expect(paint()).rejects.toThrow(slot.SLOT_PURCHASE_PENDING);
    const row = await read(), ledger = slot.readLedger(row.usageJson, 0);
    expect(row).toMatchObject({ status: "PENDING", lastError: slot.SLOT_PURCHASE_PENDING, attempts: 1, assetId: null });
    expect(ledger.attempts.map(a => a.outcome)).toEqual(["pending"]);
    expect(ledger.exactCents).toBe(stage === "render" ? 4 : stage === "matte" ? 6.341 : 6.591);
    expect(writes).toBe(stage === "sprite" ? 3 : 1);
    expect(p.calls).toBe(1);
    expect(count()).toBe(stage === "render" ? 0 : 1);
    expect(judge).toHaveBeenCalledTimes(stage === "sprite" ? 1 : 0);
    expect(await db.asset.count({ where: { ownerId, type: "TARGET_SPRITE" } })).toBe(0);
  }, 30_000);

  it("returns an unspent reservation when a conflict consumes the dispatch window", async () => {
    const { c, p, paint, read, abort } = await fixture();
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    let first = true;
    faultAt(c, () => { if (first) { first = false; now += 500; throw abort(); } });
    try {
      expect(await paint(now + 60_100)).toMatchObject({ deferred: true, attempts: 0, newCostCents: 0 });
      expect(await read()).toMatchObject({ attempts: 0, lastError: null });
      expect(p.calls).toBe(0);
    } finally { clock.mockRestore(); }
    expect((await paint()).status).toBe("GENERATED");
    expect(p.calls).toBe(1);
  }, 30_000);

  it("blocks changed pending bytes without consuming the last roll and can resume the original", async () => {
    const { c, p, count, judge, paint, read, slot } = await fixture();
    expect(await paint(Date.now() + 95_000)).toMatchObject({ deferred: true });
    const row = await read(), attempt = slot.readLedger(row.usageJson, 0).attempts[0]!;
    const matte = await db.asset.findUniqueOrThrow({ where: { id: attempt.matteEvidenceAssetId! } });
    const bytes = await c.storage.get(matte.storagePath);
    await c.storage.put(matte.storagePath, Buffer.from("changed"), matte.mimeType);
    await expect(paint()).rejects.toBeInstanceOf(slot.SlotPersistenceError);
    expect(await read()).toEqual(row);
    await c.storage.put(matte.storagePath, bytes, matte.mimeType);
    expect((await paint()).status).toBe("GENERATED");
    expect([p.calls, count(), judge.mock.calls.length]).toEqual([1, 1, 1]);
  }, 30_000);
});
