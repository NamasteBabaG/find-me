import { describe, expect, it, vi } from "vitest";
import { findWorld } from "../../../content/worlds";
import { hashToken } from "@/lib/ids";
import { layerInset, pictureLayers } from "@/domain/game/afterplay";
import { memoryPairs, questions } from "@/domain/game/afterplay-rounds";
import type { Container } from "../container";
import { pilotShelf, purgeOldPilotCopies } from "../qa-afterplay-pilot";
import { verifyAssetSignature } from "../asset.service";

const code = "f".repeat(32);
const prefix = "qa-afterplay-v1/" + hashToken(code) + "/";
function rig() {
  const patches = findWorld("journey")!.nodes.flatMap(({ boardSlug: board }, i) =>
    [0, 1, 2].map(j => ({
      board, version: 13, target: "hide-" + (j + 1),
      asset: "ast_" + String(3 * i + j).padStart(32, "0"),
      rect: { x: j * 0.24, y: 0.1, w: 0.38, h: 0.6 },
      hit: { x: j * 0.24 + 0.1, y: 0.2, w: 0.19, h: 0.4 },
      review: board === "paris" && j === 0 ? "unresolved" : "acceptable",
    })));
  const assets = patches.map(({ asset: id }) => ({
    id, width: 512, height: 768, storagePath: prefix + id + ".png", ownerId: "fixture",
  }));
  const createdAt = new Date();
  const db = {
    fileBlob: { findUnique: vi.fn(async ({ where }) => where.key !== prefix + "index.json" ? null : ({
      createdAt, contentType: "application/json", data: Buffer.from(JSON.stringify(patches)),
    })), deleteMany: vi.fn() },
    asset: { findMany: vi.fn(async () => assets), deleteMany: vi.fn() },
    $transaction: vi.fn(),
  };
  const c = { db, storage: { id: "db" }, secret: "unit-test-only" } as unknown as Container;
  return { patches, assets, db, c, createdAt };
}

describe("private QA afterplay copy", () => {
  it.each(["he", "en"] as const)("binds only the 27 copied sprites, with ephemeral URLs for %s", async locale => {
    const { c, db } = rig();
    const shelf = await pilotShelf(c, code, locale);
    expect(shelf?.boards).toHaveLength(9);
    expect(db.asset.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ providerRequestId: hashToken(code), visibility: "GAME", type: "TARGET_SPRITE", status: "READY", deletedAt: null }),
    }));
    expect(JSON.stringify(shelf)).not.toContain(hashToken(code));
    expect(new Set(memoryPairs([shelf!]).map(m => m.id)).size).toBe(20);
    for (const b of shelf!.boards) {
      expect(questions([b], b)).toHaveLength(3);
      expect(b.front).toBeUndefined();
      const layers = pictureLayers(b, false);
      expect(layers).toHaveLength(3);
      expect(layers.filter(l => layerInset(l))).toHaveLength(3);
      for (const spot of b.spots) {
        const { layer, area } = spot;
        const url = new URL(layer!.url, "https://example.invalid");
        expect(verifyAssetSignature(c, url.pathname.split("/").pop()!, url.searchParams.get("s"), url.searchParams.get("e"))).toBe(true);
        const clip = layer!.clip!;
        expect(clip.x).toBeLessThanOrEqual(area.x);
        expect(clip.x + clip.w).toBeGreaterThanOrEqual(area.x + area.w);
        for (const other of b.spots.filter(s => s !== spot))
          expect(clip.x >= other.area.x + other.area.w || clip.x + clip.w <= other.area.x).toBe(true);
      }
    }
  });
  it("refuses expired, wrong or absent access without issuing URLs", async () => {
    const { c, db, createdAt } = rig();
    expect(await pilotShelf(c, "", "he")).toBeNull();
    expect(await pilotShelf(c, "a".repeat(32), "he")).toBeNull();
    expect(await pilotShelf(c, code, "he", createdAt.getTime() + 7 * 86400000)).toBeNull();
    expect(db.asset.findMany).not.toHaveBeenCalled();
  });
  it.each(["missing", "mixed", "path", "duplicate", "wrong-version", "collision", "other-review"])("rejects %s", async issue => {
    const { c, patches, assets } = rig();
    if (issue === "mixed") assets[0]!.ownerId = "other";
    if (issue === "missing") assets.pop();
    if (issue === "path") assets[0]!.storagePath = "private/test";
    if (issue === "duplicate") patches[0]!.asset = patches[1]!.asset;
    if (issue === "wrong-version") patches[0]!.version--;
    if (issue === "collision") patches[0]!.hit.x = patches[1]!.hit.x;
    if (issue === "other-review") patches[0]!.review = "unresolved";
    expect(await pilotShelf(c, code, "he")).toBeNull();
  });
  it("limits cleanup to expired QA copies", async () => {
    const { c, db, createdAt } = rig();
    await purgeOldPilotCopies(c, new Date(createdAt.getTime() + 7 * 86400000));
    expect(db.asset.deleteMany).toHaveBeenCalledWith({ where: {
      provider: "qa-afterplay-v1", type: "TARGET_SPRITE", storagePath: { startsWith: "qa-afterplay-v1/" }, createdAt: { lte: createdAt },
    } });
    expect(db.fileBlob.deleteMany).toHaveBeenCalledWith({ where: { key: { startsWith: "qa-afterplay-v1/" }, createdAt: { lte: createdAt } } });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });
  it("rebuilds both deletes with the same cutoff after a confirmed rollback", async () => {
    const { c, db, createdAt } = rig();
    db.asset.deleteMany.mockReturnValueOnce("assets-1").mockReturnValueOnce("assets-2");
    db.fileBlob.deleteMany.mockReturnValueOnce("blobs-1").mockReturnValueOnce("blobs-2");
    db.$transaction.mockRejectedValueOnce(Object.assign(new Error("rollback"), { code: "40001" }))
      .mockResolvedValueOnce([]);
    await purgeOldPilotCopies(c, new Date(createdAt.getTime() + 7 * 86400000));
    expect(db.$transaction.mock.calls).toEqual([[["assets-1", "blobs-1"]], [["assets-2", "blobs-2"]]]);
    for (const remove of [db.asset.deleteMany, db.fileBlob.deleteMany]) {
      expect(remove.mock.calls[1]).toEqual(remove.mock.calls[0]);
      expect(remove.mock.calls[1]![0].where.createdAt.lte).toEqual(createdAt);
    }
  });
  it("does not replay a cleanup whose commit outcome is unknown", async () => {
    const { c, db } = rig();
    const lost = new Error("connection lost during commit");
    db.$transaction.mockRejectedValueOnce(lost);
    await expect(purgeOldPilotCopies(c, new Date())).rejects.toBe(lost);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });
});
