import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { readWorkerFileBlob, withWorkerFileBlobs, type FileBlobReadClient } from "../worker-file-blobs";

const url = "postgresql://example.invalid/replay?schema=qa_cache";
const key = "private/ast_sheet.png";

function fixture() {
  let bytes: Buffer | null = Buffer.from("approved synthetic pixels");
  let eligible = true;
  const row = () => bytes && { key, data: Buffer.from(bytes), contentType: "image/png", createdAt: new Date(0) };
  const raw = vi.fn(async (query: Prisma.Sql) => {
    const current = row();
    if (!current) return [];
    const bind = query.values.find((value): value is Buffer => Buffer.isBuffer(value));
    const matches = eligible && bind?.equals(createHash("sha256").update(current.data).digest());
    return [{ ...current, cacheable: eligible, data: matches ? null : current.data }];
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
});
