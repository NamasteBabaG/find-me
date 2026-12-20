import { c, db, prepare, state } from "./image26-fixture";
import sharp from "sharp";
import { beforeAll, expect, it, vi } from "vitest";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { avatarDisplayFromSheet } from "../../../infra/generation/avatar-cut";
import { OpenAiAvatarProvider } from "../../../infra/generation/openai";
import { boardConditioningHash } from "../board-conditioned-source";
import { boardWizardBudgetOf, boardWizardWorldId, reserveBoardWizardIdentity } from "../board-conditioned-wizard";
import { IDENTITY_SELECTION_POLICY, identityProvenanceSchema } from "../board-wizard-identity-gate";
import { type BoardWizardIdentityClaim, generateBoardWizardIdentity } from "../board-wizard-identity-lifecycle";
import { sha256Bytes } from "../fixed-sprite";
import { identityDispatch } from "../image26-dispatch";

// Synthetic geometric PNGs and an isolated SQLite wizard. Only the external edit endpoint is substituted.
let photo: Buffer, atlas: Buffer, sheet: Buffer;
beforeAll(async () => {
  const square = (width: number, background: string) =>
    sharp({ create: { width, height: width, channels: 3, background } }).png().toBuffer();
  photo = await sharp(await square(64, "#305052"))
    .composite([{ input: await square(32, "#41ae78"), left: 16, top: 16 }]).png().toBuffer();
  atlas = await square(1024, "#d3b46a");
  sheet = await square(1024, "#9278aa");
});

async function bridge(outcome: "sheet" | "completed" | "ambiguous" | "refusal" | "overrun" = "sheet") {
  state.face = true;
  const f = await prepare(photo);
  const crop = { x: .25, y: .25, w: .5, h: .5 };
  await db.childProfile.update({ where: { id: f.claim.childId }, data: { photoCropJson: JSON.stringify(crop) } });
  const ctx = { ...c, avatars: new OpenAiAvatarProvider("synthetic-never-live", { model: IMAGE26, tries: 4 }) };
  const world = boardWizardWorldId(f.gameId), budget = boardWizardBudgetOf(ctx);
  const usage = { input_tokens: 103, output_tokens: outcome === "overrun" ? 20_000 : 11,
    input_tokens_details: { text_tokens: 3, image_tokens: 100 }, total_tokens: outcome === "overrun" ? 20_103 : 114 };
  let serial = 0;
  const fetchOnce = vi.fn<typeof fetch>(async () => {
    const data = outcome === "sheet" ? [{ b64_json: sheet.toString("base64") }] : [];
    return Response.json({ model: IMAGE26, usage, data, complexity: "high", quality: "medium",
      ...(outcome === "ambiguous" ? {} : { status: "completed" }),
      ...(outcome === "refusal" ? { refusal: "SYNTHETIC_PRIVATE_TEXT" } : {}) }, {
      status: outcome === "overrun" ? 500 : 200, headers: { "x-request-id": "req_" + f.gameId + "_" + ++serial },
    });
  });
  vi.stubGlobal("fetch", fetchOnce);

  async function purchase(claim: BoardWizardIdentityClaim, attempt: 1 | 2, revoke = false, changeCrop = false) {
    const feedback = JSON.stringify({ checks: { identity: "fail" }, reason: "SYNTHETIC_PRIVATE_TEXT" });
    const provenance = identityProvenanceSchema.parse({ ...f.provenance, crop,
      style: { ...f.provenance.style, atlasSha256: sha256Bytes(atlas) },
      ...(attempt === 2 ? { repair: { policy: IDENTITY_SELECTION_POLICY, feedbackSha256: boardConditioningHash(feedback) } } : {}) });
    const dispatch = await identityDispatch(ctx, claim, provenance, photo, attempt, attempt === 1
      ? { childId: claim.childId, name: claim.childName }
      : { policy: IDENTITY_SELECTION_POLICY, firstIdentityAssetId: claim.identityAssetId });
    return generateBoardWizardIdentity(ctx, claim, {
      attempt, model: dispatch.model, provenance,
      reserve: async () => {
        await reserveBoardWizardIdentity(ctx, claim.gameId, dispatch.fingerprint, attempt);
        if (revoke) await db.order.update({ where: { id: claim.gameId }, data: { refundedAt: new Date() } });
      },
      generate: async () => {
        const result = await ctx.avatars.createCharacter({ ...dispatch.input, originalPhoto: photo, mimeType: "image/png",
          crop: changeCrop ? { ...crop, x: 0 } : crop, childName: claim.childName, ageYears: claim.ageYears, qaStyleContract: provenance.style, styleRef: atlas,
          ...(attempt === 2 ? { identityRepair: { reason: feedback } } : {}) });
        return { ...result, avatarPng: await avatarDisplayFromSheet(result.sheetPng, result.sheetWidth) };
      },
    });
  }
  const current = () => db.childProfile.findUniqueOrThrow({ where: { id: f.claim.childId },
    select: { avatarAssetId: true, identityAssetId: true } });
  return { ...f, fetchOnce, purchase, current, world, budget };
}

it("blocks a different crop of the same approved source between the reservation and the actual multipart send", async () => {
  const f = await bridge();
  expect(await f.purchase(f.claim, 1, false, true)).toBe(false);
  expect(f.fetchOnce).not.toHaveBeenCalled();
  expect((await f.current()).identityAssetId).toBeNull();
});

it("settles exactly one purchase per creation and likeness repair, then persists private sheets and game portraits", async () => {
  const f = await bridge();
  expect(await f.purchase(f.claim, 1)).toBe(true);
  const first = await f.current();
  expect(first.identityAssetId && first.avatarAssetId).toBeTruthy();
  expect(await f.purchase({ ...f.claim, ...first }, 2)).toBe(true);
  const second = await f.current();
  expect(second.identityAssetId).not.toBe(first.identityAssetId);
  expect(second.avatarAssetId).not.toBe(first.avatarAssetId);
  expect(f.fetchOnce).toHaveBeenCalledTimes(2);
  for (const [index, ids] of [first, second].entries()) {
    const attempt = index + 1, providerRequestId = "req_" + f.gameId + "_" + attempt;
    const [url, init] = f.fetchOnce.mock.calls[index]!;
    expect(url).toBe("https://api.openai.com/v1/images/edits");
    const form = init!.body as FormData;
    expect(Object.fromEntries(form)).toMatchObject({ model: IMAGE26, complexity: "high", quality: "medium", n: "1" });
    const parts = form.getAll("image[]") as File[];
    expect(parts.map(file => file.name)).toEqual(["photo.png", "style.png"]);
    expect(Buffer.from(await parts[1]!.arrayBuffer()).equals(atlas)).toBe(true);
    const pixel = await sharp(Buffer.from(await parts[0]!.arrayBuffer())).extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    expect([...pixel]).toEqual([0x41, 0xae, 0x78]);
    expect(form.get("prompt")).not.toContain(f.claim.childName);
    expect(form.get("prompt")).not.toContain("SYNTHETIC_PRIVATE_TEXT");
    expect(String(form.get("prompt")).includes("likeness-correction")).toBe(attempt === 2);
    const request = await f.budget.readRequest(f.world, "wizard:identity:" + attempt);
    expect(request).toMatchObject({ state: "settled", reserveMicroUsd: 500_000, evidence: {
      model: IMAGE26, amountMicroUsd: 1145, providerRequestId, rawUsage: { textInputTokens: 3, imageInputTokens: 100, totalTokens: 114 } } });
    const saved = await db.asset.findUniqueOrThrow({ where: { id: ids.identityAssetId! } });
    expect(saved).toMatchObject({ type: "IDENTITY_SHEET", visibility: "PRIVATE", providerRequestId, width: 1024, height: 1024 });
    expect(await db.asset.findUniqueOrThrow({ where: { id: ids.avatarAssetId! } }))
      .toMatchObject({ type: "AVATAR", visibility: "GAME", providerRequestId, width: 512, height: 512 });
    const proof = await db.auditLog.findFirstOrThrow({ where: { action: "sheet:painted", entityId: ids.identityAssetId! } });
    expect(JSON.parse(proof.metaJson!)).toMatchObject({ model: IMAGE26, identityProvenance: { photoSha256: sha256Bytes(photo),
      style: { version: "board-matched-identity/v6", atlasSha256: sha256Bytes(atlas) } } });
    expect(proof.metaJson).not.toContain("SYNTHETIC_PRIVATE_TEXT");
  }
  expect(await f.budget.audit(f.world)).toMatchObject({ committedMicroUsd: 2290, settledMicroUsd: 2290, reservedMicroUsd: 0 });
});

it("rechecks the payment after reservation and sends no edit when it is revoked", async () => {
  const f = await bridge();
  expect(await f.purchase(f.claim, 1, true)).toBe(false);
  expect(f.fetchOnce).not.toHaveBeenCalled();
  expect(await f.current()).toEqual({ identityAssetId: null, avatarAssetId: null });
  expect(await f.budget.audit(f.world)).toMatchObject({ settledMicroUsd: 0, reservedMicroUsd: 500_000 });
});

it.each(["completed", "ambiguous", "refusal", "overrun"] as const)(
  "retains the bill for %s and only queues a recovery for explicit empty completion", async outcome => {
    const f = await bridge(outcome);
    expect(await f.purchase(f.claim, 1)).toBe(false);
    expect(f.fetchOnce).toHaveBeenCalledOnce();
    expect(await f.current()).toEqual({ identityAssetId: null, avatarAssetId: null });
    const charge = outcome === "overrun" ? 600815 : 1145;
    expect(await f.budget.readRequest(f.world, "wizard:identity:1")).toMatchObject({
      state: "settled", evidence: { model: IMAGE26, amountMicroUsd: charge } });
    const job = await db.generationJob.findUniqueOrThrow({ where: { id: f.claim.jobId } });
    expect(Boolean(JSON.parse(job.stepsJson).firstIdentityRetry)).toBe(outcome === "completed");
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "board-wizard:identity-response", entityId: f.gameId } });
    expect(JSON.parse(audit.metaJson!)).toMatchObject({ model: IMAGE26, costUnknown: false, quotedMicroUsd: charge });
    expect(audit.metaJson).not.toContain("SYNTHETIC_PRIVATE_TEXT");
  });
