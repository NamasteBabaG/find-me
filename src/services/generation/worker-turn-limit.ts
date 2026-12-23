import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { withTransactionRetry } from "../../infra/db/retry-write-conflict";

export const PRODUCTION_WORKER_TURNS = 8;
const id = "aud_generation_worker_turns_v1";
const action = "generation:worker-turns/v1";
const lease = z.object({
  gameKey: z.string().regex(/^[a-f0-9]{64}$/),
  token: z.string().uuid(),
  until: z.number().int().positive(),
}).strict();
const state = z.array(lease).max(PRODUCTION_WORKER_TURNS);
type Turn = z.infer<typeof lease>;

async function change<T>(db: PrismaClient, update: (current: Turn[]) => { result: T; next?: Turn[] }) {
  return withTransactionRetry(db, async tx => {
    const row = await tx.auditLog.findUnique({ where: { id } });
    if (row && (row.actorType !== "SYSTEM" || row.actorId !== null || row.action !== action ||
        row.entityType !== "System" || row.entityId !== action))
      throw Error("WORKER_TURNS: invalid gate");
    const now = Date.now();
    const current = state.parse(JSON.parse(row?.metaJson ?? "[]")).filter(turn => turn.until > now);
    const { result, next } = update(current);
    if (!next) return result;
    const metaJson = JSON.stringify(next);
    if (row) {
      const written = await tx.auditLog.updateMany({ where: { id, metaJson: row.metaJson }, data: { metaJson } });
      if (written.count !== 1) throw Error("WORKER_TURNS: gate changed");
    } else {
      await tx.auditLog.create({ data: { id, actorType: "SYSTEM", action, entityType: "System", entityId: action, metaJson } });
    }
    return result;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 2500, timeout: 5000 });
}

/** A route-level lease shared by normal and maintenance dispatch across all
 * Vercel instances. Capacity affects admission only. There is no order write. */
export async function claimProductionWorkerTurn(db: PrismaClient, gameId: string, until: number) {
  const token = randomUUID();
  const gameKey = createHash("sha256").update(gameId).digest("hex");
  try {
    return await change(db, current => {
      if (current.length >= PRODUCTION_WORKER_TURNS || current.some(turn => turn.gameKey === gameKey))
        return { result: null };
      return { result: token, next: [...current, { gameKey, token, until }] };
    });
  } catch (error) {
    // A concurrency loss, exhausted connection pool or uncertain commit may
    // leave a short lease behind. Another scheduled pass can retry admission;
    // this handler never starts the work without confirmed ownership.
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2002", "P2024", "P2028", "P2034"].includes(error.code)) return null;
    throw error;
  }
}

export async function releaseProductionWorkerTurn(db: PrismaClient, token: string) {
  await change(db, current => {
    const next = current.filter(turn => turn.token !== token);
    return { result: undefined, ...(next.length === current.length ? {} : { next }) };
  });
}
