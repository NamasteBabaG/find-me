import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Container } from "../container";

/**
 * engine-launch/v1 at the service boundary. Synthetic settings, ids and orders only; nothing here reaches a
 * provider or a database. env() is replaced with plain settings so a launched production can be described
 * without a qualified payment provider (env() itself refuses that boot, see production-invariants.test.ts).
 */
const f = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock("@/lib/env", async original => ({ ...await original<typeof import("@/lib/env")>(), env: () => f.settings,
  spendGuard: () => ({ appEnv: f.settings.APP_ENV, realGeneration: true, testers: ["tester@example.invalid"] }) }));
import { engineEnvironment, engineLaunched } from "@/lib/engine-env";
import { newDraftStyleVersion } from "../create-flow.service";
import { LOCAL_PATCH_STYLE } from "../generation/local-patch-world";
import { localPatchOwnerMaySpend } from "../generation/local-patch-spend-pause";
import { leanReleaseQualified } from "../generation/lean-release";
import { lowPainterQualified, sunburstPainterQualified } from "../generation/painter-release";
import { detectivesOperationalQualified } from "@/domain/generation/detectives-operational-policy";
import { readBoardWizardBudgetAuthority } from "../generation/board-conditioned-wizard";
import { DUAL_VISUAL_REVIEW_V3 } from "../generation/visual-review-release";
import type { SpendOrder } from "@/domain/spend-policy";
import { CHILD_PROVIDER_GRANT } from "@/domain/generation/child-provider-grant";

const PRODUCTION_OFF = { APP_ENV: "production", ENGINE_RELEASE: "off" };
const LAUNCHED = { APP_ENV: "production", ENGINE_RELEASE: "launch-v1" };
beforeEach(() => { f.settings = { ...PRODUCTION_OFF }; });

describe("the switch, read at the service boundary", () => {
  it.each<[Record<string, unknown>, boolean, boolean]>([
    [{ APP_ENV: "qa" }, true, false],
    [{ APP_ENV: "qa", ENGINE_RELEASE: "launch-v1" }, true, false],
    [PRODUCTION_OFF, false, false],
    [LAUNCHED, true, true],
    [{ APP_ENV: "development", ENGINE_RELEASE: "launch-v1" }, false, false],
  ])("%j: engine %s, launched %s", (settings, engine, launched) => {
    f.settings = settings;
    expect(engineEnvironment()).toBe(engine);
    expect(engineLaunched()).toBe(launched);
  });

  it("gives a new draft the engine only on QA or a launched production; otherwise none, and nothing is sold", () => {
    expect(newDraftStyleVersion()).toBe("");
    f.settings = { APP_ENV: "development" }; expect(newDraftStyleVersion()).toBe("");
    f.settings = { APP_ENV: "qa" }; expect(newDraftStyleVersion()).toBe(LOCAL_PATCH_STYLE);
  });

  it("gives a launched production draft the engine only under the production enrollment authority (image26-production/v1)", () => {
    // The face-crop launch without the authority would have thrown at the identity pin: it now sells no engine instead.
    f.settings = LAUNCHED; expect(newDraftStyleVersion()).toBe("");
    const enrolled = { ...LAUNCHED, ENGINE_IMAGE26_RELEASE: "prod-v1", PAYMENT_PROVIDER: "payplus", PAYPLUS_ENVIRONMENT: "live",
      LOCAL_PATCH_IDENTITY_SOURCE: "face-crop-v1", LOCAL_PATCH_IDENTITY_REVIEW: "soft-v1", GENERATION_PROVIDER: "openai",
      GENERATION_MODEL: "gpt-image-2.6-sunburst", GENERATION_ENABLED: "on", STORAGE_PROVIDER: "db" };
    try {
      vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
      f.settings = enrolled; expect(newDraftStyleVersion()).toBe(LOCAL_PATCH_STYLE);
      f.settings = { ...enrolled, ENGINE_IMAGE26_RELEASE: "off" }; expect(newDraftStyleVersion()).toBe("");
      f.settings = enrolled; vi.stubEnv("CHILD_PROVIDER_GRANT", ""); expect(newDraftStyleVersion()).toBe("");
    } finally { vi.unstubAllEnvs(); }
  });

  it("qualifies the lean release, Sunburst and the operational policies for a launch, and LOW never", () => {
    const configuration = { promptRelease: "v19", reviewRelease: DUAL_VISUAL_REVIEW_V3 };
    for (const [appEnv, launch, expected] of [["qa", undefined, true], ["production", true, true], ["production", false, false], ["production", undefined, false]] as const) {
      expect(leanReleaseQualified({ appEnv, launch, ...configuration })).toBe(expected);
      expect(sunburstPainterQualified({ appEnv, launch, ...configuration })).toBe(expected);
      expect(detectivesOperationalQualified({ appEnv, launch, promptRelease: "v19", identitySource: "full-source-v1",
        reviewRelease: DUAL_VISUAL_REVIEW_V3, leanRelease: "local-patch-lean/v1" })).toBe(expected);
    }
    expect(lowPainterQualified({ appEnv: "production", ...configuration })).toBe(false);
    expect(leanReleaseQualified({ appEnv: "production", launch: true, promptRelease: "v18", reviewRelease: DUAL_VISUAL_REVIEW_V3 })).toBe(false);
  });
});

describe("who may spend on a launched production world", () => {
  const order: SpendOrder = { userId: "usr_owner", provider: "synthetic-hosted", providerPaymentId: "sale_synthetic", paymentStatus: "PAID", paidAt: new Date("2026-11-26T10:00:00Z"), refundedAt: null };
  function container(orders: SpendOrder[], storage = "db") {
    const user = vi.fn(async () => ({ email: "tester@example.invalid" }));
    const findMany = vi.fn(async () => orders);
    return { c: { db: { user: { findUnique: user }, order: { findMany } }, storage: { id: storage } } as unknown as Pick<Container, "db" | "storage">, user, findMany };
  }

  it("is the owner of a world with a paid, unrefunded order: never a tester list", async () => {
    f.settings = LAUNCHED;
    const paid = container([order]);
    expect(await localPatchOwnerMaySpend(paid.c, "usr_owner", "game_synthetic")).toBe(true);
    expect(paid.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { gameId: "game_synthetic" } }));
    expect(paid.user).not.toHaveBeenCalled();
  });

  it("is nobody for an unpaid, refunded or unnamed world, or without durable storage", async () => {
    f.settings = LAUNCHED;
    expect(await localPatchOwnerMaySpend(container([{ ...order, paymentStatus: "PENDING", paidAt: null }]).c, "usr_owner", "game_synthetic")).toBe(false);
    expect(await localPatchOwnerMaySpend(container([{ ...order, provider: "mock" }]).c, "usr_owner", "game_synthetic")).toBe(false);
    expect(await localPatchOwnerMaySpend(container([{ ...order, providerPaymentId: null }]).c, "usr_owner", "game_synthetic")).toBe(false);
    expect(await localPatchOwnerMaySpend(container([{ ...order, refundedAt: new Date() }]).c, "usr_owner", "game_synthetic")).toBe(false);
    expect(await localPatchOwnerMaySpend(container([order]).c, "usr_owner")).toBe(false);
    expect(await localPatchOwnerMaySpend(container([order], "local").c, "usr_owner", "game_synthetic")).toBe(false);
    expect(await localPatchOwnerMaySpend(container([order]).c, "usr_someone_else", "game_synthetic")).toBe(false);
  });

  it("is nobody in a production that did not launch, even with a paid order", async () => {
    const paid = container([order]);
    expect(await localPatchOwnerMaySpend(paid.c, "usr_owner", "game_synthetic")).toBe(false);
    expect(paid.findMany).not.toHaveBeenCalled();
  });

  it("is QA's tester list on QA, exactly as before", async () => {
    f.settings = { APP_ENV: "qa" };
    const qa = container([]);
    expect(await localPatchOwnerMaySpend(qa.c, "usr_owner", "game_synthetic")).toBe(true);
    expect(qa.findMany).not.toHaveBeenCalled();
  });
});

describe("the world's ceiling in a launched production", () => {
  it("reads no QA grant or extension, and falls back to the default ceiling instead of throwing", async () => {
    f.settings = LAUNCHED;
    const findUnique = vi.fn(async () => null);
    const c = { db: { auditLog: { findUnique }, game: { findUnique: vi.fn(async () => null) } }, storage: { id: "db" } } as unknown as Container;
    await expect(readBoardWizardBudgetAuthority(c, "game_synthetic:board-wizard")).resolves.toBeNull();
  });
});

describe("operator isolation", () => {
  /** Every file that reads the launch. Adding one is a decision a reviewer must see, not a side effect. */
  const LAUNCH_READERS = [
    "app/api/games/[gameId]/status/route.ts",
    "app/api/health/route.ts",
    "domain/generation/detectives-operational-policy.ts",
    // image26-production/v1: the enrollment authority reads the image26 switch requirements (pure domain).
    "domain/generation/enrollment-authority.ts",
    "lib/engine-env.ts",
    "services/container.ts",
    "services/create-flow.service.ts",
    "services/generation/board-conditioned-wizard.ts",
    "services/generation/board-wizard-identity-lifecycle.ts",
    "services/generation/detectives-operational-policy.ts",
    "services/generation/explorers-operational-policy.ts",
    "services/generation/identity-reason-recovery.ts",
    "services/generation/identity-source-release.ts",
    // image26-production/v1: photo intake and the checkout seal ask whether the enrolled authority still holds.
    "services/generation/image26-enrollment.ts",
    // image26-production/v1 (enrollment step 5): the production admission's final financial check and the identity
    // review's re-bind ask whether the enrolled authority still holds. No spend grant, no operator capability.
    "services/generation/board-wizard-identity-gate.ts",
    "services/generation/image26-financial.ts",
    "services/generation/kingdom-generation-release.ts",
    "services/generation/lean-release.ts",
    "services/generation/local-patch-pending-image.ts",
    "services/generation/local-patch-player-review.ts",
    "services/generation/local-patch-spend-pause.ts",
    "services/generation/painter-release.ts",
    "services/generation/pipeline.ts",
    // The ordinary worker's free corrections, each with its publication check, and its read-only answer reader
    // (no provider call, no grant).
    "services/generation/bound-source-neighbor-reading.ts",
    "services/generation/prop-join-repair.ts",
    // Ordinary three-shot recovery checks the launched engine before a
    // budgeted comparison. It grants no spend or operator capability.
    "services/generation/retained-trio.ts",
    "services/generation/retained-window-recovery.ts",
    "services/generation/source-body-gap.ts",
    "services/generation/source-crown-pixels.ts",
    "services/generation/source-family-scope.ts",
    "services/generation/source-placement-release.ts",
    "services/generation/world-cost-rule.ts",
  ];
  const root = path.resolve(__dirname, "../..");
  const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(full);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
  const readers = sources(root).filter(file => /engine-env|engine-release/.test(readFileSync(file, "utf8")))
    .map(file => path.relative(root, file).split(path.sep).join("/")).filter(file => file !== "domain/generation/engine-release.ts").sort();

  it("is read by exactly the engine's own gates", () => {
    expect(readers).toEqual([...LAUNCH_READERS, "lib/env.ts"].sort());
  });

  it("never reaches an operator tool, a budget grant, a QA route or the QA gate", () => {
    const operator = /^app\/(admin|qa|qa-review)\/|^app\/api\/(admin|qa)\/|^app\/api\/jobs\/|qa-five-dollar|qa-completion|qa-sunburst|completion-budget|capacity-recovery|budget-extension|budget-recovery|local-patch-qa-budget|qa-access|quality-channel|qa-world-budget/;
    expect(readers.filter(file => operator.test(file))).toEqual([]);
  });
});
