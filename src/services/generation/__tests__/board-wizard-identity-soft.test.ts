import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { CasWorldBudgetRepository, type AtomicWorldBudgetStore } from "../../../infra/db/world-budget-repository";
import { OpenAiIdentityStyleReviewer } from "../../../infra/generation/identity-style-reviewer";
import { IDENTITY_FEATURES, SHEET_CHECKS, SOFT_IDENTITY_GATE_VERSION, SOFT_IDENTITY_POLICY_V2, SOFT_IDENTITY_RESPONSE_FORMAT, softIdentityPrompt } from "../../../domain/generation/identity-sheet-decision";
import { FACE_CROP, FACE_IDENTITY26 } from "../../../domain/generation/child-image-policy";
import { PRODUCTION_IMAGE26 } from "../../../domain/generation/enrollment-authority";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { directIdentityPrompts26, syntheticDirectPrompts26 } from "../../../domain/generation/identity-recovery26";
import type { WorldBudgetSnapshot } from "../world-budget";
import { boardWizardBudget } from "../board-wizard-budget";
import { OWNER_SHEET_ACTION, OWNER_SHEET_DECIDED, ownerSheetId, type OwnerSheetChoice } from "../owner-sheet-record";
import { identityGateReceiptOf, identityGateReceiptSchema, identityReceiptReadyForPublication, reviewBoardWizardIdentity, validateIdentityGateBill, type IdentityProvenance } from "../board-wizard-identity-gate";
import { identityReviewPolicyAuditId, identityReviewPolicyReceipt, IDENTITY_REVIEW_POLICY_ACTION, identitySourceAuditId, identitySourceReceipt, IDENTITY_SOURCE_ACTION } from "../identity-source-release";
import { boardConditioningHash } from "../board-conditioned-source";
import { sha256Bytes } from "../fixed-sprite";

const GAME = "synthetic-soft-game";
type Patch = { visibility?: string; features?: Record<string, string>; checks?: Record<string, string> };
const softAnswer = (patch: Patch = {}) => ({
  sourcePhoto: { visibility: patch.visibility ?? "clear", note: "Synthetic: complete face visible." },
  features: Object.fromEntries(IDENTITY_FEATURES.map(f => [f, { source: "synthetic photo " + f, sheet: "synthetic sheet " + f, match: patch.features?.[f] ?? "same" }])),
  checks: Object.fromEntries(SHEET_CHECKS.map(k => [k, { severity: patch.checks?.[k] ?? "none", note: "synthetic " + k }])),
  fixes: [], reason: "Synthetic correspondence summary; no visual quality claim.",
});
const v5Answer = (identity = "pass") => ({ checks: { identity, age: "pass", paintedStyle: "pass", sheetLayout: "pass", sourceFaceVisible: "pass", facialVolume: "pass", viewConsistency: "pass" },
  reason: "Synthetic whole-face, painted-volume and cross-view evidence, not an art acceptance" });
const body = (content: unknown, message: Record<string, unknown> = {}) => ({ model: "gpt-6.1-sol", service_tier: "default", usage: { prompt_tokens: 2000, completion_tokens: 400, total_tokens: 2400 },
  choices: [{ finish_reason: "stop", message: { content: typeof content === "string" ? content : JSON.stringify(content), ...message } }] });

const TRIAL = "synthetictrial00001";
/** The exact face-crop trial pin pinIdentitySourceRelease writes (same key order). */
const faceSourceReceipt = (gameId: string) => ({ ...identitySourceReceipt(gameId), source: FACE_CROP, promptVersion: FACE_IDENTITY26.prompt,
  identityContract: FACE_IDENTITY26, trial: TRIAL });
/** The exact production pin (same key order): a face crop, no trial, under the child-provider grant. */
const productionSourceReceipt = (gameId: string) => ({ ...identitySourceReceipt(gameId), source: FACE_CROP, promptVersion: FACE_IDENTITY26.prompt,
  identityContract: FACE_IDENTITY26, trial: null, authority: "production", release: PRODUCTION_IMAGE26, grant: CHILD_PROVIDER_GRANT.version });
async function fixture(opts: { soft?: boolean; v2?: boolean; face?: boolean; production?: boolean; content?: unknown; message?: Record<string, unknown>; pinRow?: Record<string, unknown>; grants?: OwnerSheetChoice[] } = {}) {
  let snapshot: { revision: number; snapshot: WorldBudgetSnapshot } | null = null;
  const store: AtomicWorldBudgetStore = {
    read: async () => structuredClone(snapshot),
    insertIfAbsent: async (_id, s) => { if (snapshot) return false; snapshot = { revision: 0, snapshot: structuredClone(s) }; return true; },
    compareAndSwap: async (_id, revision, s) => { if (!snapshot || snapshot.revision !== revision) return false; snapshot = { revision: revision + 1, snapshot: structuredClone(s) }; return true; },
  };
  const budget = boardWizardBudget(new CasWorldBudgetRepository(store)), rows: { metaJson: string }[] = [];
  const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: "#597381" } }).png().toBuffer();
  const policyRow = { id: identityReviewPolicyAuditId(GAME), actorType: "SYSTEM", actorId: null, action: IDENTITY_REVIEW_POLICY_ACTION,
    entityType: "Game", entityId: GAME, metaJson: JSON.stringify(identityReviewPolicyReceipt(GAME, opts.v2 ? "soft-v2" : "soft-v1")), ...opts.pinRow };
  const sourceRow = { id: identitySourceAuditId(GAME), actorType: "SYSTEM", actorId: null, action: IDENTITY_SOURCE_ACTION,
    entityType: "Game", entityId: GAME, metaJson: JSON.stringify(opts.production ? productionSourceReceipt(GAME) : opts.face ? faceSourceReceipt(GAME) : identitySourceReceipt(GAME)) };
  const granted = new Map((opts.grants ?? []).map(choice => [ownerSheetId(choice), { id: ownerSheetId(choice), actorType: "SYSTEM", actorId: null,
    action: choice.decision ? OWNER_SHEET_DECIDED : OWNER_SHEET_ACTION, entityType: "Game", entityId: choice.gameId, metaJson: JSON.stringify(choice) }]));
  const db = { auditLog: {
    findUnique: async ({ where }: { where: { id: string } }) => granted.get(where.id) ?? (opts.soft && where.id === policyRow.id ? policyRow : (opts.soft || opts.face) && where.id === sourceRow.id ? sourceRow : null),
    findFirst: async () => rows.at(-1) ?? null, findMany: async () => [...granted.values()], create: async ({ data }: { data: { metaJson: string } }) => { rows.push(data); return data; } } } as unknown as Prisma.TransactionClient;
  const fetchOnce = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body(opts.content ?? (opts.soft ? softAnswer() : v5Answer()), opts.message)),
    { headers: { "x-request-id": "req_synthetic_soft_identity" } }));
  const deps = { db, budget, apiKey: "never-live", beforeDispatch: vi.fn(async () => undefined), reviewer: new OpenAiIdentityStyleReviewer("synthetic-never-live", fetchOnce as typeof fetch),
    write: async <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => work(db),
    ...(opts.face ? { beforeTrialReviewSend: vi.fn(async () => undefined) } : {}) };
  const provenance: IdentityProvenance = { promptVersion: opts.face ? FACE_IDENTITY26.prompt : "character-v8-full-source-volume-identity", quality: "medium", photoAssetId: "synthetic-photo",
    photoSha256: sha256Bytes(png), ageYears: 8, crop: opts.face ? { x: .25, y: .25, w: .5, h: .5 } : { x: 0, y: 0, w: 1, h: .4 },
    style: { version: "board-matched-identity/v6", catalogSha256: "a".repeat(64), atlasSha256: sha256Bytes(png) } };
  const input = { gameId: GAME, identityAssetId: "synthetic-sheet", photo: png, sheet: png, atlas: png, provenance, contentVersion: 12 as const };
  return { deps, input, fetchOnce, rows, budget };
}
const sentBody = (f: Awaited<ReturnType<typeof fixture>>) => JSON.parse(String(f.fetchOnce.mock.calls[0]![1]!.body));

describe("soft v2 through the pinned identity review", () => {
  it("accepts v2 for a production face-crop pin, still needs its sealed enrollment, and never asks the fictional-character question", async () => {
    // The whole production wire, prompt included, is proved in image26-production-paint.test.ts; no seal exists here.
    const f = await fixture({ soft: true, v2: true, face: true, production: true });
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 })).rejects.toThrow("IMAGE26: missing or inconsistent");
    expect(softIdentityPrompt(8, "face-crop", SOFT_IDENTITY_POLICY_V2)).not.toMatch(/fictional|synthetic|character design|IDENTITY26_DIRECT/i);
    const provenance = { ...f.input.provenance, repair: { policy: "identity-best-of-two/v1" as const, feedbackSha256: "b".repeat(64) } };
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, provenance, identityAttempt: 4, directAttempt: 4 })).rejects.toThrow("soft identity review judges one sheet");
    expect(f.fetchOnce).not.toHaveBeenCalled();
  });
  it("stops a v2 receipt without an enrolled face crop before calling the judge", async () => {
    const f = await fixture({ soft: true, v2: true });
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 })).rejects.toThrow("enrolled face-crop pin");
    expect(f.fetchOnce).not.toHaveBeenCalled();
  });
});

describe("soft identity review (identity-sheet-soft/v1; synthetic transport, zero paid calls)", () => {
  it("uses the soft prompt and schema only for a pinned game and approves a sheet with no major problem", async () => {
    const f = await fixture({ soft: true });
    const r = await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 });
    expect(r).toMatchObject({ version: SOFT_IDENTITY_GATE_VERSION, approved: true, model: "gpt-6.1-sol", effort: "high" });
    expect(r.soft).toMatchObject({ attempt: 1, decision: { kind: "approve" } });
    expect(Object.values(r.checks!)).toEqual(Array(7).fill("pass"));
    expect(r.imageHashes).toHaveLength(4);
    expect(r.prompt).toContain("IDENTITY_SHEET_SOFT_V1");
    expect(r.prompt).not.toMatch(/fictional|synthetic|All seven checks require explicit pass/i);
    expect(sentBody(f).response_format).toEqual(SOFT_IDENTITY_RESPONSE_FORMAT);
    expect(identityReceiptReadyForPublication(r, 12)).toBe(true);
    expect(identityReceiptReadyForPublication(r, 11)).toBe(false);
    expect(await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 })).toEqual(r);
    expect(f.fetchOnce).toHaveBeenCalledOnce();
  });

  it("approves the kind of sheet the strict review refused in QA: warmer hair, sharper contours, a flat face", async () => {
    const f = await fixture({ soft: true, content: softAnswer({ features: { hairColour: "close", hairstyle: "different", faceShape: "close", eyeColour: "close" }, checks: { facialVolume: "major", paintedStyle: "minor" } }) });
    const r = await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 });
    expect(r.approved).toBe(true); expect(identityReceiptReadyForPublication(r, 12)).toBe(true);
    expect(r.soft!.decision.findings).toEqual(expect.arrayContaining(["identity:hairColour:close", "facialVolume:major-capped-minor"]));
  });

  it("a major identity mismatch is never approved or publishable, even if the receipt is edited", async () => {
    const f = await fixture({ soft: true, content: softAnswer({ features: { glasses: "different" } }) });
    const r = await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 2 });
    expect(r).toMatchObject({ approved: false, soft: { decision: { kind: "repaint" } }, checks: { identity: "fail" } });
    expect(identityReceiptReadyForPublication(r, 12)).toBe(false);
    const forged = { ...r, approved: true, checks: Object.fromEntries(Object.keys(r.checks!).map(k => [k, "pass"])),
      soft: { ...r.soft!, decision: { ...r.soft!.decision, kind: "approve", cause: "approvable", fixes: [] } } };
    expect(identityGateReceiptSchema.safeParse(forged).success).toBe(false);
    expect(identityReceiptReadyForPublication(forged, 12)).toBe(false);
    const selected = { ...forged, automaticSelection: { policy: "identity-best-of-two/v1", sourceFingerprint: r.fingerprint, candidates: [r.identityAssetId],
      selectedIdentityAssetId: r.identityAssetId, reason: "soft-decision" } };
    expect(identityReceiptReadyForPublication(selected, 12)).toBe(false);
  });

  it.each([
    ["refusal", { content: softAnswer(), message: { refusal: "I can't help with identifying people." } }],
    ["empty answer", { content: "" }],
    ["prose instead of JSON", { content: "I cannot compare these images." }],
    ["the old seven-check answer", { content: v5Answer() }],
  ] as const)("a %s never approves and holds instead of repainting", async (_name, reply) => {
    const f = await fixture({ soft: true, ...reply });
    const r = await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 });
    expect(r.approved).toBe(false); expect(r.checks).toBeNull();
    expect(r.soft!.decision).toMatchObject({ kind: "hold", cause: "no-usable-answer" });
    expect(identityReceiptReadyForPublication(r, 12)).toBe(false);
    expect(identityGateReceiptSchema.safeParse(r).success).toBe(true);
  });

  it("the cap stops spending: the fourth sheet holds, and a fifth is refused before any reservation or HTTP", async () => {
    const f = await fixture({ soft: true, content: softAnswer({ features: { hairColour: "different" } }) });
    expect((await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 4 })).soft!.decision).toMatchObject({ kind: "hold", cause: "attempt-limit" });
    for (const identityAttempt of [5, 0, undefined]) {
      const g = await fixture({ soft: true });
      await expect(reviewBoardWizardIdentity(g.deps, { ...g.input, ...(identityAttempt === undefined ? {} : { identityAttempt }) })).rejects.toThrow("soft identity attempt");
      expect(g.fetchOnce).not.toHaveBeenCalled();
      expect((await g.budget.audit(GAME + ":board-wizard")).reservedMicroUsd).toBe(0);
    }
  });

  const sheetIds = ["sheet-1", "sheet-2", "sheet-3", "sheet-4", "sheet-5"];
  const grant = (count: number, action: "retry" | "stop" | "none" | 1 | 4 = "retry", change: Partial<OwnerSheetChoice> = {}): OwnerSheetChoice => ({
    policy: "owner-sheet-open/v1", gameId: GAME, childId: "synthetic-child", mayRetry: true, costMicroUsd: 900_000, recipientSha256: "c".repeat(64), issuedAt: 1,
    sheets: sheetIds.slice(0, count).map(identityAssetId => ({ identityAssetId, avatarAssetId: "avatar-" + identityAssetId })),
    candidates: [{ attempt: 1, sheetSha256: "d".repeat(64), reviewFingerprint: "e".repeat(64), reason: "likeness" }],
    ...(action === "none" ? {} : { decision: { action, at: 2 } }), ...change });
  const lineage = (count: number, childId = "synthetic-child") => ({ childId, sheets: sheetIds.slice(0, count) });

  it.each([5, 6])("reviews sheet %i once under the press that asked for exactly it", async identityAttempt => {
    const f = await fixture({ soft: true, content: softAnswer({ features: { glasses: "different" } }), grants: [grant(4), grant(5)] });
    const input = { ...f.input, identityAttempt, ownerLineage: lineage(identityAttempt - 1) };
    const r = await reviewBoardWizardIdentity(f.deps, input);
    expect(r.soft).toMatchObject({ attempt: identityAttempt, decision: { kind: "hold", cause: "attempt-limit" } });
    const spent = await f.budget.audit(GAME + ":board-wizard");
    // The same settled answer again: no request and no reservation.
    expect(await reviewBoardWizardIdentity(f.deps, input)).toEqual(r);
    expect(f.fetchOnce).toHaveBeenCalledOnce();
    expect(await f.budget.audit(GAME + ":board-wizard")).toEqual(spent);
  });

  it.each([
    ["no press at all", 5, [], lineage(4)],
    ["a question nobody answered", 5, [grant(4, "none")], lineage(4)],
    ["an approval", 5, [grant(4, 1)], lineage(4)],
    ["a stop", 5, [grant(4, "stop")], lineage(4)],
    ["the press for sheet five, used for sheet six", 6, [grant(4)], lineage(5)],
    ["the press for sheet five, with its old list", 6, [grant(4)], lineage(4)],
    ["the same number of other sheets", 5, [grant(4)], { childId: "synthetic-child", sheets: ["sheet-1", "sheet-2", "sheet-3", "older-4"] }],
    ["the same sheets in another order", 5, [grant(4)], { childId: "synthetic-child", sheets: ["sheet-2", "sheet-1", "sheet-3", "sheet-4"] }],
    ["another child", 5, [grant(4)], lineage(4, "another-child")],
    ["another game", 5, [grant(4, "retry", { gameId: "another-game" })], lineage(4)],
    ["no list of the earlier sheets", 5, [grant(4)], undefined],
    ["a seventh sheet", 7, [grant(4), grant(5)], lineage(5)],
  ] as const)("refuses %s before any reservation or request", async (_name, identityAttempt, grants, ownerLineage) => {
    const f = await fixture({ soft: true, grants: [...grants] });
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt, ownerLineage })).rejects.toThrow("soft identity attempt");
    expect(f.fetchOnce).not.toHaveBeenCalled(); expect(f.deps.beforeDispatch).not.toHaveBeenCalled();
    expect((await f.budget.audit(GAME + ":board-wizard")).reservedMicroUsd).toBe(0);
  });

  it("lets an owner's approval through only with its own recorded answer and a settled bill", async () => {
    const f = await fixture({ soft: true, content: softAnswer({ features: { glasses: "different" } }) });
    const review = await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 4 });
    const asked = (change: Partial<OwnerSheetChoice["candidates"][number]> = {}, action: 1 | 4 = 4) => grant(4, action, {
      sheets: [...sheetIds.slice(0, 3), f.input.identityAssetId].map(identityAssetId => ({ identityAssetId, avatarAssetId: "avatar" })),
      candidates: ([1, 4] as const).map(attempt => ({ attempt, sheetSha256: review.sheetSha256, reviewFingerprint: review.fingerprint, reason: "likeness", ...change })) });
    const read = async (choice?: OwnerSheetChoice, named = choice) => {
      const receipt = identityGateReceiptSchema.parse({ ...review, ownerSheet: { policy: "owner-sheet-open/v1", choiceId: ownerSheetId(named ?? asked()) },
        automaticSelection: { policy: "identity-best-of-two/v1", sourceFingerprint: review.fingerprint, candidates: [review.identityAssetId],
          selectedIdentityAssetId: review.identityAssetId, reason: "owner-decision" } });
      const g = await fixture({ soft: true, grants: choice ? [choice] : [] });
      g.rows.push({ metaJson: JSON.stringify(receipt) });
      return identityGateReceiptOf(g.deps.db, review.identityAssetId);
    };
    const approved = await read(asked());
    expect(identityReceiptReadyForPublication(approved, 12)).toBe(true);
    await validateIdentityGateBill(f.budget, GAME, approved!);
    for (const other of [undefined, asked({}, 1), asked({ sheetSha256: "f".repeat(64) }), asked({ reviewFingerprint: "f".repeat(64) }), { ...asked(), decision: undefined }])
      await expect(read(other)).rejects.toThrow("owner");
    const unknown = { readRequest: async () => ({ state: "unknown", operationFingerprint: review.fingerprint }) } as unknown as Parameters<typeof validateIdentityGateBill>[0];
    await validateIdentityGateBill(unknown, GAME, review);
    await expect(validateIdentityGateBill(unknown, GAME, approved!)).rejects.toThrow("Unsettled review");
  });

  it("an unusable source photo asks for a new photo, not another paint", async () => {
    const f = await fixture({ soft: true, content: softAnswer({ visibility: "unusable" }) });
    expect((await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 })).soft!.decision.kind).toBe("needs-new-photo");
  });

  it("refuses comparisons, rejudges and direct split questions under the soft policy, before HTTP", async () => {
    const f = await fixture({ soft: true });
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 2, compareWith: { identityAssetId: "first", sheet: f.input.sheet } })).rejects.toThrow("soft");
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 4, directAttempt: 4 })).rejects.toThrow("soft identity review judges one sheet");
    expect(f.fetchOnce).not.toHaveBeenCalled();
  });

  it.each([true, false])("the synthetic split prompt is unreachable for a real-photo source (soft pin %s), before any reservation", async soft => {
    const f = await fixture({ soft });
    const provenance = { ...f.input.provenance, repair: { policy: "identity-best-of-two/v1" as const, feedbackSha256: "b".repeat(64) } };
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, provenance, identityAttempt: 4, directAttempt: 4 })).rejects.toThrow(soft ? "soft identity review" : "Direct recovery requires");
    expect(f.fetchOnce).not.toHaveBeenCalled(); expect(f.deps.beforeDispatch).not.toHaveBeenCalled();
    expect((await f.budget.audit(GAME + ":board-wizard")).reservedMicroUsd).toBe(0);
  });

  it.each([[true, true], [true, false], [false, true], [false, false]])(
    "a soft-pinned draft never reaches the synthetic or split prompt (face trial %s, repair %s), before any reservation", async (face, repair) => {
      const f = await fixture({ soft: true, face });
      const provenance = repair ? { ...f.input.provenance, repair: { policy: "identity-best-of-two/v1" as const, feedbackSha256: "b".repeat(64) } } : f.input.provenance;
      for (const directAttempt of [4, 5, 6]) {
        await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, provenance, identityAttempt: 4, directAttempt })).rejects.toThrow("soft identity review judges one sheet");
        await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, provenance, identityAttempt: 2, directAttempt, compareWith: { identityAssetId: "first", sheet: f.input.sheet } }))
          .rejects.toThrow("soft identity review");
      }
      expect(f.fetchOnce).not.toHaveBeenCalled(); expect(f.deps.beforeDispatch).not.toHaveBeenCalled();
      expect((await f.budget.audit(GAME + ":board-wizard")).reservedMicroUsd).toBe(0);
    });

  it("asks a face trial the same soft question about its only photograph, never the fictional-character wording", () => {
    const full = softIdentityPrompt(8), face = softIdentityPrompt(8, "face-crop");
    expect(full).toBe(softIdentityPrompt(8, "full-photo"));
    expect(face.startsWith("IDENTITY_SHEET_SOFT_V1.")).toBe(true);
    expect(face).not.toMatch(/Image4|COMPLETE photograph|fictional|synthetic|character design|IDENTITY26_DIRECT/i);
    expect(face).toContain("Image1 is the selected face");
    // Everything except the sentence naming the images is the production question, word for word.
    const sentences = (s: string) => s.split(". ").filter(x => !/^Image[14] /.test(x));
    expect(sentences(face)).toEqual(sentences(full));
    for (const prompts of [syntheticDirectPrompts26(8), directIdentityPrompts26(8)]) for (const text of Object.values(prompts)) {
      expect(text).not.toBe(face); expect(text).not.toContain("IDENTITY_SHEET_SOFT_V1");
    }
  });

  it("a soft receipt carrying any other prompt is never valid or publishable", async () => {
    const f = await fixture({ soft: true });
    const r = await reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 });
    expect(identityGateReceiptSchema.safeParse(r).success).toBe(true);
    for (const prompt of [syntheticDirectPrompts26(8).likeness, syntheticDirectPrompts26(8).style, directIdentityPrompts26(8).likeness, softIdentityPrompt(8, "face-crop"), softIdentityPrompt(9)]) {
      expect(identityGateReceiptSchema.safeParse({ ...r, prompt }).success).toBe(false);
      expect(identityReceiptReadyForPublication({ ...r, prompt }, 12)).toBe(false);
    }
  });

  it("refuses an altered policy pin rather than falling back to either review", async () => {
    const f = await fixture({ soft: true, pinRow: { metaJson: JSON.stringify({ ...identityReviewPolicyReceipt(GAME), maxRepaints: 9 }) } });
    await expect(reviewBoardWizardIdentity(f.deps, { ...f.input, identityAttempt: 1 })).rejects.toThrow("invalid");
    expect(f.fetchOnce).not.toHaveBeenCalled();
  });
});

/** Values captured from the gate BEFORE the soft policy existed (commit 19c8a6f3). */
const PINNED_V5 = { passFingerprint: "3cee743ef1883cbf928a6ae4ebbd046240e04052c9342572db4cdc6f77319c81", failFingerprint: "3cee743ef1883cbf928a6ae4ebbd046240e04052c9342572db4cdc6f77319c81",
  passReceiptSha256: "32ccbed087b655eadcd32336d16c9c1ea9bbe8932d4c995313739a4adff2669d", failReceiptSha256: "5f098f2bdd4fd697b314a338247c53cfb7cde5c56708f16b1cb1c5fe5c15cd60" };
describe("strict v5 review is unchanged for unpinned games", () => {
  it.each(["pass", "fail"] as const)("an unpinned v12 game still gets the v5 question, wire and decision (%s)", async identity => {
    const f = await fixture({ content: v5Answer(identity) });
    const r = await reviewBoardWizardIdentity(f.deps, f.input);
    expect(r.version).toBe("board-wizard-identity-source-sol-high/v5");
    expect(r).not.toHaveProperty("soft");
    expect(JSON.stringify(sentBody(f).response_format)).toBe('{"type":"json_object"}');
    expect(r.approved).toBe(identity === "pass");
    expect(identityReceiptReadyForPublication(r, 12)).toBe(identity === "pass");
    expect(r.fingerprint).toBe(identity === "pass" ? PINNED_V5.passFingerprint : PINNED_V5.failFingerprint);
    expect(boardConditioningHash(r)).toBe(identity === "pass" ? PINNED_V5.passReceiptSha256 : PINNED_V5.failReceiptSha256);
  });
  it("a v5 receipt never satisfies the soft rules by accident, and the identityAttempt input does not change it", async () => {
    const f = await fixture({ content: v5Answer("fail") });
    const a = await reviewBoardWizardIdentity(f.deps, f.input);
    const g = await fixture({ content: v5Answer("fail") });
    const b = await reviewBoardWizardIdentity(g.deps, { ...g.input, identityAttempt: 1 });
    expect(b).toEqual(a);
  });
});
