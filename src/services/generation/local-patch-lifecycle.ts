import { beginTrialWrite, confirmedWriteConflict, retryDatabaseWrite, withTransactionRetry } from "../../infra/db/retry-write-conflict";
import { Prisma } from "@prisma/client";
import type { Container } from "../container";
import { PrismaRetainedPurchaseStore } from "../../infra/db/prisma-retained-purchase-store";
import type { PurchaseLedger, RetainedPurchase, RetainedPurchaseStore } from "./paid-operation";

export class LocalPatchDeleted extends Error {
  constructor() { super("LOCAL_PATCH_HIDE: this game was deleted; no child imagery may be saved"); }
}

/** Lock Game before any private write, in the same order as deletion. Unlike a
 * job lease, this fence must also cover unlinked, paid evidence from a late worker. */
export async function fenceLocalPatchImages(tx: Prisma.TransactionClient, gameId: string): Promise<void> {
  const live = await tx.game.updateMany({
    where: { id: gameId, deletedAt: null, NOT: { status: "DELETED" } }, data: { deletedAt: null },
  });
  if (live.count !== 1) throw new LocalPatchDeleted();
}

/** A deleted child's bytes are deliberately not retained. A late reply still
 * records its actual bill (or unknown charge) before stopping the pipeline; it
 * must not save a new envelope or start the subsequent judge purchase. */
export class LocalPatchRetainedPurchaseStore implements RetainedPurchaseStore {
  constructor(private readonly c: Container, private readonly gameId: string,
    private readonly ledger: Pick<PurchaseLedger, "settle" | "markUnknown">, private readonly retentionDeadlineAt?: number,
    private readonly retainFence?: (tx: Prisma.TransactionClient) => Promise<void>) {}

  get(worldId: string, requestKey: string) {
    this.checkWorld(worldId);
    return new PrismaRetainedPurchaseStore(this.c.db).get(worldId, requestKey);
  }

  async put(worldId: string, requestKey: string, value: RetainedPurchase) {
    this.checkWorld(worldId);
    // The provider already answered. Give the receipt a bounded drain
    // window even on a late return. This cannot extend a provider deadline,
    // a worker lease or permission for another purchase.
    const now = Date.now();
    const until = Math.max(now + 10_000, Math.min(now + 25_000, this.retentionDeadlineAt ?? Infinity));
    let entered = false;
    try {
      // Only retry the immutable envelope. A provider call is never part of this closure.
      await retryDatabaseWrite(async () => {
        const remaining = until - Date.now();
        if (remaining < 2_000) throw new Error("LOCAL_PATCH_RETAIN: no retention window remains");
        const maxWait = Math.min(5_000, Math.floor(remaining / 3));
        entered = false;
        await this.c.db.$transaction(async tx => {
          entered = true;
          await beginTrialWrite(tx);
          await fenceLocalPatchImages(tx, this.gameId);
          await this.retainFence?.(tx);
          await new PrismaRetainedPurchaseStore(tx).put(worldId, requestKey, value);
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, maxWait, timeout: Math.min(20_000, remaining - maxWait - 1_000) });
      }, {
        deadlineAt: until,
        // P1008 can also be a lost commit acknowledgement. Only a timeout
        // before callback entry is safe to retry without checking the receipt.
        retryAdditional: error => !entered && error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === "P2028" || error.code === "P2024" || error.code === "P1008"),
      });
    } catch (error) {
      if (!(error instanceof LocalPatchDeleted)) {
        // A lost acknowledgement may hide a successful COMMIT. Only a full
        // match (owner world, request, pixels, operation and bill) proves success.
        // Never replay an ambiguous write. Fail closed on a missing receipt.
        const remaining = until - Date.now();
        if (entered && remaining >= 2_000 && !confirmedWriteConflict(error) &&
            (error instanceof Prisma.PrismaClientKnownRequestError ||
              (error instanceof Error && "code" in error && error.code === "storage-unavailable"))) {
          const maxWait = Math.min(5_000, Math.floor(remaining / 3));
          const confirmed = await withTransactionRetry(this.c.db, async tx => {
            const game = await tx.game.findUnique({ where: { id: this.gameId }, select: { status: true, deletedAt: true } });
            if (game?.deletedAt || game?.status === "DELETED") return "deleted" as const;
            return !!game && new PrismaRetainedPurchaseStore(tx).confirms(worldId, requestKey, value);
          }, { maxWait, timeout: Math.min(20_000, remaining - maxWait - 1_000) }, { deadlineAt: until }).catch(() => false);
          if (confirmed === true) return;
          if (confirmed === "deleted") error = new LocalPatchDeleted();
        }
        if (!(error instanceof LocalPatchDeleted)) throw error;
      }
      if (value.evidence) await this.ledger.settle(worldId, requestKey, value.evidence);
      else await this.ledger.markUnknown(worldId, requestKey, value.unknownReason ?? "deleted game received an unpriceable reply");
      throw error;
    }
  }

  private checkWorld(worldId: string) {
    if (worldId !== `${this.gameId}:board-wizard`) throw new Error("LOCAL_PATCH_HIDE: retained world does not belong to this game");
  }
}
