import { FINISH_INDEPENDENT_WORK, type VerifiedWorld } from "../../domain/generation/planner/decide";

type Row = { id: string; status: string; attempts: number; judgeJson: string | null };

/** Only the fenced spare check can supply a settled render fault. Carry it
 * to the world decision for this pass, never across a refresh or a retry. */
export function refusedSparePass(completion: VerifiedWorld["completion"]) {
  const closed = new Map<string, string>();
  return {
    reset() { closed.clear(); },
    defer(row: Row, settledRenderFault: boolean) {
      if (completion !== FINISH_INDEPENDENT_WORK) return false;
      if (settledRenderFault && row.judgeJson) closed.set(row.id, row.judgeJson);
      return true;
    },
    proved(row: Row) {
      return row.attempts === 3 && row.status === "FAILED" && !!row.judgeJson && closed.get(row.id) === row.judgeJson;
    },
  };
}
