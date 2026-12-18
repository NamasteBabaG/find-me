import { missingSunburstImage, missingSunburstOutput } from "../../domain/generation/sunburst-painter";
import type { RetainedPurchase } from "../../domain/generation/retained-purchase";
import type { WorldBudgetRequest } from "../../domain/generation/world-budget";
import { fixedSourceFailureReceiptSchema } from "../../infra/generation/fixed-source-diagnostics";
import { RETAINED_RENDER_VERSION } from "./local-patch-render";

/** The stored purchase binds the render fingerprint. The inner receipt has
 * its own provider-input fingerprint, distinct from the render fingerprint.
 * A pending receipt may only finish recording a hold, never authorize a retry. */
export function verifiedEmptyImage(request: WorldBudgetRequest, retained: RetainedPurchase,
  phase: "held" | "finish-pending" = "held"): boolean {
  if (request.origin !== "reserved" || request.conflicts.length || "evidence" in request
    || request.scope !== "image" || retained.scope !== "image" || retained.evidence
    || request.requestKey !== retained.requestKey || request.operationFingerprint !== retained.operationFingerprint) return false;
  try {
    const envelope = JSON.parse(retained.bytes.toString());
    const d = fixedSourceFailureReceiptSchema.parse(envelope.failureReceipt);
    if (envelope.version !== RETAINED_RENDER_VERSION || d.worldId !== retained.worldId || d.requestKey !== request.requestKey) return false;
    const stored = { ...request, unknownReason: retained.unknownReason,
      bytesBase64: envelope.bytesBase64, rejected: envelope.rejected };
    return phase === "finish-pending"
      ? request.state === "pending" && !request.unknownReasons.length && missingSunburstOutput(d, stored)
      : request.state === "unknown" && missingSunburstImage(d, stored);
  } catch { return false; }
}
