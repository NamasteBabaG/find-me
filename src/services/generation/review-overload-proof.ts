import type { Prisma } from "@prisma/client";
import type { BackgroundReviewRound } from "../../domain/generation/background-review-round";
import { backgroundRoundOfKey, backgroundRoundsOnImage } from "./continuity-background";
import { singleTransportFaultOf } from "../../domain/generation/single-transport-continuation";
import { KINGDOM_GENERATION_V7, KINGDOM_GENERATION_V8, KINGDOM_GENERATION_V9 } from "./kingdom-generation-release";
import { WORLD_COST_RULE, worldCostPolicyOf } from "./world-cost-rule";

type Reader = Pick<Prisma.TransactionClient, "auditLog">;

/** Use the world's immutable grant. A release switch cannot upgrade an existing world. */
export async function overloadWorld(db: Reader, gameId: string) {
  const pin = await worldCostPolicyOf(db, gameId);
  if (pin?.version === WORLD_COST_RULE) return { journey: true, cap: pin.ceilingMicroUsd };
  if (pin && [KINGDOM_GENERATION_V7, KINGDOM_GENERATION_V8, KINGDOM_GENERATION_V9].some(v => v === pin.version)
    && pin.ceilingOutcome === "hold") return { journey: false, cap: pin.ceilingMicroUsd };
  return null;
}

/** Original Flex and first Default must have terminated on identical evidence.
 * A later successful response may exist when this proof is replayed at publication. */
export async function firstFlexFault(db: Reader, gameId: string, current: BackgroundReviewRound) {
  const rounds = await backgroundRoundsOnImage(db, gameId, current.intent.binding);
  const here = rounds.find(r => r.requestKey === current.intent.requestKey);
  if (!here || here.tier !== "default" || here.terminal?.kind !== "outcome") return null;
  const earlier = rounds.filter(r => r.role === here.role && r.requestKey !== here.requestKey
    && r.terminal?.kind === "outcome" && r.terminal.at <= (current.claimAt ?? here.at) && r.terminal.state !== "answered");
  const first = earlier[0];
  if (earlier.length !== 1 || first?.tier !== "flex" || first.fingerprint === here.fingerprint
    || first.terminal?.kind !== "outcome" || first.terminal.responseId === here.terminal.responseId) return null;
  const round = await backgroundRoundOfKey(db, gameId, current.intent.worldId, first.requestKey);
  if (!round || round.intent.requestKey !== first.requestKey || round.terminal?.kind !== "outcome") return null;
  if (first.terminal.state === "unpriced" && first.terminal.providerStatus === "failed" && first.terminal.errorCode === "server_is_overloaded")
    return { round, settled: false };
  return singleTransportFaultOf(round) ? { round, settled: true } : null;
}
