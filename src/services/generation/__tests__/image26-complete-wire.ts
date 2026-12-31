import sharp from "sharp";
import { createHash } from "node:crypto";
import { SOURCE_NEIGHBOR_ANSWER_VERSION, SOURCE_NEIGHBOR_BUNDLE_VERSION, SOURCE_NEIGHBOR_GAMEPLAY_ANSWER,
  SOURCE_NEIGHBOR_GAMEPLAY_POLICY, SOURCE_NEIGHBOR_GAMEPLAY_READER, SOURCE_NEIGHBOR_POLICY, SOURCE_NEIGHBOR_READER,
  type SourceNeighborContract } from "../../../domain/scene/local-patch-source-neighbors";
import { localPatchBoardsForVersion } from "../../../domain/scene/local-patch-catalog";
import { IMAGE26 } from "../../../domain/generation/planner/image26";
import { IDENTITY_FEATURES, SHEET_CHECKS } from "../../../domain/generation/identity-sheet-decision";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { SUBJECT_QUALITY_BUNDLE_VERSION } from "../../../domain/generation/subject-quality-bundle";
import { SUBJECT_POLICY_V2 } from "../../../domain/generation/subject-policy";
import { STRUCTURED_MEDIUM_REVIEW } from "../../../domain/generation/visual-review-policy";
import { gradePlayerArtSeam, PLAYER_ART_FINAL_CHOICE_DIRECTION, PLAYER_ART_GAME_VIEW_DIRECTION,
  PLAYER_ART_FINAL_CHOICE_V2_DIRECTION, PLAYER_ART_FINAL_CHOICE_V3_DIRECTION, PLAYER_ART_SEAM_MEASUREMENT } from "../../../domain/generation/player-art-faults";
import { structuredMediumFormat, structuredMediumFault, type StructuredMediumTarget } from "../../../domain/generation/structured-medium-review";
import { subjectPlanOfHide } from "../subject-enrollment";
import { localPatchHideEvidenceIds } from "../local-patch-judge";
import { GOOD_V12_VERDICT, boundHide, longAnswer } from "./local-patch-dual-fixtures";
import { GIZA_FOOTWEAR_AUTHORING } from "../../../../content/detectives/giza-footwear-return-v1";

type Rect = { left: number; top: number; width: number; height: number };
type Figure = { head: Rect; body: Rect; crop?: Rect; identityCorrection?: boolean };
export type SyntheticFinalArt = "deliver" | "finish-only" | "wrong-child" | "identity-spare" | "wrong-child-at-spare" | "fabric-remnant" | "giza-sleeve" | "giza-compare" | "giza-ranked-spare" |
  "giza-footwear" | "giza-footwear-fail" | "giza-footwear-tokyo-fail" | "giza-footwear-spare-pass" | "sweet-flour-pass" | "owner-choice" | "owner-open" | "owner-settled" | "paris-ranked-spare" | "sweet-ranked-spare" | "v3-first" | "v3-second" | "v3-restored";
export const FABRIC_FINAL_HIDE = "sweetworkshop-detectives-hide-2";
/** The hide of each level whose spare is refused, and which of its two primary paintings is the least broken. */
export const TIME_RESTORED = { explorers: { hideId: "time-cave-paintings-explorers-hide-1", best: 1 },
  detectives: { hideId: "time-cave-paintings-detectives-hide-1", best: 2 } } as const;
export const IDENTITY_SPARE_HIDE = "dragoncave-detectives-hide-1";
export const FIRST_IDENTITY_DEFECT = "The painted eyes are too close together compared to the photograph.";
export const SECOND_IDENTITY_DEFECT = "The painted jaw is square instead of the rounded jaw in the approved illustration.";
type Block = { type: string; text?: string; image_url?: string };
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const line = (text: string, prefix: string) => text.split("\n").find(x => x.startsWith(prefix))?.slice(prefix.length);
const native = { width: 512, height: 768 };
const right = (r: Rect) => r.left + r.width;
const bottom = (r: Rect) => r.top + r.height;
const inside = (r: Rect, box: Rect, margin = 0) => r.left >= box.left + margin && r.top >= box.top + margin &&
  right(r) <= right(box) - margin && bottom(r) <= bottom(box) - margin;
const shift = (r: Rect, x: number, y: number) => ({ ...r, left: r.left + x, top: r.top + y });

/** Largest clear rectangle in the requested child envelope. Using the mask's
 * outer bounds alone could paint over protected faces or a foreground rail. */
function opening(alpha: Buffer, box: Rect) {
  if (!inside(box, { ...native, left: 0, top: 0 }) || !Object.values(box).every(Number.isSafeInteger))
    throw Error("Invalid synthetic mask frame");
  const heights = new Int32Array(box.width + 1);
  let best: Rect | undefined;
  for (let y = box.top; y < bottom(box); y++) {
    const columns: number[] = [];
    for (let x = 0; x <= box.width; x++) {
      heights[x] = x < box.width && alpha[y * native.width + box.left + x] === 0 ? heights[x]! + 1 : 0;
      while (columns.length && heights[columns.at(-1)!]! > heights[x]!) {
        const height = heights[columns.pop()!]!, start = (columns.at(-1) ?? -1) + 1, width = x - start;
        if (width >= 20 && height >= 32 && (!best || width * height > best.width * best.height))
          best = { left: box.left + start, top: y - height + 1, width, height };
      }
      columns.push(x);
    }
  }
  if (!best) throw Error("No intact editable region for the synthetic marker");
  return best;
}

async function syntheticPatch(form: FormData, style: Blob, width: number, height: number, serial: number,
    figures: Map<string, Figure>, gameViewSeam: boolean, finalArtSeams?: Map<string, number>, addFootwear = false, sleeve = false,
    savedPaintForCrop?: (crop: Rect) => Buffer | undefined) {
  const mask = form.get("mask");
  if (!(mask instanceof Blob) || width !== 768 || height !== 1152) throw Error("Missing native edit mask or frame");
  const src = Buffer.from(await style.arrayBuffer()), edit = sharp(Buffer.from(await mask.arrayBuffer()));
  for (const meta of await Promise.all([sharp(src).metadata(), edit.metadata()]))
    if (meta.width !== native.width || meta.height !== native.height || meta.format !== "png")
      throw Error("Unaligned synthetic SOURCE or mask");
  const prompt = String(form.get("prompt"));
  const placement = line(prompt, "AUTHORITATIVE PLACEMENT DATA: ");
  const registered: { childEnvelope: Rect; returnWindow: Rect; crop: Rect } | undefined = placement
    ? JSON.parse(placement.replace(/\.$/, "")) : undefined;
  const box = opening(await edit.extractChannel("alpha").raw().toBuffer(),
    registered?.childEnvelope ?? { ...native, left: 0, top: 0 });
  const w = Math.round(box.width * .65), h = Math.round(box.height * .8);
  const x = box.left + Math.floor((box.width - w) / 2);
  const y = sleeve && registered?.crop.left === 2210 && registered.crop.top === 650 ? 208
    : box.top + Math.floor((box.height - h) / 2);
  const side = Math.min(w, Math.round(h * .35));
  const head = { left: x + Math.floor((w - side) / 2), top: y, width: side, height: side };
  const body = { left: x, top: y + side, width: w, height: h - side };
  if (registered && (!inside(head, registered.returnWindow, 12) || !inside(body, registered.returnWindow)))
    throw Error("Synthetic marker outside the authorized return");
  // A simple, recognizable test token with a bright two-eyed head and a
  // different coloured torso. All shapes remain inside fully editable pixels.
  const eye = Math.max(1, Math.round(side / 10));
  const token = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
    '<rect x="' + (head.left - x) + '" width="' + side + '" height="' + side + '" fill="#f4b94a"/>' +
    [.3, .7].map(f => '<circle cx="' + (head.left - x + side * f) + '" cy="' + side * .4 + '" r="' + eye + '" fill="#132d47"/>').join("") +
    '<rect y="' + side + '" width="' + w + '" height="' + body.height + '" fill="rgb(' + ((40 + serial * 5) % 256) + ',92,160)"/></svg>');
  let source = src;
  // The Amazon receipt used this authored crop. Produce a returned border
  // above the local threshold while keeping the center and marker intact.
  const amazon = registered?.crop.left === 3230 && registered.crop.top === 1070;
  const sweetSpare = registered?.crop.left === 2050 && registered.crop.top === 560;
  if (registered && (gameViewSeam && amazon || finalArtSeams && (amazon || sweetSpare))) {
    const pixels = await sharp(src).ensureAlpha().raw().toBuffer();
    const r = registered.returnWindow;
    const key = amazon ? "amazon" : "sweet-spare";
    const attempt = (finalArtSeams?.get(key) ?? 0) + 1;
    finalArtSeams?.set(key, attempt);
    const difference = finalArtSeams && amazon && attempt === 2 ? 44 : 70;
    for (let py = r.top; py < bottom(r); py++) for (let px = r.left; px < right(r); px++) {
      if (Math.min(px - r.left, right(r) - 1 - px, py - r.top, bottom(r) - 1 - py) >= 12) continue;
      const i = (py * native.width + px) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const value = pixels[i + channel]!;
        pixels[i + channel] = value < 128 ? value + difference : value - difference;
      }
    }
    source = await sharp(pixels, { raw: { ...native, channels: 4 } }).png().toBuffer();
  }
  // Keep the current edit window and bind new fixture evidence to the result.
  // A retained crop can supply pixels without copying its old review receipt.
  const savedPaint = registered && savedPaintForCrop?.(registered.crop);
  const subject = savedPaint ? await sharp(savedPaint).extract({ left: x, top: y, width: w, height: h }).png().toBuffer() : token;
  const patches = [{ input: subject, left: x, top: y }];
  if (addFootwear && registered?.crop.left === 2210 && registered.crop.top === 650) patches.push({
    input: await sharp({ create: { width: 52, height: 25, channels: 4, background: "#51433c" } }).png().toBuffer(),
    left: 204, top: 576,
  });
  const painted = await sharp(source).composite(patches).png().toBuffer();
  const png = await sharp(painted).resize(width, height, { fit: "fill" }).png().toBuffer();
  const normalized = await sharp(png).resize(native.width, native.height, { fit: "fill" }).png().toBuffer();
  figures.set(hash(normalized), { head, body, crop: registered?.crop,
    identityCorrection: prompt.includes("IDENTITY CORRECTION FROM THE PREVIOUS PAINT: canonicalAgreement.") &&
      prompt.includes(SECOND_IDENTITY_DEFECT) && !prompt.includes(FIRST_IDENTITY_DEFECT) });
  return png;
}

function namedImage(content: Block[], prefix: string) {
  const at = content.findIndex((b, index) => index > 0 && b.type === "input_text" && b.text?.startsWith(prefix));
  const image = content[at + 1];
  if (at < 0 || image?.type !== "input_image" || !image.image_url?.startsWith("data:image/png;base64,"))
    throw Error("Missing named synthetic visual evidence");
  return Buffer.from(image.image_url.slice("data:image/png;base64,".length), "base64");
}

/** This stub supplies invented assessments only for its own generated markers.
 * Confirm the exact normalized RAW and check patches in the actual shipping
 * pixels. Compact Kingdom carries the crop inside AFTER instead of separately. */
async function targetPixels(content: Block[], prompt: string, hideId: string, figures: Map<string, Figure>) {
  const origin = /SOURCE and SHIPPING 512x768 start at x=(\d+),y=(\d+) within BEFORE and AFTER/.exec(prompt);
  const evidence = "EVIDENCE_ID=" + hideId + ":";
  const raw = namedImage(content, origin ? "RAW: native provider" : evidence + "native-provider-raw ");
  const figure = figures.get(hash(raw));
  if (!figure) throw Error("Review attempted on pixels not produced by this fixture");
  const image = namedImage(content, evidence + (origin ? "after AFTER:" : "native-shipping-crown "));
  const shipping = origin ? await sharp(image).extract({ left: Number(origin[1]), top: Number(origin[2]), ...native }).png().toBuffer() : image;
  const metadata = JSON.parse(line(prompt, "HEAD_RETURN_EVIDENCE: ") ?? "null");
  if (!metadata?.returned) throw Error("Missing native head question");
  const dx = metadata.compoundHeadMask?.sampleX ?? 0, dy = metadata.compoundHeadMask?.sampleY ?? 0;
  const shippingHead = shift(figure.head, -dx, -dy);
  if (!inside(shippingHead, metadata.returned, 1)) throw Error("Synthetic crown outside the shipping window");
  const rgb = (png: Buffer) => sharp(png).removeAlpha().raw().toBuffer();
  const [a, b] = await Promise.all([rgb(raw), rgb(shipping)]);
  for (const area of [figure.head, figure.body]) {
    for (const fraction of [.2, .5, .8]) {
      const x = area.left + Math.floor(area.width * fraction), y = area.top + Math.floor(area.height * fraction);
      const i = (y * native.width + x) * 3, j = ((y - dy) * native.width + x - dx) * 3;
      if (a.length !== b.length || !a.subarray(i, i + 3).equals(b.subarray(j, j + 3)))
        throw Error("Synthetic marker missing from SHIPPING");
    }
  }
  return { rawHead: figure.head, shippingHead, version: metadata.version, crop: figure.crop, returned: metadata.returned as Rect,
    candidate: origin ? undefined : hash(shipping), identityCorrection: figure.identityCorrection };
}

type LossReading = "small" | "glaring" | "identity" | "occupied" | "noticeable" | "spare-small" | "both-wrong";
const observed = (status = "pass") => ({ status, observation: "Controlled observation of a synthetic candidate." });
async function review(content: Block[], format: unknown, sceneVersion: 12 | 13, figures: Map<string, Figure>, seams: Map<string,number>,
    finalArtScenario?: SyntheticFinalArt, bodyRefusals?: ReadonlyMap<string,number>, afterLoss?: LossReading, ownerHides: readonly string[] = []) {
  const prompt = content[0]?.text ?? "", { hideId, attempts } = boundHide(prompt);
  const plan = subjectPlanOfHide(hideId, sceneVersion);
  const index = localPatchBoardsForVersion(sceneVersion).flatMap(board => board.hides).findIndex(h => h.id === hideId);
  if (!plan || index < 0) throw Error("Missing versioned subject binding");
  const head = await targetPixels(content, prompt, hideId, figures);
  const scale = line(prompt, "FACE SCALE journey-face-scale/v1: ");
  const registered = scale && /registered head (\{[^}]+\})\./.exec(scale)?.[1];
  if (scale && !registered) throw Error("Missing source face measurement");
  const inset = (r: Rect) => ({ left: r.left + Math.floor(r.width * .2), top: r.top + Math.floor(r.height * .15),
    width: Math.floor(r.width * .6), height: Math.floor(r.height * .7) });
  const verdict = structuredClone(GOOD_V12_VERDICT);
  const severity = prompt.includes("PLAYER ART FAULT SEVERITY.");
  const gameView = prompt.includes(PLAYER_ART_GAME_VIEW_DIRECTION);
  const playerArtV2 = prompt.includes(PLAYER_ART_FINAL_CHOICE_V2_DIRECTION);
  const playerArtV3 = prompt.includes(PLAYER_ART_FINAL_CHOICE_V3_DIRECTION);
  if (playerArtV3) Object.assign(verdict, { faceRendering: { status: "illustrated", observation: "The synthetic marker has visibly drawn facial details." } });
  const finalArt = playerArtV2 || prompt.includes(PLAYER_ART_FINAL_CHOICE_DIRECTION);
  const identitySpare = finalArt && hideId === IDENTITY_SPARE_HIDE &&
    (finalArtScenario === "identity-spare" || finalArtScenario === "wrong-child-at-spare");
  const identityFault = (afterLoss === "identity" && attempts === 2 || afterLoss === "both-wrong")
    ? { check: "photoLikeness", where: FIRST_IDENTITY_DEFECT }
    : identitySpare && (attempts < 3 || !head.identityCorrection || finalArtScenario === "wrong-child-at-spare")
    ? attempts === 1 ? { check: "photoLikeness", where: FIRST_IDENTITY_DEFECT }
      : { check: "canonicalAgreement", where: SECOND_IDENTITY_DEFECT }
    : finalArt && finalArtScenario === "wrong-child" && hideId === "sweetworkshop-detectives-hide-2"
      ? { check: "photoLikeness", where: "The returned marker is the other synthetic child, not the authorized reference." } : null;
  const identityRejected = identityFault !== null;
  const fabricTest = playerArtV3 && finalArtScenario === "fabric-remnant" && hideId === FABRIC_FINAL_HIDE;
  const sleeve = playerArtV3 && finalArtScenario === "giza-sleeve" && hideId === GIZA_FOOTWEAR_AUTHORING.hideId;
  const plain = finalArtScenario?.startsWith("v3-");
  const refuseBody = attempts <= (bodyRefusals?.get(hideId) ?? 0);
  const ranked = playerArtV3 && (finalArtScenario === "v3-restored" ? hideId === FABRIC_FINAL_HIDE || Object.values(TIME_RESTORED).some(entry => entry.hideId === hideId)
    : finalArtScenario === "sweet-ranked-spare" ? hideId === "sweetworkshop-detectives-hide-3"
    : finalArtScenario === "paris-ranked-spare" ? hideId === "paris-detectives-hide-1"
    : hideId === GIZA_FOOTWEAR_AUTHORING.hideId && (finalArtScenario === "giza-compare" || finalArtScenario === "giza-ranked-spare"));
  const rankedBest = hideId === TIME_RESTORED.detectives.hideId ? TIME_RESTORED.detectives.best : 1;
  const limb = attempts === 2 || ranked && attempts === 1;
  const sleeveWhere = "A tiny fleck of purple fabric beside the intact synthetic hoop player.";
  const footwearScenario = finalArtScenario?.startsWith("giza-footwear") === true;
  const footwearFollowup = prompt.includes("GIZA FOOTWEAR RETURN.");
  const shoeCut = footwearScenario && hideId === GIZA_FOOTWEAR_AUTHORING.hideId &&
    (attempts !== 3 || finalArtScenario !== "giza-footwear-spare-pass") &&
    (!footwearFollowup || finalArtScenario === "giza-footwear-fail");
  const tokyoCase = footwearScenario && hideId === "tokyo-detectives-hide-3";
  const propCut = tokyoCase && attempts !== 3;
  const tokyoSpareCut = tokyoCase && attempts === 3 && finalArtScenario === "giza-footwear-tokyo-fail";
  const shoeWhere = "SHIPPING cuts the lower shoe contours against the bottom return. The shoes are complete and visible in RAW.";
  const fabricWhere = "A small edge of the original apron beside the intact target and unchanged neighbors.";
  const limbWhere = "A standalone hand is detached from the character at the lower edge of the returned image.";
  const cutWhere = "The lower return edge cuts through the knees and leaves the target incomplete.";
  const finalSweet = finalArt && !plain && finalArtScenario !== "sweet-ranked-spare" && finalArtScenario !== "finish-only" && finalArtScenario !== "fabric-remnant" && finalArtScenario !== "sweet-flour-pass" &&
    /^sweetworkshop-detectives-hide-[12]$/.test(hideId);
  const remaining = seams.get(hideId) ?? 0;
  if ((afterLoss === "small" || afterLoss === "noticeable") && attempts === 2 || afterLoss === "spare-small" && attempts === 3) {
    const where = "Tiny colour variation in a background prop, with every person intact.";
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", reason: where,
      faults: [{ check: "pictureWhole", where, severity: "noticeable", kind: afterLoss === "noticeable" ? "other" : "incidental-prop-detail" }] });
  } else if ((afterLoss === "glaring" || afterLoss === "occupied" || afterLoss === "spare-small") && attempts < 3) {
    const where = "A neighbouring figure loses an entire forearm at the middle of the returned picture.";
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", neighborsIntact: "fail", reason: where,
      faults: ["pictureWhole", "neighborsIntact"].map(check => ({ check, where, severity: "glaring", kind: "other" })) });
  } else if (plain && !ranked && !(finalArtScenario === "v3-second" && hideId === FABRIC_FINAL_HIDE && attempts === 1)) {
    // No injected defect on the ordinary v3 publication path.
  } else if (shoeCut || tokyoSpareCut) {
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", childComplete: "fail", severeSeam: "fail", reason: shoeWhere,
      faults: ["pictureWhole", "childComplete", "severeSeam", "boundaryIntegrity.bottom"].map(check =>
        ({ check, where: shoeWhere, severity: "glaring", kind: "other" })) });
    verdict.boundaryIntegrity.bottom = { status: "fail", observation: shoeWhere };
  } else if (propCut || finalArtScenario === "v3-second" || finalArtScenario === "sweet-flour-pass" && hideId === FABRIC_FINAL_HIDE && attempts < 3) {
    const where = "The displaced tray hangs in the air without the visible hand that supported it.";
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", neighborsIntact: "fail", reason: where,
      faults: ["pictureWhole", "neighborsIntact"].map(check => ({ check, where, severity: "glaring", kind: "other" })) });
  } else if (ranked && attempts === rankedBest) {
    const finish = finalArtScenario === "giza-compare";
    const check = finish ? "styleMatch" : "severeSeam";
    const where = finish ? "The surrounding line weight and the intact child's shading differ."
      : "A local texture shift on the sand far from the intact painted person.";
    Object.assign(verdict, { verdict: "fail", [check]: "fail", reason: where,
      faults: [{ check, where, severity: "glaring", kind: finish ? "shading" : "micro-texture-or-registration" }] });
  } else if (sleeve && attempts < 3) {
    Object.assign(verdict, { faults: [{ check: "neighborsIntact", where: sleeveWhere, severity: "cosmetic", kind: "incidental-prop-detail" }] });
  } else if (fabricTest && attempts === 1) {
    Object.assign(verdict, { faults: [{ check: "pictureWhole", where: fabricWhere, severity: "cosmetic", kind: "incidental-prop-detail" }] });
  } else if (fabricTest || sleeve || ranked || refuseBody) {
    const where = limb ? limbWhere : cutWhere;
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", childComplete: "fail", reason: where,
      faults: ["pictureWhole", "childComplete"].map(check => ({ check, where, severity: "glaring", kind: "other" })) });
    if (attempts === 3) verdict.boundaryIntegrity.bottom = { status: "fail", observation: where };
  } else if (remaining > 0) {
    seams.set(hideId, remaining - 1);
    const ground = hideId === "sydney-detectives-hide-3" || severity && ["giza-detectives-hide-1", "paris-detectives-hide-1"].includes(hideId) && remaining === 1;
    const where = ground ? "Synthetic visitor's foot merges with the next visitor above the sand"
      : "Synthetic doubled contour cuts the adjacent visitor at the top return edge";
    const faults = ["pictureWhole","neighborsIntact",ground ? "groundContact" : "severeSeam"];
    Object.assign(verdict, { verdict:"fail", ...Object.fromEntries(faults.map(k => [k,"fail"])), reason:where,
      faults:faults.map(check => ({ check, where, ...(severity ? { severity: "glaring", kind: "other" } : {}) })) });
    if (!ground) verdict.boundaryIntegrity.top = { status:"fail", observation:where };
  } else if (finalArt && finalArtScenario && !footwearScenario && !finalArtScenario.startsWith("giza-") && !finalArtScenario.startsWith("owner-") && finalArtScenario !== "paris-ranked-spare" && hideId === "amazon-detectives-hide-3") {
    const measured = line(prompt, PLAYER_ART_SEAM_MEASUREMENT);
    const grade = gradePlayerArtSeam(measured ? JSON.parse(measured) : null);
    if (grade?.grade !== "glaring" || grade.borderMeanDiff <= 24) throw Error("Amazon review lacks its measured boundary");
    const where = "A visible texture change in the outer foliage that leaves the people and scene coherent.";
    Object.assign(verdict, { verdict: "fail", severeSeam: "fail", reason: where,
      faults: [{ check: "severeSeam", where, severity: "noticeable", kind: "micro-texture-or-registration" }] });
  } else if (playerArtV3 && finalArtScenario === "owner-choice" && hideId === "greatwall-v12-3") {
    const where = "A prominent illustration finish difference needs an operator to choose. The illustrated child and scene are intact.";
    Object.assign(verdict, { verdict: "fail", styleMatch: "fail", reason: where,
      faults: [{ check: "styleMatch", where, severity: "glaring", kind: "other" }] });
  } else if (playerArtV3 && finalArtScenario === "owner-open" && ownerHides.includes(hideId)) {
    // A visible straight edge, and a face the review cannot settle. Nothing says it is another child.
    const where = "A visible straight line beside the painted child. The child and scene are otherwise intact.";
    Object.assign(verdict, { verdict: "fail", severeSeam: "fail", faceLikeness: "unsure", reason: where,
      faults: [{ check: "severeSeam", where, severity: "glaring", kind: "other" }] });
  } else if (playerArtV3 && finalArtScenario === "finish-only" && hideId === "sweetworkshop-detectives-hide-1") {
    const where = "The shading technique differs from the surrounding art. The child and other figures remain intact.";
    Object.assign(verdict, { verdict: "fail", styleMatch: "fail", reason: where,
      faults: [{ check: "styleMatch", where, severity: "glaring", kind: "shading" }] });
  } else if (finalSweet && !identityRejected) {
    const where = "Visible colour change on the return edge of the floor, with people and objects intact.";
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", severeSeam: "fail", reason: where,
      faults: ["pictureWhole", "severeSeam"].map(check => ({ check, where, severity: "glaring", kind: "micro-texture-or-registration" })) });
    verdict.boundaryIntegrity.top = { status: "fail", observation: where };
  } else if (playerArtV3 && finalArt && hideId === "giantlibrary-v12-1") {
    // V3 asks about explicit finish grades instead of using the old game-view
    // marker. Give it two retained paints with comparable, named finish faults.
    const first = attempts === 1;
    const where = first ? "The shading difference is visible on the sleeve."
      : "The illustration palette stands out across the child and the desk.";
    Object.assign(verdict, { verdict: "fail", styleMatch: "fail", reason: where,
      faults: [{ check: "styleMatch", where, severity: first ? "noticeable" : "glaring",
        kind: first ? "shading" : "palette" }] });
  } else if (gameView && hideId === "giantlibrary-v12-1") {
    const where = attempts === 1 ? "Visible but playable variation on a secondary prop." : "Conspicuous break in the returned scene.";
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", reason: where,
      faults: [{ check: "pictureWhole", where, severity: attempts === 1 ? "noticeable" : "glaring",
        kind: attempts === 1 ? "incidental-prop-detail" : "other" }] });
  } else if (gameView && hideId === "sweetworkshop-detectives-hide-2") {
    const where = "The complete hand overlaps a tiny uneven icing detail at the edge of the tray.";
    Object.assign(verdict, { verdict: "fail", childComplete: "fail", pictureWhole: "fail", neighborsIntact: "fail", reason: where,
      faults: ["childComplete", "pictureWhole", "neighborsIntact"].map(check =>
        ({ check, where, severity: "cosmetic", kind: "incidental-prop-detail" })) });
   } else if (severity && !finalArtScenario?.startsWith("owner-") && hideId === "greatwall-v12-2") {
    const where = "Discernible texture on a secondary pot that remains intact and playable.";
    const faults = [{ check: "pictureWhole", where, severity: "noticeable", kind: "incidental-prop-detail" }];
    if (attempts === 2) faults.push({ check: "severeSeam", where: "Slightly shifted texture on a secondary stool leg.",
      severity: "noticeable", kind: "micro-texture-or-registration" });
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", ...(attempts === 2 ? { severeSeam: "fail" } : {}), reason: where, faults });
  } else if (severity && hideId === IDENTITY_SPARE_HIDE && !identitySpare) {
    const where = "A small but visible texture change in a secondary prop. The head and bodies remain intact.";
    Object.assign(verdict, { verdict: "fail", pictureWhole: "fail", reason: where,
      faults: [{ check: "pictureWhole", where, severity: "noticeable", kind: "micro-texture-or-registration" }] });
  } else if (severity && hideId === "greatwall-v12-3") {
    const where = "Tiny registration difference in an incidental brush in the lower foreground.";
    const faults = ["severeSeam", "pictureWhole", "neighborsIntact"];
    Object.assign(verdict, { verdict: "fail", reason: where, ...Object.fromEntries(faults.map(check => [check, "fail"])),
      faults: faults.map(check => ({ check, where, severity: "cosmetic", kind: "incidental-prop-detail" })) });
    verdict.boundaryIntegrity.bottom = { status: "fail", observation: where };
  }
  if (severity) for (const [edge, observation] of Object.entries(verdict.boundaryIntegrity)) {
    const cosmetic = hideId === "greatwall-v12-3" && edge === "bottom";
    Object.assign(observation, {
      severity: observation.status === "pass" ? "none" : cosmetic ? "cosmetic" : "glaring",
      kind: cosmetic ? "incidental-prop-detail" : finalSweet && !identityRejected && edge === "top" ? "micro-texture-or-registration" : "other",
    });
  }
  const anatomy = JSON.parse(longAnswer(hideId, 250, 250, 100));
  if (fabricTest && attempts > 1 || ranked && attempts !== rankedBest || sleeve && attempts === 3 || refuseBody) Object.assign(anatomy.cases[0], {
    state: "broken", faults: [{ kind: limb ? "disconnected-limb" : "hard-cut", where: limb ? limbWhere : cutWhere }],
  });
  if (shoeCut || tokyoSpareCut) Object.assign(anatomy.cases[0], { state: "broken", faults: [{ kind: "hard-cut", where: shoeWhere }] });
  const artDetails = sleeve && attempts < 3 ? [{ kind: "fabric-remnant", severity: "cosmetic", where: sleeveWhere,
    neighbor: { sourceId: "source-purple-hoop-child", afterRef: "fabric" } }] : fabricTest && attempts === 1 ? [{ kind: "fabric-remnant", severity: "cosmetic", where: fabricWhere,
    neighbor: { sourceId: "source-child", afterRef: "fabric" } }] : [];
  const answer = {
    version: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION, doubt: false, doubtReason: null,
    head: { version: head.version, rawHead: head.rawHead, shippingHead: head.shippingHead,
      rawCrown: "pass", shippingCrown: "pass", observation: "Synthetic returned area includes the complete marker head.",
      ...(registered ? { face: { newFace: inset(head.shippingHead), sourceFace: inset(JSON.parse(registered)),
        observation: "Controlled synthetic inner face measurements." } } : {}) },
    continuity: { ...anatomy, ...(playerArtV2 ? { artDetails } : {}) },
    assessment: { version: SUBJECT_QUALITY_BUNDLE_VERSION,
      quality: { hides: [{ hideId, evidenceIds: localPatchHideEvidenceIds(hideId), verdict }] },
      subject: { hideId, subjectPolicy: SUBJECT_POLICY_V2,
        checks: { photoLikeness: observed(identityFault?.check === "photoLikeness" ? "fail" : "pass"),
          canonicalAgreement: observed(identityFault?.check === "canonicalAgreement" ? "fail" : "pass"), faceVisible: observed(),
          perceivedAge: { ...observed(), estimatedMinYears: 7, estimatedMaxYears: 9 },
          requiredWardrobe: observed(plan.warmHat ? "pass" : "not-required") },
        appearance: { head: ["three-quarter", "profile", "down", "up", "away"][index % 5],
          expression: ["closed-smile", "focused", "surprised", "neutral"][index % 4],
          engagement: index % 2 ? "acting" : "watching", portraitCopy: false }, faults: identityFault ? [identityFault] : [] } },
  };
  const aids = line(prompt, "SOURCE LOCATION AIDS: ");
  const source = aids ?? line(prompt, "AUTHORITATIVE SOURCE NEIGHBORS: ");
  if ((sceneVersion === 13 || prompt.includes(SOURCE_NEIGHBOR_BUNDLE_VERSION)) && !source)
    throw Error("Missing registered neighbors");
  // Journey appends this binding to the preceding explanatory sentence.
  // Compact Kingdom starts a fresh line. Both include exactly one binding.
  const records = [...prompt.matchAll(/Wrapper binding metadata \(do not add policy\/reader fields to the answer\): (\{[^\n]+\})\./g)];
  const bound = records.length === 1 ? JSON.parse(records[0]![1]!) : null;
  const candidate = head.candidate ?? (typeof bound?.candidateSha256 === "string" ? bound.candidateSha256 : undefined);
  if (!candidate || source && candidate !== bound?.candidateSha256) throw Error("Neighbor and shipping candidates differ");
  const contract = source ? JSON.parse(source).contract as SourceNeighborContract : undefined;
  const neighbors = contract?.neighbors ?? [];
  const target: StructuredMediumTarget = { version: STRUCTURED_MEDIUM_REVIEW, hideId, headVersion: head.version,
    faceScale: !!scale, crowd: false, candidateSha256: candidate, ...(severity ? { severity: true } : {}),
    ...(playerArtV2 ? { playerArtV2: true } : {}),
    ...(playerArtV3 ? { playerArtV3: true } : {}),
    ...(source ? { neighbors: { ids: neighbors.map(n => n.sourceId),
      binding: { version: SOURCE_NEIGHBOR_BUNDLE_VERSION, contractSha256: bound.contractSha256, candidateSha256: candidate,
        ...(aids ? { policy: SOURCE_NEIGHBOR_GAMEPLAY_POLICY, reader: SOURCE_NEIGHBOR_GAMEPLAY_READER }
          : { policy: SOURCE_NEIGHBOR_POLICY, reader: SOURCE_NEIGHBOR_READER }) } } } : {}) };
  if (JSON.stringify(format) !== JSON.stringify(structuredMediumFormat(target)))
    throw Error("Unexpected synthetic review schema");
  const text = JSON.stringify(source ? { ...answer, assessment: { version: SOURCE_NEIGHBOR_BUNDLE_VERSION,
    assessment: answer.assessment, sourceNeighbors: { version: aids ? SOURCE_NEIGHBOR_GAMEPLAY_ANSWER : SOURCE_NEIGHBOR_ANSWER_VERSION,
      contractSha256: bound.contractSha256, candidateSha256: candidate, neighbors: neighbors.map((item, i) => {
        const replaces = head.crop && (item.sourceId === "source-child" || item.sourceId === "greatwall-source-dumpling-child");
        const rect = replaces ? shift(head.shippingHead, head.crop!.left, head.crop!.top) : item.head;
        if (sleeve && attempts < 3 && item.sourceId === "source-purple-hoop-child") {
          return { sourceId: item.sourceId, status: "fail", outcome: "fragmented", remnants: "present", occluder: null,
            after: [{ ref: "fabric", rect: { left: 2519, top: 987 + attempts, width: 7, height: 11 - attempts } }],
            observation: sleeveWhere };
        }
        if (fabricTest && attempts === 1 && item.sourceId === "source-child") {
          if (!head.crop) throw Error("Missing synthetic fabric crop in the placement evidence");
          const crop = head.crop;
          const box = shift(head.returned, crop.left, crop.top);
          const intersects = (a: Rect, b: Rect) => a.left < b.left + b.width && b.left < a.left + a.width &&
            a.top < b.top + b.height && b.top < a.top + a.height;
          const strip = [box.left, box.left + Math.floor((box.width - 73) / 2), box.left + box.width - 73]
            .flatMap(left => [box.top + box.height - 26, box.top + box.height - 55, box.top]
              .map(top => ({ left, top, width: 73, height: 55 })))
            .find(part => part.top + part.height <= crop.top + crop.height &&
              !intersects(part, rect) && neighbors.every(neighbor => !intersects(part, neighbor.head)));
          if (!strip) throw Error("Synthetic fabric strip overlaps protected heads");
          const figure = { left: Math.max(0, rect.left - 30), top: Math.max(0, rect.top - 8), width: 289, height: 354 };
          return { sourceId: item.sourceId, status: "fail", outcome: "fragmented",
            after: [{ ref: "synthetic-target", rect: figure }, { ref: "fabric", rect: strip }],
            remnants: "present", occluder: null, observation: fabricWhere };
        }
        return { sourceId: item.sourceId, status: "pass", outcome: replaces ? "replaced-whole" : "preserved",
          after: [{ ref: "synthetic-" + i, rect }], remnants: "none", occluder: null,
          observation: "One corresponding synthetic marker in the candidate." };
      }) } } } : answer);
  const fault = structuredMediumFault(text, target);
  if (fault) throw Error("Invalid synthetic answer: " + fault.code + " at " + fault.path);
  return { text, binding: { hideId, attempts, imageSha256: candidate } };
}

// This is an entirely local wire stub. It cannot contact a provider. Keep the
// product's real scheduling, authorizations, pricing, pixels, evidence and mail.
export function syntheticImage26Wire(version: 12 | 13 = 12, refused: readonly string[] = [], refusalRounds = 2, gameViewSeam = false,
  finalArt?: SyntheticFinalArt, savedPaintForCrop?: (crop: Rect) => Buffer | undefined,
  stress?: { imageLimit: 28 | 46 | 64; bodyRefusals: ReadonlyMap<string,number> }, /** Receipts already used by an earlier wire of the same world. */ earlier = 0,
  /** In "owner-open": the hides the review cannot settle. */
  ownerHides: readonly string[] = ["greatwall-v12-3"]) {
  const seams = new Map(refused.map(hideId => [hideId, refusalRounds]));
  const lossReadings = new Map<string, LossReading>();
  const figures = new Map<string, Figure>();
  const finalArtSeams = finalArt && !finalArt.startsWith("v3-") && finalArt !== "sweet-ranked-spare" && !finalArt.startsWith("owner-") && finalArt !== "paris-ranked-spare" && !finalArt.startsWith("giza-")
    ? new Map<string, number>() : undefined;
  let ownerSettled = false;
  let images = 0, portraits = 0, portraitChecks = 0;
  const errors: string[] = [];
  const responses = new Map<string, { model: string; tier: string; outputCap: number } & Awaited<ReturnType<typeof review>>>();
  const handle: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/v1/images/edits" && init?.method === "POST" && init.body instanceof FormData) {
      const form = init.body, portrait = form.get("quality") === "medium";
      if (form.get("model") !== IMAGE26 || (!portrait && form.get("quality") !== "high")) throw Error("Unpinned painter");
      if (portrait) portraits++;
      const [width, height] = String(form.get("size")).split("x").map(Number);
      const serial = ++images;
      if (serial > (stress?.imageLimit ?? (refused.length ? 34 : 33)) || !width || !height || width * height > 2_000_000) throw Error("Unexpected image dimensions or volume");
      const style = form.get("image[]");
      if (!(style instanceof Blob)) throw Error("Missing style reference");
      const color = { r: 40 + serial * 5, g: 92, b: 160 };
      const png = portrait
        ? await sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer()
        : await syntheticPatch(form, style, width, height, serial, figures, gameViewSeam, finalArtSeams,
          finalArt?.startsWith("giza-footwear") === true, finalArt === "giza-sleeve", savedPaintForCrop);
      return Response.json({ model: IMAGE26, status: "completed", quality: form.get("quality"), complexity: form.get("complexity"),
        data: [{ b64_json: png.toString("base64") }],
        usage: { input_tokens_details: { text_tokens: 10, image_tokens: 100 }, input_tokens: 110, output_tokens: 2000, total_tokens: 2110 } },
        { headers: { "x-request-id": "req_synthetic_image_" + (serial + earlier) } });
    }
    if (path === "/v1/chat/completions") {
      const body = JSON.parse(String(init?.body));
      if (++portraitChecks !== 1 || body.model !== "gpt-6.1-sol") throw Error("Unexpected portrait check");
      const verdict = body.response_format?.json_schema?.name?.startsWith("identity_sheet_") ? {
        ...(process.env.TIME_TRAVEL_RENDER?.startsWith("storybook") ? { faceRendering: "illustrated", styleDistance: 0, styleCorrection: "none" } : {}),
        sourcePhoto: { visibility: "clear", note: "Synthetic test image" },
        features: Object.fromEntries(IDENTITY_FEATURES.map(key => [key, { source: "synthetic", sheet: "synthetic", match: "same" }])),
        checks: Object.fromEntries(SHEET_CHECKS.map(key => [key, { severity: "none", note: "Synthetic test" }])),
        fixes: [], reason: "The synthetic fixture matches.",
      } : { checks: { identity: "pass", age: "pass", paintedStyle: "pass", sheetLayout: "pass", sourceFaceVisible: "pass",
        facialVolume: "pass", viewConsistency: "pass" }, reason: "Synthetic routing check" };
      return Response.json({ model: body.model, usage: { prompt_tokens: 2000, completion_tokens: 400 },
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(verdict) } }] },
        { headers: { "x-request-id": "req_synthetic_check" } });
    }
    if (path === "/v1/responses" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      if (body.model !== "gpt-6.1-sol" || body.text?.format?.type !== "json_schema" ||
          !body.text.format.strict || body.store !== false || body.background !== true || body.reasoning?.effort !== "medium" ||
          !["default", "flex"].includes(body.service_tier)) throw Error("Unexpected judge contract");
      const id = "resp_qa26_" + (responses.size + 1 + earlier);
      responses.set(id, { model: body.model, tier: body.service_tier, outputCap: body.max_output_tokens,
        ...await review(body.input[0].content, body.text.format, version, figures, seams, ownerSettled ? "owner-settled" : finalArt, stress?.bodyRefusals,
          lossReadings.size ? lossReadings.get(boundHide(body.input[0].content[0].text).hideId) : undefined, ownerHides) });
      return Response.json({ id, status: "queued" });
    }
    const id = path.split("/").at(-1)!;
    const saved = responses.get(id);
    if (init?.method === "GET" && saved && path === "/v1/responses/" + id) {
      return Response.json({ id, model: saved.model, service_tier: saved.tier, status: "completed",
        output: [{ role: "assistant", type: "message", status: "completed", content: [{ type: "output_text", text: saved.text }] }],
        usage: { input_tokens: 2000, output_tokens: 500 } });
    }
    throw Error("Unexpected provider call");
  };
  const send: typeof fetch = async (url, init) => {
    try { return await handle(url, init); } catch (error) {
      errors.push(error instanceof Error ? error.message.slice(0, 60) : "unknown");
      throw error;
    }
  };
  /** From now on the review has no doubt about the hide its owner was asked about. */
  const settleOwnerHide = () => { ownerSettled = true; };
  return { send, settleOwnerHide, stats: () => ({ images, portraits, portraitChecks, reviews: responses.size, errors }),
    lossReadings,
    outputCaps: (hideId: string) => [...responses.values()].filter(r => r.binding.hideId === hideId).map(r => r.outputCap),
    reviewed: (hideId: string) => [...responses.values()].map(answer => answer.binding).filter(binding => binding.hideId === hideId) };
}
