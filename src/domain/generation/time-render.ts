/** Versioned art direction. Only an immutable Time Travel selection may opt in. */
export const TIME_RENDER = "time-travel/modelled-v1" as const;
export type TimeRender = typeof TIME_RENDER;

export const paintedVolume = "Model form with soft continuous tonal transitions and painterly volume. Match the local edge softness, woven fabric detail and fine painted hair at the same scale. Avoid a dark outline around the figure and stepped cel shadows. Keep the face readable and illustrated, never photographic or glossy 3D/CGI.";

export const timePaint = "TIME TRAVEL (modelled-v1). The original people in Image 1 are the sole rendering authority. " + paintedVolume;

export const timeStyleReview = "TIME TRAVEL (modelled-v1). Judge styleMatch at player size against original people at comparable depth and scale in BEFORE and the unchanged surroundings in AFTER. The portrait defines identity only. " +
  paintedVolume + " Fail a visibly flatter or more outlined child, stepped shadows, lost fabric or hair detail, or a smoother, airbrushed or more photographic finish than the neighbours. Name the compared people and the contour and shading difference. Grade surface-only faults on an illustrated child as line-weight, flat-colour or shading. Tiny differences visible only in a zoom pass. Painted volume is illustrated. A photographic or glossy CGI face is always a hard failure, never a finish difference.";

export const timeSheetReview = "TIME TRAVEL (modelled-v1). For paintedStyle compare to the atlas people, allowing for scale. " +
  paintedVolume + " A clearly flatter, outlined or photo-smooth rendering across the sheet is a style mismatch. Keep likeness separate from finish.";
