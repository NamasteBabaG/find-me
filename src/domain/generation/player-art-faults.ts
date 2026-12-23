import { z } from "zod";

export const PLAYER_ART_FAULT_SEVERITY = "player-art-fault-severity/v1" as const;
export const PLAYER_ART_GAME_VIEW = "player-art-game-view/v1" as const;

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

const kind = z.enum(["incidental-prop-detail", "micro-texture-or-registration", "other"]);
export const playerArtFault = z.strictObject({
  check: z.string().trim().min(1),
  where: z.string().trim().min(1).max(600),
  severity: z.enum(["cosmetic", "noticeable", "glaring"]),
  kind,
});

const cosmeticChecks = new Set(["pictureWhole", "severeSeam", "neighborsIntact"]);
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
      faults: z.array(playerArtFault),
      boundaryIntegrity: z.object({
        top: playerArtBoundary, bottom: playerArtBoundary, left: playerArtBoundary, right: playerArtBoundary,
      }),
    }).passthrough(),
  }).passthrough()).length(1),
}).passthrough();

/** Read only the quality projection of an authenticated structured answer.
 * The returned document is a derived view. Billing and publication retain
 * and re-read the original answer, including its severity observations. */
export function readPlayerArtQuality(raw: string | null, hideId: string, acceptNoticeable = false,
  context?: typeof PLAYER_ART_GAME_VIEW): string | null {
  if (!raw) return null;
  try {
    const parsed = quality.safeParse(JSON.parse(raw));
    const row = parsed.success ? parsed.data.hides[0] : undefined;
    if (!parsed.success || !row || row.hideId !== hideId) return null;
    const verdict = row.verdict;
    const small = (severity: string) => severity === "cosmetic" || acceptNoticeable && severity === "noticeable";
    const cosmeticCheck = (fault: z.infer<typeof playerArtFault>) => cosmeticChecks.has(fault.check) ||
      context === PLAYER_ART_GAME_VIEW && fault.check === "childComplete" && fault.kind === "incidental-prop-detail" &&
      verdict.childPresent === "pass" && verdict.childOnlyOnce === "pass" && verdict.faceReadable === "pass";
    const effectiveBoundary = Object.fromEntries(Object.entries(verdict.boundaryIntegrity).map(([key, edge]) => {
      const pass = edge.status === "pass" && edge.severity !== "glaring" || edge.status === "fail" && small(edge.severity) &&
        edge.kind !== "other" && verdict.faults.some(fault => cosmeticCheck(fault) &&
          small(fault.severity) && fault.kind === edge.kind);
      return [key, { status: pass ? "pass" : edge.status === "pass" ? "unsure" : edge.status, observation: edge.observation }];
    }));
    const clearBoundaries = Object.values(effectiveBoundary).every(edge => edge.status === "pass");
    const cosmetic = (fault: z.infer<typeof playerArtFault>) => clearBoundaries &&
      small(fault.severity) && fault.kind !== "other" && cosmeticCheck(fault);
    const faults = verdict.faults.filter(fault => !cosmetic(fault));
    const effective = { ...verdict };
    for (const fault of verdict.faults) {
      if (cosmetic(fault) && !faults.some(other => other.check === fault.check)) effective[fault.check] = "pass";
    }
    return JSON.stringify({ ...parsed.data, hides: [{ ...row, verdict: {
      ...effective, boundaryIntegrity: effectiveBoundary, faults: faults.map(({ check, where }) => ({ check, where })),
    } }] });
  } catch { return null; }
}
