export type ParallelHideFailure = "subject" | "head" | "provider";

/** An earlier unfinished board owns the next diversity decision for the world. */
export function nextParallelDiversityDecision(boards: readonly (readonly string[])[],
  stateOf: (hideId: string) => "waiting" | "answered" | "decided") {
  for (const board of boards) {
    const states = board.map(stateOf);
    if (states.includes("waiting")) return undefined;
    const next = board[states.indexOf("answered")];
    if (next) return next;
  }
}

export function repeatedParallelHideFailure(failures: Iterable<ParallelHideFailure | undefined>) {
  const seen = new Set<ParallelHideFailure>();
  for (const failure of failures) {
    if (!failure) continue;
    if (seen.has(failure)) return failure;
    seen.add(failure);
  }
}

export function parallelHideReviewFailure(evidence: {
  verdict?: Record<string, unknown>;
  boardReview?: { dual?: { subject?: { failedChecks?: unknown[] } } };
}): ParallelHideFailure | undefined {
  const verdict = evidence.verdict;
  const subject = evidence.boardReview?.dual?.subject?.failedChecks ?? [];
  if (subject.some(check => check === "photoLikeness" || check === "canonicalAgreement" || check === "perceivedAge")
    || verdict?.faceLikeness === "fail" || verdict?.ageAppropriate === "fail") return "subject";
  if (subject.includes("faceVisible") || verdict?.faceReadable === "fail"
    || Array.isArray(verdict?.faults) && verdict.faults.some(fault => fault?.check === "childComplete"
      && typeof fault.where === "string" && fault.where.startsWith("HEAD_RETURN:"))) return "head";
}

/** Fill in board order. In the spread comparison, take one per board each pass. */
export function parallelHideWave<T extends { sceneId: string }>(work: readonly T[], limit: number, spread = false): T[] {
  const boards = new Map<string, T[]>();
  for (const item of work) {
    const group = boards.get(item.sceneId);
    if (group) group.push(item);
    else boards.set(item.sceneId, [item]);
  }
  const groups = [...boards.values()];
  if (!spread) return groups.flat().slice(0, limit);
  const wave: T[] = [];
  for (let index = 0; wave.length < Math.min(limit, work.length); index++) {
    for (const group of groups) {
      if (index < group.length) wave.push(group[index]!);
      if (wave.length >= limit) break;
    }
  }
  return wave;
}

/** A world must drain a wave before using its claim to review or start another. */
export async function runParallelHideWave<T extends { hideId: string }, R extends { hideId: string }>(
  work: readonly T[], run: (item: T) => Promise<R>, classify: (outcome: R) => ParallelHideFailure | undefined,
) {
  if (new Set(work.map(item => item.hideId)).size !== work.length)
    throw Error("LOCAL_PATCH_PARALLEL: the wave contains a repeated hide");
  const settled = await Promise.allSettled(work.map(async item => {
    const result = await run(item);
    if (result.hideId !== item.hideId) throw Error("LOCAL_PATCH_PARALLEL: painting result names a different hide");
    return result;
  }));
  const systemicFailure = repeatedParallelHideFailure(settled.map(result => result.status === "fulfilled" ? classify(result.value) : undefined));
  return { settled, systemicFailure };
}
