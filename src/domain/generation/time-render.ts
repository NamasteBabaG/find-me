/** Versioned art direction. Only an immutable Time Travel selection may opt in. */
export const TIME_RENDER = "time-travel/modelled-v1" as const;
export const TIME_RENDER_STORYBOOK_V2 = "time-travel/storybook-v2" as const;
// Keep the original Detectives discriminator stable in receipts and request fingerprints.
export const TIME_RENDER_EXPLORERS_V2 = "time-travel/storybook-explorers-v2" as const;
export const SIZE_DETECTIVES = "time-travel/storybook-v3" as const;
export const SIZE_EXPLORERS = "time-travel/storybook-explorers-v3" as const;
export const sizedStorybookFor = (version?: number) =>
  version === 12 ? SIZE_EXPLORERS : version === 13 ? SIZE_DETECTIVES : undefined;
export const isSizedStorybook = (render: unknown): render is typeof SIZE_DETECTIVES | typeof SIZE_EXPLORERS =>
  render === SIZE_DETECTIVES || render === SIZE_EXPLORERS;
export type StorybookRender = typeof SIZE_DETECTIVES | typeof SIZE_EXPLORERS | typeof TIME_RENDER_STORYBOOK_V2 | typeof TIME_RENDER_EXPLORERS_V2;
export type TimeRender = typeof TIME_RENDER | StorybookRender;
export const EXPLORERS_PLATE_SHA256 = "7368b318ee4c40e6f31bc7c8511660c82b86abaa0eb471907d5d7d749c5f2d5e";
export const isStorybookRender = (value: unknown): value is StorybookRender =>
  isSizedStorybook(value) || value === TIME_RENDER_STORYBOOK_V2 || value === TIME_RENDER_EXPLORERS_V2;
export function storybookFor(version?: number) {
  return version === 12 ? TIME_RENDER_EXPLORERS_V2 : version === 13 ? TIME_RENDER_STORYBOOK_V2 : undefined;
}
export const matchesStorybookLevel = (render: unknown, version?: number) =>
  isStorybookRender(render) && (render === storybookFor(version) || render === sizedStorybookFor(version));
export const plateHashFor = (render: StorybookRender) =>
  render === SIZE_EXPLORERS || render === TIME_RENDER_EXPLORERS_V2 ? EXPLORERS_PLATE_SHA256 : STORYBOOK_PLATE_SHA256;
export const STORYBOOK_PLATE_SHA256 = "e0ad817a6f4a44d9cdbb4e1f0c5c25acae2053fa413382d79101a91d436271ca";

export const paintedVolume = "Model form with soft continuous tonal transitions and painterly volume. Match the local edge softness, woven fabric detail and fine painted hair at the same scale. Avoid a dark outline around the figure and stepped cel shadows. Keep the face readable and illustrated, never photographic or glossy 3D/CGI.";

export const timePaint = "TIME TRAVEL (modelled-v1). The original people in Image 1 are the sole rendering authority. " + paintedVolume;

export const timeStyleReview = "TIME TRAVEL (modelled-v1). Judge styleMatch at player size against original people at comparable depth and scale in BEFORE and the unchanged surroundings in AFTER. The portrait defines identity only. " +
  paintedVolume + " Fail a visibly flatter or more outlined child, stepped shadows, lost fabric or hair detail, or a smoother, airbrushed or more photographic finish than the neighbours. Name the compared people and the contour and shading difference. Grade surface-only faults on an illustrated child as line-weight, flat-colour or shading. Tiny differences visible only in a zoom pass. Painted volume is illustrated. A photographic or glossy CGI face is always a hard failure, never a finish difference.";

export const timeSheetReview = "TIME TRAVEL (modelled-v1). For paintedStyle compare to the atlas people, allowing for scale. " +
  paintedVolume + " A clearly flatter, outlined or photo-smooth rendering across the sheet is a style mismatch. Keep likeness separate from finish.";

const worldFinish = "Warm, sculpted storybook painting. The face is built from a few smooth, rounded, clearly readable warm planes: a rounded forehead, full cheek and small rounded nose, with an apricot or tan midtone, a warm terracotta shadow and a soft coral patch on the cheek. A thin, crisp warm-brown contour defines the jaw, ear, eyelids, nose and lips. Eyes are simple dark almond shapes with one small light. The nose is a small rounded form, and the mouth is one simple shape: an open smile shows a single pale band, never separate teeth. Hair is chunky, rounded locks or curls, each with a dark base, a mid tone and one or two pale highlight strokes. Clothes have rounded folds with a clear light side and shadow side. The result is a little rounder, simpler and more sculpted than a real child.";
const keepLikeness = "Simplify the surface, not the child. Keep this child's own face outline, eye spacing and shape, brows, nose-to-mouth distance, smile, skin tone, hair colour, hairline, part, length and hair pattern. Straight hair stays straight. Never take a face, hairstyle, skin tone or age from a person in the ";
const avoidPortrait = "Avoid a realistic portrait: no pores, freckle-like speckling, fine skin texture, subtle photographic skin gradients, individual hairs, flyaway strands, wet or glassy eyes, detailed irises, separate teeth or studio light. Also avoid the opposite: no flat colour, black outline, stepped cel shading, giant eyes, doll face or glossy 3D.";
const explorersFinish = "Warm, sculpted storybook painting. The face is built from smooth, rounded, clearly readable warm forms: a rounded forehead, full cheek and small rounded nose, with an apricot or tan midtone, a warm terracotta shadow and a soft coral patch on the cheek. Light turns into shadow gently, in a few broad steps. A thin, soft warm-brown contour defines the jaw, ear, eyelids, nose and lips. Eyes are simple dark almond shapes with one small light. The nose is a small rounded form, and the mouth is one simple shape: an open smile shows a single pale band, never separate teeth. Hair is grouped in rounded locks or curls, each with a dark base, a mid tone and a few pale painted highlight strokes. Clothes have rounded folds with a clear light side and shadow side. The result is a little rounder and simpler than a real child.";
const direction = (source: "scene" | "style plate", finish = worldFinish) => [keepLikeness + source + ".", finish, avoidPortrait].join(" ");
export const storybookDirection = direction("style plate");
export const sheetDirectionFor = (render: StorybookRender) =>
  render === SIZE_EXPLORERS || render === TIME_RENDER_EXPLORERS_V2 ? direction("style plate", explorersFinish) : storybookDirection;
const paintDirection = (finish: string) => "TIME TRAVEL (storybook-v2). Paint the child as if the artist of the original scene had painted them with everyone else. The people beside the child in Image 1 come first for light, edge sharpness and amount of detail; the original photo and the identity sheet never set the amount of detail. If the identity sheet is more detailed or realistic than those people, simplify it to their level. " +
  direction("scene", finish) + " Use the original photo as a likeness check only. Never use it as a source of finish or detail.";
export const storybookStyle = "TIME TRAVEL (storybook-v2). styleMatch asks one question: at normal play size, would a player notice that the child was painted differently from the original people nearby? Compare with people at a similar depth in BEFORE. Look for both directions: too realistic (portrait skin, fine separate hairs, detailed eyes or teeth) and too flat (heavy outline, flat colour, stepped shadow). If the difference shows only when enlarged, or needs careful comparison, styleMatch passes and you describe it in integrationEvidence.style. When in doubt between a pass and a fail, pass and describe it. Fail only a difference that is obvious at play size, and name the compared person and the visible cue. A face that looks like a photograph or glossy 3D always fails. Likeness is judged separately and never from finish." +
  " For illustrated finish differences use the matching flat-colour, shading, palette or line-weight kind. Locate it. Only a mismatch immediately obvious at play size is glaring. Preserve faceRendering independently.";
export const storybookSheetStyle = "TIME TRAVEL (storybook-v2). For paintedStyle compare the portrait with the style plate in Image3, in both directions: more realistic than the plate, or flatter than the plate. none: the same kind of painting. minor: somewhat more detailed or flatter, still clearly a storybook drawing. major: reads as a realistic portrait, a photograph, glossy 3D or a flat cartoon beside the plate. For minor or major, put one concrete simplification or volume instruction in fixes. Keep likeness separate from finish." +
  " Report faceRendering separately as illustrated, photographic, glossy-3d or unsure. Never label a photograph or 3D face illustrated. For an illustrated style gap give styleDistance from 0 (matches) to 4 (most different).";
export const storybookPaint = paintDirection(worldFinish);
export const explorersPaint = paintDirection(explorersFinish);
export const timeStyleReviewFor = (render?: TimeRender) => isStorybookRender(render) ? storybookStyle : timeStyleReview;
const sizedFinish = (finish: string) => paintDirection(finish).replace("(storybook-v2)", "(storybook-v3)") +
  " Keep hair close to the head and down the back in its own length, colour and pattern. Leave the cheeks clear without adding width around the face. Even for a large face near the viewer, use the same few planes, simple eyes and grouped locks as a neighbour at that face size. Never add detail because the face is larger.";
export const timePaintFor = (render?: TimeRender) =>
  isSizedStorybook(render) ? sizedFinish(render === SIZE_EXPLORERS ? explorersFinish : worldFinish)
  : render === TIME_RENDER_EXPLORERS_V2 ? explorersPaint : render === TIME_RENDER_STORYBOOK_V2 ? storybookPaint : timePaint;
