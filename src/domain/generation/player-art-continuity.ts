import { z } from "zod";
import { readLocalPatchBodyContinuity, type ContinuityReader } from "../scene/local-patch-body-continuity";
import type { SourceNeighborContract, SourceNeighborReading } from "../scene/local-patch-source-neighbors";
import { playerArtDetailsSchema, type PlayerArtDetail } from "./player-art-faults";
import { readSingleVisualReview, readSingleVisualReviewVersion, SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "./single-visual-review";
import { targetHeadAnswerSchema, type TargetHeadEvidence } from "./target-head-return";

const answer = z.strictObject({ cases: z.array(z.record(z.string(), z.unknown())), artDetails: playerArtDetailsSchema });

/** Read a V2 answer's explicit cosmetic observations beside its usual anatomy
 * trace. A weak label is waived only for the same located detail on a coherent
 * person. An actual break, missing limb or doubt is never such an observation. */
export function readPlayerArtContinuity(raw: string | null, hideId: string, reader: ContinuityReader) {
  if (readSingleVisualReviewVersion(raw) !== SINGLE_MEDIUM_VISUAL_REVIEW_VERSION) return null;
  const review = readSingleVisualReview(raw);
  if (!review) return null;
  const parsed = answer.safeParse(JSON.parse(review.continuity));
  if (!parsed.success) return null;
  const { cases, artDetails } = parsed.data;
  if (new Set(artDetails.map(detail => detail.where)).size !== artDetails.length ||
      artDetails.some(detail => detail.neighbor && detail.kind !== "fabric-remnant")) return null;
  const continuity = readLocalPatchBodyContinuity(JSON.stringify({ cases }), [hideId + ":people"], reader);
  if (!continuity.ok || review.doubt) return { continuity, details: [] };
  const details = artDetails;
  const people = continuity.people.map(person => person.state === "coherent" ? {
    ...person,
    faults: person.faults.filter(fault => fault.kind !== "other-anatomy" || !details.some(detail => detail.where === fault.where)),
  } : person);
  return { continuity: { ...continuity, people }, details };
}

type Rect = { left: number; top: number; width: number; height: number };
const area = (r: Rect) => r.width * r.height;
const contains = (r: Rect, x: number, y: number) =>
  x >= r.left && x < r.left + r.width && y >= r.top && y < r.top + r.height;
const centerIn = (inner: Rect, outer: Rect) =>
  contains(outer, inner.left + inner.width / 2, inner.top + inner.height / 2);

/** One confidently located speck can accompany a complete source replacement
 * or bystander. Keep the immutable map, including both references, for audit.
 * A large remnant, missing subject, false geometry or ambiguous map stays hard. */
export function provenPlayerArtSourceRemnant(contract: SourceNeighborContract, reading: Extract<SourceNeighborReading, { ok: true }>,
  details: readonly PlayerArtDetail[], head: TargetHeadEvidence | undefined, raw: string | null) {
  if (reading.disposition !== "repair" || !reading.faults.length || !head || head.hideId !== contract.hideId ||
      head.shippingSha256 !== reading.answer.candidateSha256 || !raw) return false;
  const specified = details.filter(detail => detail.kind === "fabric-remnant" && detail.neighbor !== null);
  if (specified.length !== 1) return false;
  const { sourceId, afterRef } = specified[0]!.neighbor!;
  if (reading.faults.some(fault => fault.sourceIds.length !== 1 || fault.sourceIds[0] !== sourceId ||
      !["duplicated", "fragmented", "remnants", "explicit-failure"].includes(fault.code))) return false;
  const registered = contract.neighbors.find(n => n.sourceId === sourceId);
  const mapped = reading.answer.neighbors.find(n => n.sourceId === sourceId);
  if (!registered || !mapped || mapped.status !== "fail" || mapped.outcome !== "fragmented" ||
      mapped.remnants !== "present" || mapped.after.length !== 2 || mapped.occluder !== null) return false;
  const detail = mapped.after.find(part => part.ref === afterRef)?.rect;
  const whole = mapped.after.find(part => part.ref !== afterRef)?.rect;
  if (!detail || !whole || Math.max(detail.width, detail.height) > 12 || area(detail) > 96 || area(detail) * 200 > area(whole)) return false;
  const crop = contract.crop, returned = contract.returnRect;
  const region = { ...returned, left: crop.left + returned.left, top: crop.top + returned.top };
  if (!contains(region, detail.left, detail.top) || !contains(region, detail.left + detail.width - 1, detail.top + detail.height - 1)) return false;
  let document: { head?: unknown } | null;
  try { document = JSON.parse(raw); } catch { return false; }
  const renderedHead = targetHeadAnswerSchema.safeParse(document?.head);
  if (!renderedHead.success || renderedHead.data.rawCrown !== "pass" || renderedHead.data.shippingCrown !== "pass") return false;
  const target = renderedHead.data.shippingHead;
  return centerIn(registered.head, whole) || centerIn({ ...target, left: crop.left + target.left, top: crop.top + target.top }, whole);
}
