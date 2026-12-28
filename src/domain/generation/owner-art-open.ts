import { z } from "zod";

/** The owner decides whenever the review is not certain (owner-art-open/v1). */
export const OWNER_ART_OPEN = "owner-art-open/v1" as const;

/** What to tell the owner, most important first. */
export const OWNER_ART_CONCERNS = ["face-medium", "likeness", "age", "body", "neighbours", "seam", "framing", "placement",
  "scale", "style", "lighting", "wardrobe", "variety", "unsure"] as const;
export type OwnerArtConcern = typeof OWNER_ART_CONCERNS[number];

/** A failure of one of these is a wrong child, a lost face or a broken body: never the owner's to waive. */
const HARD: Readonly<Record<string, OwnerArtConcern>> = {
  faceLikeness: "likeness", faceReadable: "likeness", childPresent: "body", childOnlyOnce: "body", childComplete: "body",
  photoLikeness: "likeness", canonicalAgreement: "likeness", faceVisible: "likeness",
};
const SOFT: Readonly<Record<string, OwnerArtConcern>> = {
  ageAppropriate: "age", perceivedAge: "age", pictureWhole: "framing", severeSeam: "seam", neighborsIntact: "neighbours",
  groundContact: "placement", scaleRight: "scale", styleMatch: "style", lightingMatch: "lighting", requiredWardrobe: "wardrobe",
};
const SUBJECT = ["photoLikeness", "canonicalAgreement", "faceVisible", "perceivedAge", "requiredWardrobe"] as const;
const QUALITY = ["childPresent", "childOnlyOnce", "childComplete", "faceLikeness", "faceReadable", "ageAppropriate", "pictureWhole",
  "severeSeam", "neighborsIntact", "groundContact", "scaleRight", "styleMatch", "lightingMatch"] as const;
const status = z.enum(["pass", "fail", "unsure"]);
const located = z.object({ check: z.string(), where: z.string().trim().min(1), kind: z.string().optional() });
const every = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map(key => [key, status])) as Record<K, typeof status>;
const edge = z.object({ status });
const qualityAnswer = z.object({ hides: z.array(z.object({ hideId: z.string(), verdict: z.object({
  ...every(QUALITY), faults: z.array(located),
  faceRendering: z.object({ status: z.enum(["illustrated", "photographic", "three-dimensional", "unreadable", "unrendered", "uncertain"]) }),
  boundaryIntegrity: z.object({ top: edge, bottom: edge, left: edge, right: edge }),
}) })).length(1) });
const subjectAnswer = z.object({ hideId: z.string(), faults: z.array(located),
  checks: z.record(z.enum(SUBJECT), z.object({ status: z.enum([...status.options, "not-required"]),
    estimatedMinYears: z.number().optional(), estimatedMaxYears: z.number().optional() })) });
const hardFace = new Set(["photographic-face", "three-dimensional-face"]);

export type OwnerArtEvidence = {
  readonly hideId: string;
  /** The two parts of one authenticated answer, exactly as the review gave them. */
  readonly quality: string | null; readonly subject: string | null;
  /** The child's stated age, against the review's own estimate. */
  readonly ageYears?: number;
  /** Every person the anatomy trace read. Null when it could not be read. */
  readonly people: readonly { readonly role: "target" | "bystander" | null; readonly disposition: "pass" | "repair" | "unresolved" }[] | null;
  readonly doubt: boolean; readonly repeatedLook?: boolean;
  /** The exact comparisons with the board's own figures and with the returned head. */
  readonly neighboursPreserved?: boolean; readonly headWhole?: boolean;
};
export type OwnerArtAssessment = { readonly approvable: boolean; readonly blocked: readonly OwnerArtConcern[]; readonly concerns: readonly OwnerArtConcern[] };

const UNREADABLE: OwnerArtAssessment = { approvable: false, blocked: ["unsure"], concerns: [] };
const read = <T>(schema: z.ZodType<T>, raw: string | null): T | null => {
  try { return schema.safeParse(JSON.parse(raw ?? "")).data ?? null; } catch { return null; }
};

/** Which reviewed picture may be offered for approval, and what bothered the review.
 * Only an outright refusal blocks, never a doubt. A missing or partial answer proves nothing and blocks too. */
export function assessOwnerArt(evidence: OwnerArtEvidence): OwnerArtAssessment {
  const verdict = read(qualityAnswer, evidence.quality)?.hides[0], subject = read(subjectAnswer, evidence.subject);
  const people = evidence.people;
  if (!verdict || !subject || verdict.hideId !== evidence.hideId || subject.hideId !== evidence.hideId ||
      !people?.some(person => person.role !== "bystander")) return UNREADABLE;
  const answer = verdict.verdict;
  const blocked = new Set<OwnerArtConcern>(), concerns = new Set<OwnerArtConcern>();
  const decide = (check: string, value: string, faults: readonly { check: string }[]) => {
    const named = faults.some(fault => fault.check === check);
    if (value === "not-required" || value === "pass" && !named) return;
    // A pass that the answer's own fault contradicts is a doubt.
    if (HARD[check] && value === "fail") blocked.add(HARD[check]);
    else concerns.add(HARD[check] ?? SOFT[check] ?? "unsure");
  };
  for (const check of QUALITY) decide(check, answer[check], answer.faults);
  for (const check of SUBJECT) decide(check, subject.checks[check].status, subject.faults);
  const face = answer.faceRendering.status;
  if (face === "uncertain") concerns.add("face-medium");
  else if (face !== "illustrated") blocked.add("face-medium");
  if (answer.faults.some(fault => fault.kind && hardFace.has(fault.kind))) blocked.add("face-medium");
  if (Object.values(answer.boundaryIntegrity).some(side => side.status !== "pass")) concerns.add("framing");
  for (const person of people) {
    if (person.disposition === "pass") continue;
    if (person.role === "bystander") concerns.add("neighbours");
    else (person.disposition === "repair" ? blocked : concerns).add("body");
  }
  if (evidence.neighboursPreserved === false) concerns.add("neighbours");
  if (evidence.headWhole === false) concerns.add("framing");
  const { estimatedMinYears: youngest, estimatedMaxYears: oldest } = subject.checks.perceivedAge, age = evidence.ageYears;
  if (age !== undefined && youngest !== undefined && oldest !== undefined && (age < youngest || age > oldest)) concerns.add("age");
  if (evidence.repeatedLook) concerns.add("variety");
  if (evidence.doubt) concerns.add("unsure");
  const inOrder = (found: ReadonlySet<OwnerArtConcern>) => OWNER_ART_CONCERNS.filter(concern => found.has(concern));
  return { approvable: !blocked.size, blocked: inOrder(blocked), concerns: inOrder(concerns) };
}
