import { z } from "zod";
import { TIME_RENDER_STORYBOOK_V2 } from "./time-render";

export const PLAYER_ART_FAULT_SEVERITY = "player-art-fault-severity/v1" as const;
export const PLAYER_ART_GAME_VIEW = "player-art-game-view/v1" as const;
export const PLAYER_ART_FINAL_CHOICE = "player-art-final-choice/v1" as const;
export const PLAYER_ART_FINAL_CHOICE_V2 = "player-art-final-choice/v2" as const;
export const PLAYER_ART_FINAL_CHOICE_V3 = "player-art-final-choice/v3" as const;
export const PLAYER_ART_FINAL_FABRIC = "source-fabric-at-final-choice/v1" as const;
export const playerArtFinalChoiceSchema = z.enum([PLAYER_ART_FINAL_CHOICE, PLAYER_ART_FINAL_CHOICE_V2, PLAYER_ART_FINAL_CHOICE_V3]);
export type PlayerArtFinalChoice = z.infer<typeof playerArtFinalChoiceSchema>;
export const playerArtContextSchema = z.enum([PLAYER_ART_GAME_VIEW, ...playerArtFinalChoiceSchema.options]);
export const isPlayerArtFinalChoice = (context: unknown): context is PlayerArtFinalChoice =>
  context === PLAYER_ART_FINAL_CHOICE || usesPlayerArtDetails(context);
export function usesPlayerArtDetails(context: unknown): context is typeof PLAYER_ART_FINAL_CHOICE_V2 | typeof PLAYER_ART_FINAL_CHOICE_V3 {
  return context === PLAYER_ART_FINAL_CHOICE_V2 || context === PLAYER_ART_FINAL_CHOICE_V3;
}
export type PlayerArtContext = z.infer<typeof playerArtContextSchema>;

export const PLAYER_ART_FAULT_DIRECTION = [
  "\nPLAYER ART FAULT SEVERITY. Give each located quality fault a severity and a kind.",
  "Use cosmetic only for a secondary prop detail or a tiny texture or registration difference that is unobtrusive at normal play and the game's supported zoom.",
  "Cosmetic never applies to the target's identity, face, age category or anatomy, broken people, a conspicuous join, missing evidence or a wrong play position.",
  "Use noticeable for a located secondary prop or texture detail that is discernible but still harmless to play. It can justify one improved paint.",
  "Anything visible enough to disrupt the scene or harm play is glaring; use other when the fault is outside the two cosmetic kinds.",
  "For each boundary add severity none for a pass, cosmetic or noticeable only for the specified incidental prop or micro texture detail, or glaring for a real break or uncertainty about one.",
  "A minor brush or prop may legitimately touch several checks. Use the same cosmetic kind throughout, including neighborsIntact if every person remains whole.",
  "Keep the separate ancestry, head, subject and continuity checks. Unknown continuity or visibility is never a cosmetic doubt.",
].join(" ");

export const PLAYER_ART_GAME_VIEW_DIRECTION = [
  "\nPLAYER ART GAME VIEW (player-art-game-view/v1). For scene integration, first judge the whole AFTER context around the child as it reads on the game board.",
  "Use enlarged edge panels to locate or confirm a visible problem. A shift, paint texture, or tiny imperfection where a hand meets a prop that only stands out on close inspection is cosmetic.",
  "Do not mark a child's body as incomplete for that prop detail when the person is whole. Apply the same cosmetic kind to all affected checks if you report it.",
  "Use noticeable only for a visible but playable imperfection in the overall scene, so at most one replacement paint can improve it.",
  "Reject conspicuous joins, visibly cut or merged people, broken limbs, wrong identity, unreadable faces and broken placement. Unknown anatomy or identity evidence still requires resolution.",
].join(" ");

export const PLAYER_ART_FINAL_CHOICE_DIRECTION = [
  "\nPLAYER ART FINAL CHOICE (player-art-final-choice/v1). Treat the local seam measurements as evidence, then grade their visible effect in the whole AFTER context.",
  "For a join that is conspicuous but affects only surface colour, texture or registration, use glaring and micro-texture-or-registration. If the scene's people, props and pose are intact, say so.",
  "For any actual break, duplicated or missing content, cut or merged people, wrong identity, unreadable head or unsuitable play placement, use other. Keep the independent subject, head, source-neighbor and anatomy checks strict.",
  "Use incidental-prop-detail only for surface or contact details that leave the prop and person coherent. A minor finish difference visible only in close inspection is cosmetic.",
].join(" ");
export const PLAYER_ART_FINAL_CHOICE_V2_DIRECTION = [
  "\nPLAYER ART FINAL CHOICE (player-art-final-choice/v2). Judge the whole AFTER at play scale. Close views confirm evidence.",
  "Tiny fabric, shoe trim or prop edges are incidental-prop-detail when people, support and placement are whole.",
  "Small differences in shading, line weight or colour are micro-texture-or-registration when the child still fits the scene.",
  "Keep mapped fabric and its fail in the source map. In continuity.artDetails, neighbor gives sourceId and afterRef or is null. Match where exactly to the quality fault.",
  "Grade harmless marks cosmetic or noticeable. Keep intact people coherent. Actual cuts, missing or merged bodies, identity, age, face, support, placement and doubt stay strict. This supersedes the blanket loose-fabric ban.",
].join(" ");
export const PLAYER_ART_FINAL_CHOICE_V3_DIRECTION = [
  "\nPLAYER ART FINAL CHOICE (player-art-final-choice/v3). Inspect the target face in the SHIPPING/AFTER pixels separately from likeness and style.",
  "In verdict.faceRendering give status and an observation about that face. Use illustrated only for a visibly drawn, readable face.",
  "Use photographic for a pasted or photographic face, three-dimensional for a glossy 3D rendered face, unreadable if the facial drawing is lost or unclear, unrendered if the child or face is absent, and uncertain when the medium cannot be verified.",
  "Record a photographic-face or three-dimensional-face fault for an actual photo or 3D face even if likeness passes. Never describe that as a finish difference.",
  "On styleMatch or lightingMatch only, name flat-colour, shading, palette or line-weight when that is the entire flaw on an illustrated face. Use other for an unclassified mismatch. Keep actual breaks, severe joins, missing artwork, identity, face and body distinct.",
].join(" ");
export const PLAYER_ART_SEAM_MEASUREMENT = "LOCAL SEAM MEASUREMENT (RGB differences 0–255, shift px, fractions 0–1): ";

const rgb = z.number().min(0).max(255);
const ratio = z.number().min(0).max(1);
const seamMetricsSchema = z.object({
  borderMeanDiff: rgb, borderMaxDiff: rgb, shift: z.object({ dx: z.int(), dy: z.int() }),
  changedFraction: ratio, strayChangedFraction: ratio,
  verdict: z.enum(["clean", "fade-recommended", "misaligned", "background-rewritten"]),
}).refine(m => m.borderMeanDiff <= m.borderMaxDiff && m.strayChangedFraction <= m.changedFraction);
const severityOrder = { cosmetic: 0, noticeable: 1, glaring: 2 } as const;

export function gradePlayerArtSeam(raw: unknown) {
  const parsed = seamMetricsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const metrics = parsed.data;
  const offset = Math.max(Math.abs(metrics.shift.dx), Math.abs(metrics.shift.dy));
  // Two native pixels can be resampling. Above that, or beyond the usual
  // bounded fade threshold (24/255), the join merits careful visual review.
  const grade: keyof typeof severityOrder = offset > 2 || metrics.borderMeanDiff > 24 || metrics.verdict === "background-rewritten" ? "glaring"
    : offset > 1 || metrics.verdict === "fade-recommended" ? "noticeable" : "cosmetic";
  return { ...metrics, grade };
}

export type PlayerArtSeamGrade = NonNullable<ReturnType<typeof gradePlayerArtSeam>>;
export function comparePlayerArtSeams(a: PlayerArtSeamGrade, b: PlayerArtSeamGrade) {
  const offset = (m: PlayerArtSeamGrade) => Math.hypot(m.shift.dx, m.shift.dy);
  return severityOrder[a.grade] - severityOrder[b.grade] || offset(a) - offset(b)
    || a.borderMeanDiff - b.borderMeanDiff || a.borderMaxDiff - b.borderMaxDiff
    || a.strayChangedFraction - b.strayChangedFraction;
}

const kind = z.enum(["incidental-prop-detail", "micro-texture-or-registration", "other"]);
const finishKinds = ["flat-colour", "shading", "palette", "line-weight"] as const;
const hardFaceKinds = ["photographic-face", "three-dimensional-face"] as const;
const artRef = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$/);
const playerArtDetailSchema = z.strictObject({
  kind: z.enum(["fabric-remnant", "footwear-edge", "prop-edge"]),
  severity: z.enum(["cosmetic", "noticeable"]),
  where: z.string().trim().min(12).max(300),
  neighbor: z.strictObject({ sourceId: artRef, afterRef: artRef }).nullable(),
});
export type PlayerArtDetail = z.infer<typeof playerArtDetailSchema>;
export const playerArtDetailsSchema = z.array(playerArtDetailSchema).max(3);
export const playerArtFault = z.strictObject({
  check: z.string().trim().min(1),
  where: z.string().trim().min(1).max(600),
  severity: z.enum(["cosmetic", "noticeable", "glaring"]),
  kind,
});
export const playerArtFaultWithFinish = playerArtFault.extend({ kind: z.enum([...kind.options, ...finishKinds, ...hardFaceKinds]) });
export const playerArtFaceRendering = z.strictObject({
  status: z.enum(["illustrated", "photographic", "three-dimensional", "unreadable", "unrendered", "uncertain"]),
  observation: z.string().trim().min(12).max(600),
});

const cosmeticChecks = new Set(["pictureWhole", "severeSeam", "neighborsIntact"]);
const finishChecks = new Set(["styleMatch", "lightingMatch"]);
const otherStorybookChecks = [
  "childPresent", "childOnlyOnce", "childComplete", "pictureWhole", "scaleRight", "groundContact",
  "faceLikeness", "faceReadable", "severeSeam", "ageAppropriate", "lightingMatch", "neighborsIntact",
];
export const playerArtBoundary = z.strictObject({
  status: z.enum(["pass", "fail", "unsure"]),
  observation: z.string().trim().min(12).max(600),
  severity: z.enum(["none", "cosmetic", "noticeable", "glaring"]),
  kind,
});
const quality = z.object({
  hides: z.array(z.object({
    hideId: z.string(),
    verdict: z.object({
      faults: z.array(playerArtFaultWithFinish),
      faceRendering: playerArtFaceRendering.optional(),
      boundaryIntegrity: z.object({
        top: playerArtBoundary, bottom: playerArtBoundary, left: playerArtBoundary, right: playerArtBoundary,
      }),
    }).passthrough(),
  }).passthrough()).length(1),
}).passthrough();

type ArtVerdict = z.infer<typeof quality>["hides"][number]["verdict"];
type ArtFault = ArtVerdict["faults"][number];
const namedFinish = new Set<string>(finishKinds);
const hardFace = new Set<string>(hardFaceKinds);
const hasIllustratedFace = (verdict: ArtVerdict) => verdict.faceRendering?.status === "illustrated" &&
  !verdict.faults.some(fault => hardFace.has(fault.kind));

/** The signed selection may only act on an independently illustrated face.
 * A legacy style grade has no positive evidence for this check. */
export function hasIllustratedPlayerArtFace(raw: string | null, hideId: string) {
  try {
    const parsed = quality.safeParse(JSON.parse(raw ?? ""));
    const row = parsed.success ? parsed.data.hides[0] : undefined;
    return !!row && row.hideId === hideId && hasIllustratedFace(row.verdict);
  } catch { return false; }
}

/** Allow precisely the already graded fabric location in a final selection.
 * Other checks and the original paid answer remain intact. */
export function readPlayerArtFinalFabricQuality(raw: string | null, hideId: string, detail: PlayerArtDetail): string | null {
  try {
    const parsed = quality.safeParse(JSON.parse(raw ?? ""));
    const row = parsed.success ? parsed.data.hides[0] : undefined;
    if (!parsed.success || !row || row.hideId !== hideId || detail.kind !== "fabric-remnant" ||
        !hasIllustratedFace(row.verdict)) return null;
    const verdict = row.verdict;
    if (!["pass", "fail"].includes(String(verdict.neighborsIntact)) || verdict.verdict !== verdict.neighborsIntact ||
        verdict.pictureWhole !== "pass" || !verdict.faults.length ||
        verdict.faults.some(fault => fault.where !== detail.where || fault.severity !== detail.severity ||
          fault.kind !== "incidental-prop-detail" || !["neighborsIntact", "pictureWhole"].includes(fault.check)) ||
        Object.values(verdict.boundaryIntegrity).some(edge => edge.status !== "pass" || edge.severity !== "none")) return null;
    const derived = JSON.stringify({ ...parsed.data, hides: [{ ...row, verdict: {
      ...verdict, neighborsIntact: "pass", verdict: "pass", faults: [],
    } }] });
    return readPlayerArtQuality(derived, hideId, false, PLAYER_ART_FINAL_CHOICE_V3);
  } catch { return null; }
}

/** Read only the quality projection of an authenticated structured answer.
 * The returned document is a derived view. Billing and publication retain
 * and re-read the original answer, including its severity observations. */
export function readPlayerArtQuality(raw: string | null, hideId: string, acceptNoticeable = false,
  context?: PlayerArtContext, finalChoice = false, details: readonly PlayerArtDetail[] = [], rankFinish = finalChoice,
  styleReview?: typeof TIME_RENDER_STORYBOOK_V2): string | null {
  if (!raw) return null;
  try {
    const parsed = quality.safeParse(JSON.parse(raw));
    const row = parsed.success ? parsed.data.hides[0] : undefined;
    if (!parsed.success || !row || row.hideId !== hideId) return null;
    const { faceRendering, ...verdict } = row.verdict;
    const guarded = context === PLAYER_ART_FINAL_CHOICE_V3;
    if (styleReview !== undefined && (!guarded || styleReview !== TIME_RENDER_STORYBOOK_V2 || !hideId.startsWith("time-"))) return null;
    const faceBlocked = guarded && !hasIllustratedFace(row.verdict);
    if (guarded && !faceRendering) return null;
    const small = (severity: string, kind: string) => severity === "cosmetic" || acceptNoticeable && severity === "noticeable" ||
      finalChoice && isPlayerArtFinalChoice(context) && severity === "glaring" && kind === "micro-texture-or-registration";
    const cosmeticsOnly = usesPlayerArtDetails(context);
    const pristine = Object.values(verdict.boundaryIntegrity).every(edge => edge.status === "pass" && edge.severity === "none");
    // This recipe asks about illustration medium separately. A purely stylistic
    // doubt (including an unclassified finish) is not a doubt about the medium.
    // The complete raw answer, including every style note, remains on the stage.
    const styleOnly = styleReview === TIME_RENDER_STORYBOOK_V2 && !faceBlocked && pristine && !details.length &&
      ["pass", "fail", "unsure"].includes(String(verdict.styleMatch)) && otherStorybookChecks.every(check => verdict[check] === "pass") &&
      verdict.faults.every(fault => fault.check === "styleMatch");
    const repaintStyle = styleOnly && !rankFinish && verdict.faults.some(fault => fault.severity === "glaring");
    // Require a clean original boundary and explicit, located finish failures.
    // The integrated reader still has to prove all the other required checks.
    const finishOnly = guarded && !faceBlocked && rankFinish && verdict.faults.length > 0 &&
      verdict.faults.every(fault => finishChecks.has(fault.check) && namedFinish.has(fault.kind) && verdict[fault.check] === "fail") &&
      pristine;
    const cosmeticCheck = (fault: ArtFault) => {
      if (cosmeticsOnly && verdict[fault.check] === "unsure") return false;
      if (hardFace.has(fault.kind) || namedFinish.has(fault.kind) && !finishChecks.has(fault.check)) return false;
      if (cosmeticChecks.has(fault.check)) return true;
      if (finishChecks.has(fault.check)) return guarded && !faceBlocked && namedFinish.has(fault.kind) &&
        verdict.childComplete === "pass" && verdict.faceReadable === "pass" && verdict.faceLikeness === "pass";
      if (fault.kind !== "incidental-prop-detail" || verdict.childPresent !== "pass" ||
          verdict.childOnlyOnce !== "pass" || verdict.faceReadable !== "pass") return false;
      if (!cosmeticsOnly) return context !== undefined && fault.check === "childComplete";
      // The call site supplies these details only after reading a complete anatomy trace.
      return details.some(detail => detail.where === fault.where && detail.severity === fault.severity &&
        (detail.kind === "footwear-edge" && (fault.check === "childComplete" || fault.check === "groundContact") ||
          detail.kind === "prop-edge" && fault.check === "childComplete"));
    };
    const effectiveBoundary = Object.fromEntries(Object.entries(verdict.boundaryIntegrity).map(([key, edge]) => {
      const pass = edge.status === "pass" && edge.severity !== "glaring" || edge.status === "fail" && small(edge.severity, edge.kind) &&
        edge.kind !== "other" && verdict.faults.some(fault => cosmeticCheck(fault) &&
          small(fault.severity, fault.kind) && fault.kind === edge.kind &&
          (edge.severity !== "glaring" || fault.severity === "glaring"));
      return [key, { status: pass ? "pass" : edge.status === "pass" ? "unsure" : edge.status, observation: edge.observation }];
    }));
    const clearBoundaries = Object.values(effectiveBoundary).every(edge => edge.status === "pass");
    const cosmetic = (fault: ArtFault) => styleOnly ? !repaintStyle : !faceBlocked && (finishOnly || clearBoundaries &&
      small(fault.severity, fault.kind) && fault.kind !== "other" && cosmeticCheck(fault));
    const faults = verdict.faults.filter(fault => !cosmetic(fault));
    const effective = { ...verdict };
    if (styleOnly) effective.styleMatch = repaintStyle ? "fail" : "pass";
    for (const fault of verdict.faults) {
      if (cosmetic(fault) && !faults.some(other => other.check === fault.check)) effective[fault.check] = "pass";
    }
    const located = faults.map(({ check, where }) => ({ check, where }));
    if (faceBlocked) {
      const check = faceRendering?.status === "unrendered" ? "childPresent"
        : faceRendering?.status === "unreadable" ? "faceReadable" : "styleMatch";
      const where = verdict.faults.find(fault => hardFace.has(fault.kind))?.where ??
        faceRendering?.observation ?? "The shipping image lacks a verified illustrated face.";
      effective[check] = "fail";
      effective.verdict = "fail";
      effective.reason = where;
      if (!located.some(fault => fault.check === check)) located.unshift({ check, where });
    }
    return JSON.stringify({ ...parsed.data, hides: [{ ...row, verdict: {
      ...effective, boundaryIntegrity: effectiveBoundary, faults: located.slice(0, 16),
    } }] });
  } catch { return null; }
}

/** Order only already playable pictures: visible faults first, then their distinct locations. */
export function playerArtVisibleGrade(raw: string | null, hideId: string, details: readonly PlayerArtDetail[] = []) {
  try {
    const result = quality.safeParse(JSON.parse(raw ?? ""));
    const row = result.success ? result.data.hides[0] : undefined;
    if (row?.hideId !== hideId) return null;
    const faults = [...row.verdict.faults, ...details];
    return {
      severity: faults.reduce((highest, fault) => Math.max(highest, severityOrder[fault.severity]), -1),
      locations: new Set(faults.map(fault => fault.where)).size,
    };
  } catch { return null; }
}

type RankedPlayerArt = { shot: { attempt: number }; seam: PlayerArtSeamGrade;
  renderPenalty?: number; visible?: NonNullable<ReturnType<typeof playerArtVisibleGrade>>; finishOnly: boolean; faults: number };
export function comparePlayerArtCandidates(a: RankedPlayerArt, b: RankedPlayerArt) {
  return (a.visible && b.visible ? a.visible.severity - b.visible.severity ||
    (a.renderPenalty ?? 0) - (b.renderPenalty ?? 0) || a.visible.locations - b.visible.locations : 0) ||
    Number(a.finishOnly) - Number(b.finishOnly) || a.faults - b.faults ||
    comparePlayerArtSeams(a.seam, b.seam) || a.shot.attempt - b.shot.attempt;
}
