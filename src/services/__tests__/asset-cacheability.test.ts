import { describe, expect, it, vi } from "vitest";
import { readAsset, signedAssetUrl } from "../asset.service";
import type { Container } from "../container";
import { GET } from "@/app/api/assets/[assetId]/route";
import { adventureFixture } from "@/domain/adventure/__tests__/fixture";
import { SOURCE_CROWN_RETURN_CONTRACTS } from "@/domain/scene/source-crown-return";
import { boardConditioningHash as hash } from "../generation/board-conditioned-source";
import { sha256Bytes } from "../generation/fixed-sprite";

const routeSession = vi.hoisted(() => ({ container: vi.fn(), user: vi.fn(), guestMedia: vi.fn(), appEnv: "production" }));
vi.mock("@/lib/env", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/env")>(), env: () => ({ APP_ENV: routeSession.appEnv }) }));
vi.mock("@/services/container", () => ({ getContainer: routeSession.container }));
vi.mock("@/lib/server/qa-access", () => ({ qaAccessDenied: async () => null }));
vi.mock("@/lib/server/session", () => ({ currentUser: routeSession.user, isAdminEmail: (email?: string) => email === "synthetic-admin@example.test" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("../guest-sharing.service", async importOriginal => ({
  ...await importOriginal<typeof import("../guest-sharing.service")>(), guestMedia: routeSession.guestMedia,
}));

/**
 * A private photograph of a child must never be stored by a browser, whatever
 * the URL happened to carry.
 */

const SECRET = "test-only-session-secret-not-a-real-one";
const bytes = Buffer.from("pretend-png");

type AssetDbFixture = {
  job?: Record<string, unknown>; rows?: Record<string, unknown>[]; audits?: Map<string, unknown>;
  read?: <T>(result: T) => Promise<T>;
};

function container(asset: Record<string, unknown>, game: Record<string, unknown> | null = null, fixture: AssetDbFixture = {}): Container {
  const read = fixture.read ?? (async <T>(result: T) => result);
  const tx = {
    $executeRaw: async () => 0,
    asset: { findUnique: () => read(asset) }, game: { findUnique: () => read(game) },
    generationJob: { findUnique: () => read(fixture.job ?? null) },
    targetVariantAsset: { findMany: ({ where }: { where: { status?: string } }) =>
      read((fixture.rows ?? []).filter(row => !where.status || row.status === where.status)) },
    auditLog: { findUnique: ({ where }: { where: { id: string } }) => read(fixture.audits?.get(where.id) ?? null) },
  };
  return {
    secret: SECRET,
    appUrl: "https://example.test",
    db: { ...tx, $transaction: (run: (tx: unknown) => Promise<unknown>) => run(tx) },
    storage: { get: async () => bytes },
  } as unknown as Container;
}

function r4Hold() {
  const gameId = "synthetic-game", now = new Date();
  const scenes = Array.from({ length: 9 }, (_, i) => ({ id: `scene-${i}`, sceneVersion: 13, sceneSlug: `board-${i}` }));
  const game = { id: gameId, status: "TARGETS_GENERATING", ownerId: "u1", styleVersion: "local-patch-world-v1", packageTier: "ONE_WORLD",
    configJson: null, paidAt: now, scenes, childProfile: { id: "synthetic-child", ownerId: "u1", identityAssetId: "synthetic-sheet" as string | null },
    orders: [{ id: "synthetic-order", userId: "u1", paymentStatus: "PAID", paidAt: now, provider: "payplus", providerPaymentId: "synthetic-payment" }] };
  const rows = Array.from({ length: 27 }, (_, i) => ({ id: `variant-${i}`, assetId: i === 0 ? gameAsset.id : `sibling-${i}`,
    provider: "local-patch", attempts: 3, status: i === 0 ? "FAILED" : "GENERATED",
    judgeJson: '{"reviewState":"board-review-complete","qualityDisposition":{"state":"acceptable"}}',
    targetInstance: { gameSceneId: scenes[Math.floor(i / 3)]!.id, targetId: `target-${i}` } }));
  const job = { id: `job_${gameId}`, gameId, status: "FAILED", currentStep: "local-patch:recovery-exhausted" };
  return { game, rows, job };
}

function crownFixture() {
  const gameId = "synthetic-crown-game", config = adventureFixture(3).config;
  const { adventure: _book, ...baseConfig } = config;
  const proof = "e".repeat(64), originalSha = sha256Bytes(bytes);
  const selected = SOURCE_CROWN_RETURN_CONTRACTS.map((contract, i) => {
    const rowId = `crown-row-${i}`, candidateAssetId = `crown-new-${i}`;
    return { hideId: contract.hideId, boardId: contract.boardId, targetId: "hide-3", sceneId: `crown-scene-${i}`, rowId,
      targetInstanceId: `crown-target-${i}`, attempt: 1, candidateAssetId, candidateImageSha256: proof,
      candidateGeometry: { rectJson: "{}", hitRectJson: "{}", headAnchorJson: "{}" },
      correction: { version: "source-crown-return/v1", contractSha256: hash(contract), parentSha256: proof, gameId, rowId, attempt: 1,
        sourceRequestKey: `${contract.hideId}:render:1`, sourceFingerprint: proof, sourcePayloadSha256: proof, normalizedRawSha256: proof,
        sourcePngSha256: proof, baselineImageSha256: originalSha, imageSha256: proof, identitySha256: proof, returned: contract.returned,
        outsideReturnChangedPixels: 0, unchangedBelowTop: contract.parentReturned.top + 12, changedBelowBandPixels: 0 },
      originalInput: { gameId, sceneVersion: 13, hideId: contract.hideId, variantId: rowId, attempts: 1, identityAssetId: "synthetic-sheet",
        identitySha256: proof, assetId: i === 0 ? gameAsset.id : "other-original", imageSha256: originalSha, geometrySha256: proof, judgeJson: "{}" } };
  });
  const makeConfig = (before: boolean) => JSON.stringify({ ...baseConfig, gameId, scenes: selected.map(p => {
    const scene = structuredClone(baseConfig.scenes[0]!);
    scene.slug = p.boardId;
    const target = scene.targets[2]!;
    target.id = p.targetId;
    target.sprite = { kind: "image", url: `/api/assets/${before ? p.originalInput.assetId : p.candidateAssetId}`, width: 512, height: 768 };
    delete target.spriteByVariant;
    return scene;
  }) });
  const before = makeConfig(true), after = makeConfig(false), version = "published-crown-repair/v1";
  const body = { version, gameId, operatorId: "u1", ownerId: "u1", identityAssetId: "synthetic-sheet", identitySha256: proof, ageYears: 6,
    worldCapMicroUsd: 4_000_000, automaticBudgetExtension: false, originalConfigSha256: sha256Bytes(Buffer.from(before)), jobStateSha256: proof,
    selected, protectedRows: Array.from({ length: 25 }, (_, i) => ({ rowId: `protected-${i}`, rowSha256: proof })), createdAt: new Date().toISOString() };
  const authorizationSha256 = hash(body), stateId = `aud_published_crown_state_${hash(gameId)}`;
  const audits = new Map<string, unknown>([
    [`aud_published_crown_${hash(gameId)}`, { action: "generation:published-crown-repair/v1", actorType: "ADMIN", actorId: "u1", entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ ...body, authorizationSha256 }) }],
    [stateId, { action: "generation:published-crown-repair-state/v1", actorType: "SYSTEM", actorId: null, entityType: "Game", entityId: gameId,
      metaJson: JSON.stringify({ version, authorizationSha256, phase: "committed", reason: null, configSha256: sha256Bytes(Buffer.from(after)) }) }],
  ]);
  const game = { id: gameId, ownerId: "u1", status: "DELIVERED", styleVersion: "local-patch-world-v1", configJson: before, deletedAt: null as Date | null };
  const asset = { ...gameAsset, type: "TARGET_SPRITE", provider: "local-patch", providerRequestId: gameId, deletedAt: null as Date | null };
  return { game, asset, audits, after, stateId };
}

const gameAsset = { id: "a_game", status: "READY", visibility: "GAME", ownerId: "u1", storagePath: "p", mimeType: "image/png" };
const privateAsset = { id: "a_priv", status: "READY", visibility: "PRIVATE", ownerId: "u1", storagePath: "p", mimeType: "image/jpeg" };

/** The signature the play config would carry, as the product makes it. */
function signatureFor(assetId: string) {
  const signed = new URL(signedAssetUrl(container(gameAsset), assetId), "https://example.test");
  return { signature: signed.searchParams.get("s"), expires: signed.searchParams.get("e") };
}

describe("whether an asset's bytes may be cached", () => {
  it("serves a signed published drawing without reading a logged-in player's session", async () => {
    const { game, asset } = crownFixture(), c = container(asset, game);
    routeSession.container.mockReturnValue(c);
    routeSession.user.mockClear().mockResolvedValue({ id: "u1", email: "synthetic-customer@example.test" });
    const response = await GET(new Request(new URL(signedAssetUrl(c, asset.id), c.appUrl)), {
      params: Promise.resolve({ assetId: asset.id }),
    });
    expect(response.status).toBe(200);
    expect(routeSession.user).not.toHaveBeenCalled();
  });

  it("queues a 27-image Postgres-backed burst instead of opening concurrent asset reads", async () => {
    const { game, asset } = crownFixture();
    let active = 0, peak = 0;
    const base = container(asset, game, { async read(result) {
      peak = Math.max(peak, ++active);
      try {
        await Promise.resolve();
        return result;
      } finally { active--; }
    } });
    const c: Container = { ...base, databaseUrl: "postgresql://fixture.invalid/postgres?schema=app" };
    const find = vi.spyOn(c.db.asset, "findUnique");
    routeSession.container.mockReturnValue(c);
    routeSession.user.mockResolvedValue(null);
    const url = new URL(signedAssetUrl(c, asset.id), c.appUrl);
    const responses = await Promise.all(Array.from({ length: 27 }, () =>
      GET(new Request(url), { params: Promise.resolve({ assetId: asset.id }) })));
    expect(responses.map(response => response.status)).toEqual(Array(27).fill(200));
    expect(find).toHaveBeenCalledTimes(27);
    expect(peak).toBe(1);
  });

  it("does not fan out DB reads inside a protected diagnostic request", async () => {
    // Load the diagnostic module before applying real time limits to fake DB reads.
    await import("../generation/one-hide-owner-recovery");
    const { game, ...fixture } = r4Hold();
    const asset = { ...gameAsset, type: "TARGET_SPRITE", provider: "local-patch", providerRequestId: game.id };
    let active = 0, peak = 0;
    const base = container(asset, game, { ...fixture, async read(result) {
      peak = Math.max(peak, ++active);
      try {
        await Promise.resolve();
        return result;
      } finally { active--; }
    } });
    const c: Container = { ...base, databaseUrl: "postgresql://fixture.invalid/postgres?schema=app" };
    vi.spyOn(c.storage, "get");
    routeSession.container.mockReturnValue(c);
    routeSession.user.mockResolvedValue({ id: "qa-admin", email: "synthetic-admin@example.test" });
    const response = await GET(new Request(`${c.appUrl}/api/assets/${asset.id}`), {
      params: Promise.resolve({ assetId: asset.id }),
    });
    expect(response.status).toBe(404);
    expect(c.storage.get).not.toHaveBeenCalled();
    expect(peak).toBe(1);
  });

  it("keeps the browser cache private and caps it at the remaining signature lifetime", async () => {
    const c = container(gameAsset);
    routeSession.container.mockReturnValue(c);
    routeSession.user.mockResolvedValue(null);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const url = new URL(signedAssetUrl(c, gameAsset.id, 25), c.appUrl);
      const response = await GET(new Request(url), { params: Promise.resolve({ assetId: gameAsset.id }) });
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, max-age=25, immutable");
    } finally { clock.mockRestore(); }
  });

  it("does not cache a published signed image when the QA gate is enabled", async () => {
    const c = container(gameAsset);
    routeSession.container.mockReturnValue(c);
    routeSession.appEnv = "qa";
    try {
      const response = await GET(new Request(new URL(signedAssetUrl(c, gameAsset.id), c.appUrl)), {
        params: Promise.resolve({ assetId: gameAsset.id }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    } finally { routeSession.appEnv = "production"; }
  });

  it("returns a retryable response to a guest and a regular player stuck behind a slow read", async () => {
    vi.useFakeTimers();
    const c = { ...container(gameAsset), databaseUrl: "postgresql://fixture.invalid/postgres?schema=app" };
    routeSession.container.mockReturnValue(c);
    routeSession.guestMedia.mockClear().mockResolvedValue({ bytes, mimeType: "image/png" });
    let finishRead!: () => void;
    const blocked = new Promise<void>(resolve => { finishRead = resolve; });
    vi.spyOn(c.storage, "get").mockImplementationOnce(async () => { await blocked; return bytes; });
    const params = Promise.resolve({ assetId: gameAsset.id });
    const signed = new Request(new URL(signedAssetUrl(c, gameAsset.id), c.appUrl));
    const guest = new URL(`/api/assets/${gameAsset.id}`, c.appUrl);
    guest.search = new URLSearchParams({ guestShare: `gsr_${"a".repeat(20)}`,
      guestParticipant: `gpt_${"b".repeat(20)}`, guestProof: "x".repeat(43) }).toString();
    try {
      const first = GET(signed, { params });
      await vi.advanceTimersByTimeAsync(10);
      const waitingGuest = GET(new Request(guest), { params });
      const waitingPlayer = GET(signed, { params });
      const answered = vi.fn();
      const responses = Promise.all([first, waitingGuest, waitingPlayer]);
      void responses.then(answered);
      await vi.advanceTimersByTimeAsync(4_000);
      const answeredEarly = answered.mock.calls.length;
      finishRead();
      const results = await responses;
      expect(answeredEarly).toBe(1);
      expect(results.map(response => [response.status, response.headers.get("Cache-Control")])).toEqual(
        Array.from({ length: 3 }, () => [503, "private, no-store"]),
      );
      expect(routeSession.guestMedia).not.toHaveBeenCalled();
    } finally { finishRead(); vi.useRealTimers(); }
  });

  it.each(["TARGET_SPRITE", "REJECTED_PATCH"])("keeps an R4-bound unpublished %s off the general route", async type => {
    const { game, ...fixture } = r4Hold();
    const c = container({ ...gameAsset, type, provider: "local-patch", providerRequestId: game.id }, game, fixture);
    const get = vi.spyOn(c.storage, "get");
    routeSession.container.mockReturnValue(c);
    for (const [user, url] of [
      [{ id: "u1", email: "synthetic-customer@example.test" }, `/api/assets/${gameAsset.id}`],
      [{ id: "another-admin", email: "synthetic-admin@example.test" }, `/api/assets/${gameAsset.id}`],
      [null, signedAssetUrl(c, gameAsset.id)],
    ] as const) {
      routeSession.user.mockResolvedValue(user);
      const response = await GET(new Request(new URL(url, c.appUrl)), { params: Promise.resolve({ assetId: gameAsset.id }) });
      expect(response.status).toBe(404);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["TARGET_SPRITE", "REJECTED_PATCH"])("keeps authorized diagnostics for a non-R4 %s", async type => {
    const { game, ...fixture } = r4Hold();
    const c = container({ ...gameAsset, type, provider: "local-patch", providerRequestId: game.id }, game,
      { ...fixture, job: { ...fixture.job, currentStep: "local-patch:review" } });
    routeSession.container.mockReturnValue(c);
    routeSession.user.mockResolvedValue({ id: "qa-admin", email: "synthetic-admin@example.test" });
    const response = await GET(new Request(`${c.appUrl}/api/assets/${gameAsset.id}`), { params: Promise.resolve({ assetId: gameAsset.id }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });

  it.each([
    ["qa", "local-patch:one-hide-awaiting-owner", "refund"],
    ["production", "local-patch:recovery-exhausted", "refund"],
    ["production", "local-patch:recovery-exhausted", "identity"],
  ])("keeps the held hide private in %s with %s after %s while its unrelated sibling stays diagnosable", async (appEnv, currentStep, change) => {
    const { game, job, rows } = r4Hold();
    const asset = { ...gameAsset, type: "TARGET_SPRITE", provider: "local-patch", providerRequestId: game.id };
    const c = container(asset, game, { rows, job: { ...job, currentStep } });
    routeSession.container.mockReturnValue(c);
    routeSession.user.mockResolvedValue({ id: "qa-admin", email: "synthetic-admin@example.test" });
    const request = () => GET(new Request(`${c.appUrl}/api/assets/${asset.id}`), { params: Promise.resolve({ assetId: asset.id }) });
    routeSession.appEnv = appEnv;
    try {
      expect((await request()).status).toBe(404);
      if (change === "refund") game.orders[0]!.paymentStatus = "REFUNDED";
      else game.childProfile.identityAssetId = null;
      expect((await request()).status).toBe(404);
      asset.id = "sibling-1";
      expect((await request()).status).toBe(200);
    } finally { routeSession.appEnv = "production"; }
  });

  it("still serves a valid signed Crown original after replacement, until its publication proof or asset is revoked", async () => {
    const { game, asset, audits, after, stateId } = crownFixture(), c = container(asset, game, { audits });
    routeSession.container.mockReturnValue(c);
    routeSession.user.mockResolvedValue(null);
    const request = () => GET(new Request(new URL(signedAssetUrl(c, asset.id), c.appUrl)), { params: Promise.resolve({ assetId: asset.id }) });
    expect((await request()).status).toBe(200);
    game.configJson = after;
    const previous = await request();
    expect(previous.status).toBe(200);
    expect(Buffer.from(await previous.arrayBuffer())).toEqual(bytes);
    const state = audits.get(stateId);
    audits.delete(stateId);
    expect((await request()).status).toBe(404);
    audits.set(stateId, state);
    asset.deletedAt = new Date();
    expect((await request()).status).toBe(404);
  });

  it("lets a GAME asset with a signature that verifies be cached", async () => {
    const { signature, expires } = signatureFor("a_game");
    const result = await readAsset(container(gameAsset), "a_game", { userId: null, isAdmin: false, signature, expires });
    expect("error" in result).toBe(false);
    expect((result as { cacheable: boolean }).cacheable).toBe(true);
  });

  it("never caches a PRIVATE asset, even for its owner and even with a query", async () => {
    // The route used to choose the header by whether `?s=` was present, so an
    // owner fetching their child's photograph with any such parameter got it
    // back immutable for a day - kept after signing out, and after deletion.
    for (const viewer of [
      { userId: "u1", isAdmin: false, signature: null, expires: null },
      { userId: "u1", isAdmin: false, signature: "not-a-real-signature", expires: "9999999999" },
      { userId: null, isAdmin: true, signature: "not-a-real-signature", expires: "9999999999" },
    ]) {
      const result = await readAsset(container(privateAsset), "a_priv", viewer);
      expect("error" in result).toBe(false);
      expect((result as { cacheable: boolean }).cacheable).toBe(false);
    }
  });

  it("does not cache a GAME asset reached by owning it rather than by a signature", async () => {
    // Access and cacheability are different questions: the owner may read it,
    // but nothing about that says a shared browser may keep the bytes.
    const result = await readAsset(container(gameAsset), "a_game", { userId: "u1", isAdmin: false, signature: null, expires: null });
    expect((result as { cacheable: boolean }).cacheable).toBe(false);
  });

  it("still refuses a deleted asset outright", async () => {
    const result = await readAsset(container({ ...privateAsset, status: "DELETED" }), "a_priv", { userId: "u1", isAdmin: true, signature: null, expires: null });
    expect(result).toEqual({ error: 404 });
  });
});
