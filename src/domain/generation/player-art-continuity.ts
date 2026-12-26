import { z } from "zod";
import { readLocalPatchBodyContinuity, type ContinuityReader } from "../scene/local-patch-body-continuity";
import type { SourceNeighborContract, SourceNeighborReading } from "../scene/local-patch-source-neighbors";
import { playerArtDetailsSchema, type PlayerArtDetail } from "./player-art-faults";
import { readSingleVisualReview, readSingleVisualReviewVersion, SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "./single-visual-review";
import { GIZA_HOOP_SLEEVE, JOURNEY_WINDOW_BODY_MANIFEST, JOURNEY_WINDOW_MANIFEST } from "../../../content/detectives/journey-window-release-v1";
import { TARGET_HEAD_VISIBLE_VERSION, targetHeadAnswerSchema, type TargetHeadEvidence } from "./target-head-return";

const answer = z.strictObject({ cases: z.array(z.record(z.string(), z.unknown())), artDetails: playerArtDetailsSchema });

/** Read a V2 answer's explicit cosmetic observations beside its usual anatomy
 * trace. A weak label is waived only for the same located detail on a coherent
 * person. An actual break, missing limb or doubt is never such an observation. */
export function readPlayerArtContinuity(raw: string | null, hideId: string, reader: ContinuityReader, strictAnatomy = false) {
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
  if (strictAnatomy) return { continuity, details: artDetails };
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
const containsRect = (outer: Rect, inner: Rect) => contains(outer, inner.left, inner.top) &&
  contains(outer, inner.left + inner.width - 1, inner.top + inner.height - 1);
const centerIn = (inner: Rect, outer: Rect) =>
  contains(outer, inner.left + inner.width / 2, inner.top + inner.height / 2);

function mappedPlayerArtFabric(contract: SourceNeighborContract, reading: Extract<SourceNeighborReading, { ok: true }>,
  details: readonly PlayerArtDetail[], head: TargetHeadEvidence | undefined, raw: string | null) {
  if (reading.disposition !== "repair" || !reading.faults.length || !head || head.hideId !== contract.hideId ||
      head.shippingSha256 !== reading.answer.candidateSha256 || !raw) return null;
  const specified = details.filter(detail => detail.kind === "fabric-remnant" && detail.neighbor !== null);
  if (specified.length !== 1) return null;
  const annotation = specified[0]!;
  const { sourceId, afterRef } = annotation.neighbor!;
  if (reading.faults.some(fault => fault.sourceIds.length !== 1 || fault.sourceIds[0] !== sourceId ||
      !["duplicated", "fragmented", "remnants", "explicit-failure"].includes(fault.code))) return null;
  const registered = contract.neighbors.find(n => n.sourceId === sourceId);
  const mapped = reading.answer.neighbors.find(n => n.sourceId === sourceId);
  if (!registered || !mapped || mapped.status !== "fail" || mapped.outcome !== "fragmented" ||
      mapped.remnants !== "present" || mapped.after.length !== 2 || mapped.occluder !== null) return null;
  const detail = mapped.after.find(part => part.ref === afterRef)?.rect;
  const whole = mapped.after.find(part => part.ref !== afterRef)?.rect;
  if (!detail || !whole) return null;
  const crop = contract.crop, returned = contract.returnRect;
  const region = { ...returned, left: crop.left + returned.left, top: crop.top + returned.top };
  let document: { head?: unknown } | null;
  try { document = JSON.parse(raw); } catch { return null; }
  const renderedHead = targetHeadAnswerSchema.safeParse(document?.head);
  if (!renderedHead.success || renderedHead.data.rawCrown !== "pass" || renderedHead.data.shippingCrown !== "pass") return null;
  const target = renderedHead.data.shippingHead;
  const shippingHead = { ...target, left: crop.left + target.left, top: crop.top + target.top };
  return { annotation, sourceId, detail, whole, region, sourceHead: registered.head, shippingHead };
}

/** One confidently located speck can accompany a complete source replacement
 * or bystander. This is the ordinary quality check, including on old games. */
export function provenPlayerArtSourceRemnant(contract: SourceNeighborContract, reading: Extract<SourceNeighborReading, { ok: true }>,
  details: readonly PlayerArtDetail[], head: TargetHeadEvidence | undefined, raw: string | null) {
  const mapped = mappedPlayerArtFabric(contract, reading, details, head, raw);
  if (!mapped) return false;
  const { detail, whole, region, sourceHead, shippingHead } = mapped;
  return containsRect(region, detail) && Math.max(detail.width, detail.height) <= 12 && area(detail) <= 96 && area(detail) * 200 <= area(whole) &&
    (centerIn(sourceHead, whole) || centerIn(shippingHead, whole));
}

const intersects = (a: Rect, b: Rect) => a.left < b.left + b.width && b.left < a.left + a.width &&
  a.top < b.top + b.height && b.top < a.top + a.height;

// A source-neighbor answer can report just the discarded sleeve of the
// replaced hoop player. There must be independent, measured evidence for
// the rendered subject. Never infer a missing bystander's body from a head.
function replacedSleeve(contract: SourceNeighborContract, reading: Extract<SourceNeighborReading, { ok: true }>,
  annotation: PlayerArtDetail, head: TargetHeadEvidence | undefined, raw: string | null) {
  const placement = JOURNEY_WINDOW_MANIFEST.entries[2];
  const source = JOURNEY_WINDOW_BODY_MANIFEST.entries.find(entry => entry.hideId === placement.hideId);
  const sameRect = (a: Rect, b: Rect) => containsRect(a, b) && containsRect(b, a);
  if (!source || contract.hideId !== source.hideId || contract.boardId !== source.boardId ||
      contract.source.sha256 !== source.sourceSha256 || !sameRect(contract.crop, source.crop) ||
      !sameRect(contract.returnRect, placement.returned) || !head || !sameRect(head.returned, placement.returned) ||
      head.hideId !== source.hideId || head.shippingSha256 !== reading.answer.candidateSha256 ||
      head.version !== TARGET_HEAD_VISIBLE_VERSION || !head.retention || head.sourceBindingVersion ||
      annotation.kind !== "fabric-remnant" || annotation.severity !== "cosmetic" ||
      annotation.neighbor?.sourceId !== source.targetSourceId || reading.disposition !== "repair" ||
      !reading.faults.length || reading.faults.some(fault => fault.sourceIds.length !== 1 ||
        fault.sourceIds[0] !== source.targetSourceId || !["fragmented", "remnants", "explicit-failure"].includes(fault.code))) return null;
  const before = contract.neighbors.find(person => person.sourceId === source.targetSourceId);
  const after = reading.answer.neighbors.find(person => person.sourceId === source.targetSourceId);
  const fragment = after?.after[0];
  if (!before || !after || after.status !== "fail" || after.outcome !== "fragmented" ||
      after.remnants !== "present" || after.occluder !== null || after.after.length !== 1 ||
      !fragment || fragment.ref !== annotation.neighbor.afterRef || !raw) return null;
  const review = readSingleVisualReview(raw);
  if (!review || review.doubt) return null;
  let inspected: unknown;
  try { inspected = JSON.parse(raw)?.head; } catch { return null; }
  const face = targetHeadAnswerSchema.safeParse(inspected);
  if (!face.success || face.data.shippingCrown !== "pass" || face.data.rawCrown !== "pass") return null;
  const board = (r: Rect) => ({ ...r, left: r.left + source.crop.left, top: r.top + source.crop.top });
  const detail = fragment.rect, shipping = board(face.data.shippingHead);
  if (Math.max(detail.width, detail.height) > 12 || area(detail) > 96 || area(detail) * 200 > area(source.child) ||
      !containsRect(board(source.returnRect), detail) || !containsRect(board(GIZA_HOOP_SLEEVE), detail) ||
      !centerIn(shipping, before.head) || !containsRect(board(source.returnRect), shipping) ||
      intersects(detail, shipping) || contract.neighbors.some(person => intersects(detail, person.head)) ||
      reading.answer.neighbors.some(person => person !== after && (person.status !== "pass" ||
        person.remnants !== "none" || person.after.some(part => intersects(detail, part.rect))))) return null;
  return { annotation, width: detail.width, height: detail.height, replacedSleeve: true as const };
}

/** Structural support for a final choice after the spent spare is refused.
 * The art and unmodified anatomy verdicts, and the paid proofs, still decide. */
export function finalPlayerArtFabricRemnant(contract: SourceNeighborContract, reading: Extract<SourceNeighborReading, { ok: true }>,
  details: readonly PlayerArtDetail[], head: TargetHeadEvidence | undefined, raw: string | null) {
  const mapped = mappedPlayerArtFabric(contract, reading, details, head, raw);
  if (details.length !== 1) return null;
  if (!mapped) return replacedSleeve(contract, reading, details[0]!, head, raw);
  const { annotation, sourceId, detail, whole, region, sourceHead, shippingHead } = mapped;
  // Require one distinctly smaller region of fabric and all known heads clear.
  // Neither a whole secondary figure nor an uncertain map can qualify.
  if (!containsRect(contract.crop, detail) || !intersects(detail, region) ||
    area(detail) * 20 > area(whole) || detail.width * 3 > whole.width || detail.height * 3 > whole.height ||
    (sourceId === "source-child" ? !centerIn(shippingHead, whole) : !centerIn(sourceHead, whole)) ||
    intersects(detail, shippingHead) || contract.neighbors.some(person => intersects(detail, person.head)) ||
    reading.answer.neighbors.some(person => person.sourceId !== sourceId &&
      (person.status !== "pass" || person.remnants !== "none" || person.after.some(part => intersects(detail, part.rect))))) return null;
  return { annotation, width: detail.width, height: detail.height };
}
