import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { createWriteLane, withTransactionRetry } from "../../infra/db/retry-write-conflict";

export const PRODUCTION_WORKER_TURNS = 8;
const liveGate = { id: "aud_generation_worker_turns_v1", action: "generation:worker-turns/v1" };
const waitingGate = { id: "aud_generation_worker_waits_v1", action: "generation:worker-waits/v1" };
const WAIT_TTL_MS = 3 * 60_000;
const WAIT_LIMIT = 256;
const lane = createWriteLane();
const gameKey = z.string().regex(/^[a-f0-9]{64}$/);
const lease = z.object({
  gameKey,
  token: z.string().uuid(),
  until: z.number().int().positive(),
}).strict();
const wait = z.object({ gameKey, until: z.number().int().positive() }).strict();
const liveState = z.array(lease).max(PRODUCTION_WORKER_TURNS);
const waitState = z.array(wait).max(WAIT_LIMIT);
type Turn = z.infer<typeof lease>;
type Wait = z.infer<typeof wait>;
type Gate = typeof liveGate;

async function change<T>(db: PrismaClient, update: (active: Turn[], waiting: Wait[], now: number) => {
  result: T; active?: Turn[]; waiting?: Wait[];
}) {
  const transaction = () => withTransactionRetry(db, async tx => {
    const rows = await tx.auditLog.findMany({ where: { id: { in: [liveGate.id, waitingGate.id] } } });
    const row = (gate: Gate) => {
      const stored = rows.find(r => r.id === gate.id);
      if (stored && (stored.actorType !== "SYSTEM" || stored.actorId !== null || stored.action !== gate.action ||
          stored.entityType !== "System" || stored.entityId !== gate.action)) throw Error("WORKER_TURNS: invalid gate");
      return stored;
    };
    const save = async (gate: Gate, value: unknown) => {
      const prior = row(gate), metaJson = JSON.stringify(value);
      if (metaJson === prior?.metaJson) return;
      if (prior) {
        const saved = await tx.auditLog.updateMany({ where: { id: gate.id, metaJson: prior.metaJson }, data: { metaJson } });
        if (saved.count !== 1) throw Error("WORKER_TURNS: gate changed");
      } else await tx.auditLog.create({ data: { ...gate, actorType: "SYSTEM", entityType: "System", entityId: gate.action, metaJson } });
    };
    const now = Date.now();
    const active = liveState.parse(JSON.parse(row(liveGate)?.metaJson ?? "[]")).filter(turn => turn.until > now);
    const waiting = waitState.parse(JSON.parse(row(waitingGate)?.metaJson ?? "[]"))
      .filter(item => item.until > now && !active.some(turn => turn.gameKey === item.gameKey));
    const next = update(active, waiting, now);
    if (next.active) await save(liveGate, next.active);
    if (next.waiting && (next.waiting.length || row(waitingGate))) await save(waitingGate, next.waiting);
    return next.result;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait: 2500, timeout: 5000 }, { attempts: 5, lane });
  try { return await transaction(); }
  catch (error) {
    // Two instances can both see a missing gate on first use. A typed unique
    // conflict rolls back this database-only unit and can be read again.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    return transaction();
  }
}

/** A route-level lease shared by normal and maintenance dispatch across all
 * Vercel instances. Capacity affects admission only. There is no order write. */
export async function claimProductionWorkerTurn(db: PrismaClient, gameId: string, until: number) {
  const token = randomUUID();
  const key = createHash("sha256").update(gameId).digest("hex");
  try {
    return await change(db, (active, waiting, now) => {
      if (until <= now || active.some(turn => turn.gameKey === key)) return { result: null, waiting };
      const index = waiting.findIndex(item => item.gameKey === key);
      const position = index < 0 ? waiting.length : index;
      // Each free lease is available to one of the oldest distinct waiters.
      // A late newcomer cannot repeatedly overtake those games between ticks.
      if (position < PRODUCTION_WORKER_TURNS - active.length) return {
        result: token, active: [...active, { gameKey: key, token, until }], waiting: waiting.filter(item => item.gameKey !== key),
      };
      const renewal = { gameKey: key, until: now + WAIT_TTL_MS };
      if (index >= 0 && waiting[index]!.until - now < WAIT_TTL_MS - 60_000) waiting[index] = renewal;
      else if (index < 0 && waiting.length < WAIT_LIMIT) waiting.push(renewal);
      // A full/failed gate never closes the paid job. The normal scheduler
      // still offers that work next time without resetting its slice history.
      return { result: null, waiting };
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
  await change(db, (active, waiting) => ({ result: undefined, active: active.filter(turn => turn.token !== token), waiting }));
}
