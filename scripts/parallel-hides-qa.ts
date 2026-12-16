import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hasParallelHides, pinParallelHides } from "../src/services/generation/parallel-hide-release";
import { setParallelPilotStopped, withParallelAdmissionLock } from "../src/services/generation/parallel-hide-purchase-budget";
import { readParallelPilotStatus } from "../src/services/generation/parallel-hide-status";

async function main() {
  const [command, gameId, extra] = process.argv.slice(2);
  if (!["enroll", "status", "stop"].includes(command ?? "") || !gameId || !/^game_[a-z0-9]{20}$/.test(gameId) || extra)
    throw Error("Usage: parallel-hides-qa <enroll|status|stop> <game id>");
  const project = JSON.parse(readFileSync(".vercel/project.json", "utf8"));
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (project.projectName !== "find-me-qa" || process.env.APP_ENV !== "qa" || process.env.PAYMENT_PROVIDER !== "mock"
    || url.searchParams.getAll("schema").join(",") !== "qa_parallel_pilot" || !["postgres:", "postgresql:"].includes(url.protocol)
    || process.env.LOCAL_PATCH_PARALLEL_PILOT_GAME_ID !== gameId)
    throw Error("This command requires the named game in the isolated QA project and database");
  const db = new PrismaClient();
  try {
    const enrolled = await hasParallelHides(db, gameId);
    if (command === "enroll" && !enrolled) {
      await withParallelAdmissionLock(db, async tx => {
        const game = await tx.game.findUniqueOrThrow({ where: { id: gameId }, select: {
          status: true, deletedAt: true, paidAt: true, styleVersion: true, searchLevel: true,
          childProfile: { select: { originalPhotoAssetId: true, identityAssetId: true } },
          scenes: { select: { sceneVersion: true } },
        } });
        if (game.deletedAt || game.paidAt || game.childProfile?.originalPhotoAssetId || game.childProfile?.identityAssetId
          || game.status !== "DRAFT" || game.styleVersion !== "local-patch-world-v1" || game.searchLevel !== "detectives"
          || (game.scenes.length !== 0 && game.scenes.length !== 9) || game.scenes.some(scene => scene.sceneVersion !== 13))
          throw Error("Enrollment requires a fresh v13 draft before a photo or payment");
        if (await tx.order.count({ where: { gameId } }) || await tx.generationJob.count({ where: { gameId } })
          || await tx.worldBudgetLedger.count({ where: { worldId: `${gameId}:board-wizard` } }))
          throw Error("The draft already has an order, job or purchase");
        if (await tx.game.count({ where: { id: { not: gameId }, deletedAt: null, status: { in: ["PAID", "AVATAR_GENERATING", "TARGETS_GENERATING"] } } }))
          throw Error("The pilot database already has another generating game");
        await pinParallelHides(tx, gameId);
      });
    }
    if (command === "stop") {
      if (!enrolled) throw Error("The named game is not enrolled");
      await setParallelPilotStopped({ db }, gameId, true);
    }
    console.log(JSON.stringify(await readParallelPilotStatus({ db }, gameId)));
  } finally { await db.$disconnect(); }
}

main().catch(() => { console.error("The QA command failed. Check the isolated project, game ID and stage."); process.exitCode = 1; });
