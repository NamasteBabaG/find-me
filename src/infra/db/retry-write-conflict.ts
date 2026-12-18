import { Prisma } from "@prisma/client";

/** Only retry a DB-only unit after a confirmed transaction abort. In particular
 * this never retries transport errors, unknown commits or provider dispatch. */
export async function retryWriteConflict<T>(write: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await write(); }
    catch (error) {
      if (n >= 2 || !(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034") throw error;
      await new Promise(resolve => setTimeout(resolve, (30 + Math.floor(Math.random() * 60)) * (n + 1)));
    }
  }
}
