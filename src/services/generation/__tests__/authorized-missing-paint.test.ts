import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { historicalReplayChargeReason, retainedChargeReason } from "../../../domain/generation/retained-charge";
import { RETAINED_PURCHASE_VERSION, retainedPayloadDigest } from "../../../domain/generation/retained-purchase";
import { retainedPurchaseKey } from "../../../infra/db/prisma-retained-purchase-store";
import { fixedSourceFailureReceipt } from "../../../infra/generation/fixed-source-diagnostics";
import { authorizedMissingPaint } from "../authorized-missing-paint";
import { leanReleaseAuditId, leanReleaseReceipt, LOCAL_PATCH_LEAN_ACTION } from "../lean-release";
import { localPatchPainterAuditId, LOCAL_PATCH_PAINTER_ACTION, sunburstPainterReceipt } from "../painter-release";
import { worldCostRuleAuditId, WORLD_COST_RULE, WORLD_COST_RULE_ACTION } from "../world-cost-rule";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const gameId = "synthetic-gap", worldId = gameId + ":board-wizard", rowId = "row-gap";
const hideId = "giza-detectives-hide-2", requestKey = hideId + ":standing:render:1";
const paidAt = new Date("2026-01-01T00:00:00.000Z");
const evidence = { providerNamespace: "openai:find-me-existing", providerRequestId: "req_synthetic_gap",
  usageId: "synthetic", model: "gpt-image-2.6-sunburst", amountMicroUsd: 65_000,
  rawUsage: { output_tokens: 500 }, costBasis: "provider-billed" };

// Exercise both production record readers using only in-memory, read-only rows.
function fixture(historical = false) {
  const diagnostic = fixedSourceFailureReceipt({ worldId, requestKey, fingerprint: "8".repeat(64),
    quality: "high", model: "gpt-image-2.6-sunburst", reason: "response-not-json", billing: "unknown",
    jsonStatus: "invalid", response: { status: 200, headers: new Headers({ "x-request-id": evidence.providerRequestId }) } });
  if (historical) { delete diagnostic.imageContentPresent; delete diagnostic.providerErrorPresent; }
  const operationFingerprint = "a".repeat(64), unknownReason = "image-response-not-json";
  const unknownReasons = [(historical ? historicalReplayChargeReason : retainedChargeReason)(requestKey, unknownReason)];
  const game = { ownerId: "owner-synthetic", styleVersion: "local-patch-world-v1", paidAt, deletedAt: null,
    orders: [{ userId: "owner-synthetic", provider: "mock", providerPaymentId: null, paymentStatus: "PAID", paidAt, refundedAt: null,
      events: [{ kind: "PAID", provider: "mock", providerEventId: "synthetic-paid" }] }] };
  const row = { id: rowId, attempts: 3, variant: "A", provider: "local-patch", targetInstance: { targetId: "hide-2",
    gameScene: { id: "scene-gap", gameId, sceneSlug: "giza", sceneVersion: 13, game } } };
  const policyId = "local-patch-image-interruption/v1";
  const proof = { policyId, gameId, ownerId: game.ownerId, sceneId: row.targetInstance.gameScene.id,
    variantId: rowId, requestKey, operationFingerprint, unknownReasons, diagnostic };
  const digest = hash(JSON.stringify(proof)), approvalId = "auto-image-" + digest;
  const approval = { version: "world-automatic-image-recovery/v1", worldId, approvalId, requestKey, scope: "image",
    operationFingerprint, reserveMicroUsd: 150_000, unknownReasons, policyId, authorizationSha256: digest,
    authorizedAt: "2026-01-01T00:01:00.000Z" };
  const request = { requestKey, scope: "image", operationFingerprint, reserveMicroUsd: 150_000, origin: "reserved",
    state: "unknown", unknownReasons: [...unknownReasons], conflicts: [] };
  const snapshot = { worldId, requests: [request, { ...request, requestKey: "unrelated", scope: "judge", state: "pending", unknownReasons: [] }],
    unknownContinuationApprovals: [approval] };
  const wire = { version: "local-patch-render/v1", bytesBase64: null as string | null,
    rejected: requestKey + " was dispatched and no usable image came back (cost_unknown: Request billing is unknown; reservation retained and no retry dispatched)",
    failureReceipt: diagnostic, sourceBodyBirth: { version: "source-body-from-birth/v1", rowId, hideId, attempt: 1,
      policySha256: "b".repeat(64), manifestSha256: "c".repeat(64) } };
  const retained = { version: RETAINED_PURCHASE_VERSION, worldId, requestKey, scope: "image", operationFingerprint, evidence: null, unknownReason };
  const record = (id: string, action: string, body: object) => ({ id, action, actorType: "SYSTEM", actorId: null,
    entityType: "Game", entityId: gameId, metaJson: JSON.stringify(body) });
  const audit = record(approvalId, policyId, proof);
  const lean = record(leanReleaseAuditId(gameId), LOCAL_PATCH_LEAN_ACTION, leanReleaseReceipt(gameId));
  const painter = record(localPatchPainterAuditId(gameId), LOCAL_PATCH_PAINTER_ACTION, sunburstPainterReceipt(gameId));
  const ceiling = record(worldCostRuleAuditId(gameId), WORLD_COST_RULE_ACTION, { version: WORLD_COST_RULE, gameId, worldId,
    targetMicroUsd: 4_000_000, alertAboveMicroUsd: 5_000_000, ceilingMicroUsd: 6_000_000, ceilingOutcome: "hold",
    automaticBudgetExtension: false, includesUnknownReservations: true, leanPinSha256: hash(lean.metaJson) });
  const records = [audit, lean, painter, ceiling];
  const db = {
    worldBudgetLedger: { findUnique: async () => ({ schemaVersion: 1, revision: 10, worldId, snapshotJson: JSON.stringify(snapshot) }) },
    fileBlob: { findUnique: async ({ where }: { where: { key: string } }) => {
      if (where.key !== retainedPurchaseKey(worldId, requestKey)) return null;
      const bytes = Buffer.from(JSON.stringify(wire));
      return { contentType: "application/vnd.findme.retained-purchase+json", data: Buffer.from(JSON.stringify({
        ...retained, payloadSha256: retainedPayloadDigest(bytes), bytesBase64: bytes.toString("base64") })) };
    } },
    auditLog: { findUnique: async ({ where }: { where: { id: string } }) => records.find(r => r.id === where.id) ?? null },
    targetVariantAsset: { findUnique: async () => row },
  } as unknown as Prisma.TransactionClient;
  return { db, wire, retained, request, snapshot, audit, grant: approval, painter, ceiling, row, game, digest };
}

describe("authenticated missing first paint", () => {
  it.each([false, true])("reproduces only the SYSTEM digest with another review pending, historical=%s", async historical => {
    const f = fixture(historical), before = JSON.stringify(f);
    expect(await authorizedMissingPaint(f.db, gameId, rowId, requestKey)).toBe(f.digest);
    expect(await authorizedMissingPaint(f.db, gameId, rowId, requestKey)).toBe(f.digest);
    expect(JSON.stringify(f)).toBe(before);
  });
  it("continues to authenticate after exact later billing without admitting a normal paid picture", async () => {
    const f = fixture(true);
    Object.assign(f.request, { state: "settled", evidence: { ...evidence } });
    expect(await authorizedMissingPaint(f.db, gameId, rowId, requestKey)).toBe(f.digest);
    Object.assign(f.request, { evidence: { ...evidence, providerRequestId: "req_other" } });
    expect(await authorizedMissingPaint(f.db, gameId, rowId, requestKey)).toBeNull();
    Object.assign(f.request, { evidence, unknownReasons: [] });
    f.snapshot.unknownContinuationApprovals.length = 0;
    Object.assign(f.retained, { evidence, unknownReason: null });
    Object.assign(f.wire, { bytesBase64: "YWJj", rejected: null });
    expect(await authorizedMissingPaint(f.db, gameId, rowId, requestKey)).toBeNull();
  });
  it("rejects a copied row, wrong game or later attempt", async () => {
    const f = fixture();
    expect(await authorizedMissingPaint(f.db, gameId, "other", requestKey)).toBeNull();
    expect(await authorizedMissingPaint(f.db, "other", rowId, requestKey)).toBeNull();
    expect(await authorizedMissingPaint(f.db, gameId, rowId, requestKey.replace(/1$/, "2"))).toBeNull();
  });
  it.each([
    "pixels", "diagnostic", "fingerprint", "origin", "pending", "reason", "missing-grant", "missing-payment", "paid-event",
    "wrong-actor", "wrong-target", "wrong-scene", "wrong-owner", "altered-audit", "altered-grant", "body-marker", "painter", "ceiling",
  ])("does not infer a gap from %s", async fault => {
    const f = fixture();
    switch (fault) {
      case "pixels": f.wire.bytesBase64 = "YWJj"; break;
      case "diagnostic": f.wire.failureReceipt.requestId = "req_another"; break;
      case "fingerprint": f.retained.operationFingerprint = "0".repeat(64); break;
      case "origin": f.request.origin = "imported"; break;
      case "pending": f.request.state = "pending"; break;
      case "reason": f.request.unknownReasons.push("extra"); break;
      case "missing-grant": f.snapshot.unknownContinuationApprovals.length = 0; break;
      case "missing-payment": Object.assign(f.game, { paidAt: null }); break;
      case "paid-event": f.game.orders[0]!.events[0]!.kind = "FAILED"; break;
      case "wrong-actor": f.audit.actorType = "ADMIN"; break;
      case "wrong-target": f.row.targetInstance.targetId = "hide-1"; break;
      case "wrong-scene": f.row.targetInstance.gameScene.sceneSlug = "paris"; break;
      case "wrong-owner": f.game.ownerId = "other"; break;
      case "altered-audit": f.audit.metaJson += " "; break;
      case "altered-grant": f.grant.authorizationSha256 = "d".repeat(64); break;
      case "body-marker": f.wire.sourceBodyBirth.rowId = "another"; break;
      case "painter": f.painter.metaJson = "{}"; break;
      case "ceiling": f.ceiling.metaJson = "{}"; break;
    }
    expect(await authorizedMissingPaint(f.db, gameId, rowId, requestKey)).toBeNull();
  });
});
