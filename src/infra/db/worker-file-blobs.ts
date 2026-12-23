import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { sqlTable } from "./sql-table";

type BlobRow = Prisma.FileBlobGetPayload<object>;
export type FileBlobReadClient = Pick<Prisma.TransactionClient, "fileBlob">
  & Partial<Pick<Prisma.TransactionClient, "$queryRaw">>;
type Scope = {
  id: number;
  gameId: string;
  files: Prisma.Sql;
  games: Prisma.Sql;
  assets: Prisma.Sql;
  children: Prisma.Sql;
  active: boolean;
  keys: Set<string>;
};
type Entry = { scope: Scope; bytes: Buffer; sha256: Buffer };

const MAX_BYTES = 96 * 1024 * 1024;
const MAX_ENTRY_BYTES = 12 * 1024 * 1024;
const MAX_ENTRIES = 192;
const GENERATED_KEY = /^(?:private|game)\/(ast_[a-zA-Z0-9_-]{1,149})\.(?:png|webp)$/;
const current = new AsyncLocalStorage<Scope>();
const cache = new Map<string, Entry>();
let bytesUsed = 0;
let scopeId = 0;

function remove(key: string) {
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  entry.scope.keys.delete(key);
  bytesUsed -= entry.bytes.length;
  entry.bytes.fill(0);
}

function save(scope: Scope, key: string, bytes: Uint8Array) {
  if (!scope.active || bytes.length === 0 || bytes.length > MAX_ENTRY_BYTES) return;
  remove(key);
  while (bytesUsed + bytes.length > MAX_BYTES || cache.size >= MAX_ENTRIES) {
    const first = cache.keys().next();
    if (first.done) return;
    remove(first.value);
  }
  const copy = Buffer.from(bytes);
  cache.set(key, { scope, bytes: copy, sha256: createHash("sha256").update(copy).digest() });
  scope.keys.add(key);
  bytesUsed += copy.length;
}

/** Cache only during a scheduled turn. An expired turn cannot keep pixels via
 * async continuations, and the memory limit is shared across concurrent games. */
export async function withWorkerFileBlobs<T>(databaseUrl: string | undefined, gameId: string, run: () => Promise<T>): Promise<T> {
  if (!databaseUrl || !/^postgres(?:ql)?:\/\//.test(databaseUrl)) return run();
  const scope: Scope = { id: ++scopeId, gameId, active: true, keys: new Set(),
    files: sqlTable("FileBlob", databaseUrl), games: sqlTable("Game", databaseUrl),
    assets: sqlTable("Asset", databaseUrl), children: sqlTable("ChildProfile", databaseUrl) };
  try { return await current.run(scope, run); }
  finally {
    scope.active = false;
    for (const key of scope.keys) remove(key);
  }
}

/** The caller's checks still authorize the read. The cache serves pixels only
 * after the same client/transaction has seen a live matching digest and scope.
 * Ordinary web reads, source photos and unrelated receipts use the original lookup. */
export async function readWorkerFileBlob(db: FileBlobReadClient, key: string, receipt?: { worldId: string; contentType: string }): Promise<BlobRow | null> {
  const scope = current.getStore();
  const assetId = receipt ? null : GENERATED_KEY.exec(key)?.[1];
  if (!scope?.active || !db.$queryRaw || (!assetId && receipt?.worldId !== `${scope.gameId}:board-wizard`))
    return db.fileBlob.findUnique({ where: { key } });

  const cacheKey = `${scope.id}:${key}`;
  const entry = cache.get(cacheKey);
  const scopeJoin = Prisma.sql`LEFT JOIN ${scope.games} AS g ON g."id" = ${scope.gameId}
      AND g."deletedAt" IS NULL AND g."status" <> 'DELETED'`;
  const linkedAsset = assetId ? Prisma.sql`LEFT JOIN ${scope.assets} AS a ON a."id" = ${assetId}
      AND a."storagePath" = f."key" AND a."ownerId" = g."ownerId"
      AND a."status" = 'READY' AND a."deletedAt" IS NULL
    LEFT JOIN ${scope.children} AS p ON p."id" = g."childProfileId" AND p."ownerId" = g."ownerId"
      AND p."deletedAt" IS NULL` : Prisma.empty;
  const eligible = receipt ? Prisma.sql`g."id" IS NOT NULL AND f."contentType" = ${receipt.contentType}`
    : Prisma.sql`g."id" IS NOT NULL AND (
        (a."type" = 'IDENTITY_SHEET' AND a."visibility" = 'PRIVATE' AND a."id" = p."identityAssetId") OR
        (a."type" = 'AVATAR' AND a."visibility" = 'GAME' AND a."id" = p."avatarAssetId") OR
        (a."type" = 'TARGET_SPRITE' AND a."visibility" = 'GAME' AND a."providerRequestId" = g."id")
      )`;
  const payload = entry ? Prisma.sql`CASE WHEN ${eligible} AND pg_catalog.sha256(f."data") = ${entry.sha256}
    THEN NULL ELSE f."data" END` : Prisma.sql`f."data"`;
  const [row] = await db.$queryRaw<(Omit<BlobRow, "data"> & { data: BlobRow["data"] | null; cacheable: boolean | null })[]>(Prisma.sql`
    SELECT f."key", f."contentType", f."createdAt", ${eligible} AS "cacheable", ${payload} AS "data"
    FROM ${scope.files} AS f ${scopeJoin} ${linkedAsset} WHERE f."key" = ${key}
  `);
  if (!row) { remove(cacheKey); return null; }
  const { cacheable, data, ...metadata } = row;
  if (data !== null) {
    if (cacheable) save(scope, cacheKey, data);
    else remove(cacheKey);
    return { ...metadata, data };
  }
  // Another lane may have evicted or replaced the entry during the SQL read.
  if (!entry || !scope.active || cache.get(cacheKey) !== entry) return db.fileBlob.findUnique({ where: { key } });
  cache.delete(cacheKey);
  cache.set(cacheKey, entry);
  return { ...metadata, data: Buffer.from(entry.bytes) };
}
