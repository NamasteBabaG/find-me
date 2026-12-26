import type { PatchRectangle } from "../scene/local-patch-return-region";
import { GIZA_FOOTWEAR_AUTHORING } from "../../../content/detectives/giza-footwear-return-v1";
import { hasIllustratedPlayerArtFace, playerArtBoundary, playerArtFaultWithFinish } from "./player-art-faults";
import type { ContinuityReading } from "../scene/local-patch-body-continuity";
import { z } from "zod";

export const GIZA_FOOTWEAR_RETURN = "giza-footwear-return/v1" as const;
export const GIZA_FOOTWEAR_HIDE = GIZA_FOOTWEAR_AUTHORING.hideId;

const { band, runner, ribbon, hoop, foreground } = GIZA_FOOTWEAR_AUTHORING;
const protectedRegions = [runner, ribbon, hoop, foreground];
const wholeWidth = 512, wholeHeight = 768, stride = 4;

const distance = (r: PatchRectangle, x: number, y: number) =>
  Math.max(r.left - x, r.top - y, x - (r.left + r.width - 1), y - (r.top + r.height - 1), 0);

function opaqueNativeCrop(rgba: Uint8Array) {
  if (rgba.length !== wholeWidth * wholeHeight * stride) return false;
  for (let i = 3; i < rgba.length; i += stride) if (rgba[i] !== 255) return false;
  return true;
}

/** Extend the exact previously reviewed primary painting using its own RAW.
 * The caller authenticates the public source, purchase and baseline. This
 * operation does not infer where the shoes are or decide picture quality. */
export function composeGizaFootwearReturn(source: Uint8Array, shipping: Uint8Array, raw: Uint8Array) {
  if (![source, shipping, raw].every(opaqueNativeCrop)) throw Error("Giza footwear requires opaque native RGBA crops");
  // The foreground is retained from the existing composite. It must still
  // match the public source around the runner where the two images meet.
  for (let y = runner.top; y < runner.top + runner.height; y++) {
    for (let x = runner.left; x < runner.left + runner.width; x++) {
      const index = (y * wholeWidth + x) * stride;
      if ([0, 1, 2].some(c => source[index + c] !== shipping[index + c]))
        throw Error("Giza footwear requires the original foreground runner");
    }
  }
  const pixels = new Uint8Array(shipping);
  let changed = 0;
  for (let y = band.top; y < band.top + band.height; y++) {
    for (let x = band.left; x < band.left + band.width; x++) {
      const edge = Math.min(x - band.left, band.left + band.width - 1 - x, y - band.top, band.top + band.height - 1 - y);
      const weight = Math.min(1, edge / 8, ...protectedRegions.map(region => distance(region, x, y) / 4));
      if (weight <= 0) continue;
      const i = (y * wholeWidth + x) * stride;
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(shipping[i + c]! * (1 - weight) + raw[i + c]! * weight);
      if ([0, 1, 2].some(c => pixels[i + c] !== shipping[i + c])) changed++;
    }
  }
  return { pixels, changed, policy: GIZA_FOOTWEAR_RETURN };
}

const pass = z.literal("pass"), fail = z.literal("fail");
const quality = z.object({ hides: z.array(z.object({ hideId: z.literal(GIZA_FOOTWEAR_HIDE),
  verdict: z.object({
    verdict: fail, childPresent: pass, childOnlyOnce: pass, childComplete: fail, pictureWhole: fail, styleMatch: pass,
    scaleRight: pass, groundContact: pass, faceLikeness: pass, faceReadable: pass, severeSeam: fail,
    ageAppropriate: pass, lightingMatch: pass, neighborsIntact: pass, faults: z.array(playerArtFaultWithFinish).min(3),
    boundaryIntegrity: z.object({ top: playerArtBoundary, bottom: playerArtBoundary, left: playerArtBoundary, right: playerArtBoundary }),
  }),
})).length(1) });
const footwear = /\b(?:shoe|foot|feet|heel|toe|ankle|sole)s?\b/i;
const cut = /\b(?:cut|clip|truncat|slic)\w*/i;
const bottomEdge = /\b(?:bottom|lower)\b/i;
const allowedFaults = ["childComplete", "pictureWhole", "severeSeam", "boundaryIntegrity.bottom"];

/** The review must bind a shipping-only footwear cut and separately locate
 * those pixels in RAW. A different anatomy or identity problem cannot enter. */
export function readGizaFootwearRefusal(qualityRaw: string | null, continuity: ContinuityReading | null) {
  if (!continuity?.ok || !hasIllustratedPlayerArtFace(qualityRaw, GIZA_FOOTWEAR_HIDE)) return null;
  let doc: unknown;
  try { doc = JSON.parse(qualityRaw ?? ""); } catch { return null; }
  const read = quality.safeParse(doc);
  if (!read.success) return null;
  const check = read.data.hides[0]!.verdict, { bottom, ...edges } = check.boundaryIntegrity;
  if (bottom.status !== "fail" || bottom.severity !== "glaring" ||
    Object.values(edges).some(edge => edge.status !== "pass" || edge.severity !== "none") ||
    check.faults.some(f => !allowedFaults.includes(f.check) || f.severity !== "glaring" || f.kind !== "other" || !footwear.test(f.where)) ||
    !allowedFaults.slice(0, 3).every(required => check.faults.some(f => f.check === required))) return null;
  if (!check.faults.some(f => f.check === "childComplete" && /\b(?:shipping|after)\b/i.test(f.where) && cut.test(f.where) &&
    /(?:\bRAW\b.{0,140}\b(?:complete|present|visible|intact)\b|\b(?:complete|present|visible|intact)\b.{0,95}\bRAW\b)/i.test(f.where)) ||
    !check.faults.some(f => f.check === "pictureWhole" && cut.test(f.where)) ||
    !check.faults.some(f => ["boundaryIntegrity.bottom", "childComplete"].includes(f.check) && bottomEdge.test(f.where))) return null;
  const cutCases = continuity.people.filter(person => person.state === "broken");
  if (cutCases.length !== 1 || continuity.people.some(person => person.state === "unsure" ||
      person !== cutCases[0] && person.faults.length > 0)) return null;
  const broken = cutCases[0]!, location = broken.faults[0];
  if (broken.role === "bystander" || !broken.visibleBody || broken.headConnection !== "connected" ||
      broken.faults.length !== 1 || location?.kind !== "hard-cut" || !footwear.test(location.where) || !bottomEdge.test(location.where)) return null;
  return { locatedBoundary: check.faults.filter(f => f.check === "boundaryIntegrity.bottom").map(f => f.where) };
}
