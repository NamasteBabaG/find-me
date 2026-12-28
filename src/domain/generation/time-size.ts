import type { GuideRect } from "./guided-frame-recovery";

// Native 512x768 crop coordinates read from the original artwork. A fourth
// physical place may stand in for ANY of the three missions on that board.
// These are skull landmarks, independent of hat, hair and locator rectangles.
type Pose = "standing" | "bent" | "folded" | "partial" | "folded-hidden";
type Measurement = readonly [crownY: number, height: number, pose: Pose, neighbourHeight?: number, seat?: number, poseCrown?: number];
type Row = readonly [Measurement, Measurement, Measurement, Measurement];
export const timeMeasurements: Record<"explorers" | "detectives", Record<string, Row>> = {
  detectives: {
    dinovalley: [
      [188, 73, "standing"],
      [238, 164, "folded-hidden", 148],
      [138, 96, "standing"],
      [177, 83, "standing"],
    ],
    mammoth: [
      [207, 80, "standing"],
      [177, 116, "bent"],
      [161, 99, "folded", undefined, undefined, 207],
      [359, 106, "folded"],
    ],
    "cave-paintings": [
      [49, 104, "standing"],
      [202, 85, "standing"],
      [152, 100, "folded", undefined, 505],
      [253, 113, "folded"],
    ],
    "flying-sandals": [
      [119, 85, "standing"],
      [307, 165, "folded", undefined, 695],
      [119, 93, "standing"],
      [96, 92, "standing"],
    ],
    "snail-knights": [
      [135, 93, "standing"],
      [201, 68, "partial"],
      [258, 87, "folded"],
      [248, 84, "standing"],
    ],
    "wing-workshop": [
      [170, 164, "folded"],
      [184, 83, "folded"],
      [259, 65, "folded", undefined, 448],
      [311, 79, "standing"],
    ],
    "turtle-island": [
      [130, 101, "folded", undefined, 496],
      [155, 78, "standing"],
      [161, 105, "folded"],
      [329, 106, "folded"],
    ],
    "steam-sheep": [
      [201, 62, "standing"],
      [237, 92, "folded", undefined, 508],
      [209, 148, "folded"],
      [209, 118, "folded"],
    ],
    "moon-orchard": [
      [218, 106, "partial"],
      [181, 118, "folded"],
      [187, 76, "standing"],
      [117, 86, "partial"],
    ],
  },
  explorers: {
    dinovalley: [
      [213, 101, "folded"],
      [48, 107, "partial"],
      [84, 200, "folded"],
      [93, 94, "standing"],
    ],
    mammoth: [
      [157, 80, "partial"],
      [158, 119, "folded"],
      [92, 145, "standing"],
      [199, 142, "folded"],
    ],
    "cave-paintings": [
      [103, 130, "folded", undefined, 622],
      [138, 87, "standing"],
      [95, 165, "folded"],
      [158, 109, "partial"],
    ],
    "flying-sandals": [
      [115, 107, "standing"],
      [250, 155, "folded"],
      [154, 89, "standing"],
      [56, 120, "standing"],
    ],
    "snail-knights": [
      [52, 132, "standing"],
      [232, 86, "folded", undefined, 466],
      [207, 78, "standing"],
      [126, 118, "partial"],
    ],
    "wing-workshop": [
      [133, 98, "standing"],
      [188, 105, "folded"],
      [134, 96, "folded"],
      [215, 93, "folded", undefined, 455],
    ],
    "turtle-island": [
      [102, 82, "standing"],
      [173, 63, "standing"],
      [267, 141, "folded", undefined, 687],
      [175, 158, "folded-hidden"],
    ],
    "steam-sheep": [
      [93, 111, "standing"],
      [197, 67, "partial"],
      [170, 97, "partial"],
      [185, 70, "partial"],
    ],
    "moon-orchard": [
      [119, 102, "partial"],
      [250, 106, "partial"],
      [59, 124, "partial"],
      [78, 123, "partial"],
    ],
  },
};

// Scale the measured visible pose, never a generic standing silhouette.
// A seat is the fixed contact for the upper body. Feet can hang below it.
// Mammoth 3 changes a long lunge to the authored kneel on the same snow.
export function timeSize(measurement: Measurement, frame: GuideRect, age: number, editableTop: number) {
  const [originalCrown, originalHeight, pose, neighbour, seat, poseCrown] = measurement;
  const height = neighbour ?? originalHeight;
  const support = frame.top + frame.height - 4;
  const pivot = seat ?? support;
  const ageFactor = age <= 3 ? 0.8 : age <= 5 ? 0.8 + (age - 3) * 0.05 : age <= 8 ? 0.9 + (age - 5) / 30 : 1 + (age - 8) * 0.025;
  const scaled = Math.round(pivot - (pivot - (poseCrown ?? originalCrown)) * height / originalHeight * ageFactor);
  // For the youngest ages retain room for the visible body below the fixed-size head.
  const minVisible = { standing: 3.35, bent: 2.9, folded: 2, "folded-hidden": 1.55, partial: 1.5 }[pose];
  const desiredCrown = Math.min(scaled, support - Math.ceil(height * minVisible));
  const margin = Math.max(8, Math.round(height * 0.1));
  const top = Math.max(editableTop, Math.min(frame.top, desiredCrown - margin));
  const crown = Math.max(top + margin, desiredCrown);
  return {
    originalCrown,
    originalHeight,
    pose,
    height,
    min: Math.ceil(0.9 * height),
    max: Math.floor(1.05 * height),
    crown,
    support,
    seat,
    desiredCrown,
    top,
  };
}

export function sizeDirection(size: ReturnType<typeof timeSize>, age: number, offsetY?: number) {
  const { height, min, max, crown, support, pose } = size;
  const hidden = pose === "partial" || pose === "folded-hidden";
  return [
    `DEPTH RULER (storybook-v3): age ${age}. In the native 512x768 crop, target crown-to-chin ${height} px (acceptable ${min}–${max} px), excluding hair volume and hats. Crown line y=${crown}, ${size.seat !== undefined ? "lower visible limit" : hidden ? "visible support limit" : "support line"} y=${support}.`,
    ...(offsetY === undefined
      ? []
      : [
          `In the larger output these same lines are y=${crown + offsetY} and y=${support + offsetY}. Pixel size is unchanged.`,
        ]),
    "The head fixes depth. Its height barely changes from ages 4 to 12. Show age through torso and limb length and proportions, never a larger head or a closer figure. Keep this child's identity.",
    "Keep the stated contact and perspective. A seated, kneeling or crouching child must be clearly shorter than the same child standing here. Bend naturally rather than stretching to fill cyan.",
    ...(size.seat !== undefined ? [
      `Stay seated on the original surface at y=${size.seat} in the crop${offsetY === undefined ? "" : " (output y=" + (size.seat + offsetY) + ")"}. Keep the seat contact fixed. The lower limit is for the legs, never the seat.`,
    ] : []),
    ...(pose === "bent" ? ["Take the step with knees bent and the upper body leaning forward as in the original."] : []),
    ...(hidden
      ? [
          "Keep the natural occlusion. The support limit is the last visible line behind the foreground, not a floor for invented feet.",
        ]
      : []),
    "Only these dimensions set size. Source head rectangles locate people only.",
  ].join(" ");
}
