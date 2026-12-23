import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { readWorkerFileBlob, withWorkerFileBlobs, type FileBlobReadClient } from "../worker-file-blobs";

const url = "postgresql://example.invalid/replay?schema=qa_cache";
const key = "private/ast_sheet.png";

function fixture(carryIdentity = false) {
  let bytes: Buffer | null = Buffer.from("approved synthetic pixels");
  let eligible = true;
  const row = () => bytes && { key, data: Buffer.from(bytes), contentType: "image/png", createdAt: new Date(0) };
  const raw = vi.fn(async (query: Prisma.Sql) => {
    const current = row();
    if (!current) return [];
    const bind = query.values.find((value): value is Buffer => Buffer.isBuffer(value));
    const matches = eligible && bind?.equals(createHash("sha256").update(current.data).digest());
    return [{ ...current, cacheable: eligible, carryIdentity: eligible && carryIdentity,
      data: matches ? null : current.data }];
  });
  const ordinary = vi.fn(async () => row());
  const client = { fileBlob: { findUnique: ordinary }, $queryRaw: raw } as unknown as FileBlobReadClient;
  return { client, raw, ordinary, replace: (value: string) => { bytes = Buffer.from(value); },
    deleted: () => { bytes = null; }, revoke: () => { eligible = false; } };
}

describe("scheduled worker blob cache", () => {
  it("returns a copy only after PostgreSQL confirms the same scoped digest", async () => {
    const { client, raw } = fixture();
    await withWorkerFileBlobs(url, "game_one", async () => {
      const first = await readWorkerFileBlob(client, key);
      first!.data.fill(0);
      const hit = await readWorkerFileBlob(client, key);
      expect(Buffer.from(hit!.data).toString()).toBe("approved synthetic pixels");
    });
    const hit = raw.mock.calls[1]?.[0];
    expect(hit?.sql).toContain('pg_catalog.sha256(f."data")');
    expect(hit?.sql).toContain('FROM "qa_cache"."FileBlob"');
    expect(hit?.sql).toContain('a."ownerId" = g."ownerId"');
  });

  it("replaces changed pixels, respects revoked eligibility, and sees a deleted row", async () => {
    const { client, raw, replace, revoke, deleted } = fixture();
    await withWorkerFileBlobs(url, "game_one", async () => {
      await readWorkerFileBlob(client, key);
      replace("new approved synthetic pixels");
      expect(Buffer.from((await readWorkerFileBlob(client, key))!.data).toString()).toBe("new approved synthetic pixels");
      revoke();
      await readWorkerFileBlob(client, key);
      await readWorkerFileBlob(client, key);
      expect(raw.mock.calls[3]?.[0].values.some(Buffer.isBuffer)).toBe(false);
      deleted();
      expect(await readWorkerFileBlob(client, key)).toBeNull();
    });
  });

  it("keeps cache state inside its turn and uses ordinary reads for out-of-scope inputs", async () => {
    const { client, raw, ordinary } = fixture();
    const receipt = { worldId: "game_one:board-wizard", contentType: "test/receipt" };
    await expect(withWorkerFileBlobs(url, "game_one", async () => {
      await readWorkerFileBlob(client, key);
      await readWorkerFileBlob(client, "private/ast_source.jpg");
      await readWorkerFileBlob(client, "another-game-receipt", { ...receipt, worldId: "game_two:board-wizard" });
      throw Error("end of turn");
    })).rejects.toThrow("end of turn");
    await withWorkerFileBlobs(url, "game_one", () => readWorkerFileBlob(client, key));
    await readWorkerFileBlob(client, key);
    expect(raw).toHaveBeenCalledTimes(2);
    expect(raw.mock.calls[1]?.[0].values.some(Buffer.isBuffer)).toBe(false);
    expect(ordinary).toHaveBeenCalledTimes(3);
  });

  it("propagates a failed database recheck instead of serving the retained bytes", async () => {
    const { client, raw } = fixture();
    await withWorkerFileBlobs(url, "game_one", async () => {
      await readWorkerFileBlob(client, key);
      raw.mockRejectedValueOnce(new Error("database unavailable"));
      await expect(readWorkerFileBlob(client, key)).rejects.toThrow("database unavailable");
    });
  });

  it("rechecks a carried identity in the next turn and expires that process copy", async () => {
    const { client, raw, deleted } = fixture(true);
    const turn = (gameId: string) => withWorkerFileBlobs(url, gameId, () => readWorkerFileBlob(client, key));
    vi.useFakeTimers();
    try {
      await turn("game_one");
      await turn("game_one");
      await turn("game_two");
      expect(raw.mock.calls[1]?.[0].values.some(Buffer.isBuffer)).toBe(true);
      expect(raw.mock.calls[2]?.[0].values.some(Buffer.isBuffer)).toBe(false);
      vi.advanceTimersByTime(120_001);
      await turn("game_one");
      expect(raw.mock.calls[3]?.[0].values.some(Buffer.isBuffer)).toBe(false);
      deleted();
      expect(await turn("game_one")).toBeNull();
    } finally {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
  });

  it("evicts across two games under the shared byte cap without sharing their bytes", async () => {
    const data = Buffer.alloc(12 * 1024 * 1024, 7);
    const dig = createHash("sha256").update(data).digest();
    const raw = vi.fn(async (query: Prisma.Sql) => {
      const bound = query.values.find((value): value is Buffer => Buffer.isBuffer(value));
      return [{ key, data: bound?.equals(dig) ? null : data, cacheable: true,
        carryIdentity: false, contentType: "test/receipt", createdAt: new Date(0) }];
    });
    const client = { $queryRaw: raw } as unknown as FileBlobReadClient;
    const read = (gameId: string, fileKey: string) => readWorkerFileBlob(client, fileKey, {
      worldId: `${gameId}:board-wizard`, contentType: "test/receipt",
    });
    await withWorkerFileBlobs(url, "game_one", async () => {
      await read("game_one", "fixture-0");
      await withWorkerFileBlobs(url, "game_two", async () => {
        for (let index = 0; index < 8; index++) await read("game_two", `fixture-${index}`);
        expect(raw.mock.calls[1]?.[0].values.some(Buffer.isBuffer)).toBe(false);
        await read("game_two", "fixture-7");
        expect(raw.mock.calls.at(-1)?.[0].values.some(Buffer.isBuffer)).toBe(true);
      });
      await read("game_one", "fixture-0");
      expect(raw.mock.calls.at(-1)?.[0].values.some(Buffer.isBuffer)).toBe(false);
    });
  });
});
