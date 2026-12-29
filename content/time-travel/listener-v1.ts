import type { LocalPatchFixedScenery, ForegroundPoint } from "../../src/domain/scene/local-patch-foreground";
import type { LocalPatchHide } from "../../src/domain/scene/local-patch-hides";
import type { SpareProfile } from "../../src/domain/scene/spare-placement";

export const LISTENER = "listener-v1" as const;
export const cave = "time-cave-paintings";
export const sandals = "time-flying-sandals";
export const listenerId = cave + "-detectives-hide-3";
export const runnerId = sandals + "-explorers-spare";
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });
const child = (sourceId: string, head: ReturnType<typeof rect>) => ({ sourceId, head });
export const listenerNeighbors = [
  child("original-child-3", rect(436, 1108, 104, 112)),
  child("bystander-1", rect(159, 1008, 138, 138)),
  child("bystander-2", rect(566, 918, 146, 146)),
];
export const listener = {
  id: listenerId,
  targetId: "hide-3",
  left: 244,
  top: 900,
  pose: "sitting-cross-legged",
  mask: rect(168, 200, 113, 304),
  returnRect: rect(100, 170, 335, 423),
  wardrobe: "dark red sleeveless vest over a sandy linen tunic, brown leather sandals",
  hint: { he: "מי יושב ומקשיב לחליל ליד המים?", en: "Who is sitting by the water, listening to the flute?" },
  placement: {
    depth: "middle",
    standingHeightPx: 472,
    support:
      "Sit on the stone ledge beside the stream, one knee up, hands together over it. Look up and left at the older flute player and listen.",
    lighting: "Warm reflected rock light, cool shadows near the water.",
    occlusion:
      "Replace only the listening boy in the red vest, including all hair, hands, clothes and both shoes. Preserve the flute and its player, his leg and cloak, the grandmother and basket, water, rock and flowers. Keep the new pose compact inside cyan.",
    comparators:
      "Use the young listener on the ledge at (488,1164) for depth. The taller musician to the left is older.",
  },
} satisfies LocalPatchHide;
export const listenerSize = [220, 90, "folded", undefined, 487] as const;

// Trace the two sides independently, entering from the crop edge. Preserve the musician's
// knee in front of the listener, and follow the fingers against the grandmother's skirt.
export const listenerScenery: LocalPatchFixedScenery = {
  hideId: listenerId,
  regions: [
    {
      role: "fixed",
      what: "the flautist, flute, cloak, knee, leg and shoe",
      polygons: [
        [
          [0, 0],
          [163, 0],
          [163, 275],
          [143, 306],
          [142, 345],
          [131, 370],
          [139, 383],
          [147, 392],
          [153, 410],
          [157, 435],
          [159, 467],
          [162, 490],
          [168, 512],
          [180, 536],
          [197, 565],
          [197, 768],
          [0, 768],
        ],
      ],
    },
    {
      role: "fixed",
      what: "the grandmother's cloak, skirt, shoe and reed basket",
      polygons: [
        [
          [512, 0],
          [284, 0],
          [284, 215],
          [287, 224],
          [296, 235],
          [302, 252],
          [304, 275],
          [300, 289],
          [283, 310],
          [300, 341],
          [315, 345],
          [326, 352],
          [330, 366],
          [326, 378],
          [341, 396],
          [354, 409],
          [352, 428],
          [372, 442],
          [379, 459],
          [381, 486],
          [406, 499],
          [414, 525],
          [512, 525],
        ],
      ],
    },
    {
      role: "fixed",
      what: "the ledge, stream and flowers below the sandals",
      polygons: [
        [
          [0, 520],
          [166, 520],
          [187, 505],
          [225, 505],
          [258, 514],
          [277, 534],
          [283, 550],
          [320, 553],
          [339, 538],
          [334, 522],
          [396, 518],
          [407, 507],
          [512, 510],
          [512, 768],
          [0, 768],
        ],
        [
          [0, 0],
          [512, 0],
          [512, 197],
          [0, 197],
        ],
      ],
    },
  ],
};

export const runnerNeighbors = [
  child("original-child-spare", rect(1270, 1382, 174, 150)),
  child("bystander-1", rect(1565, 1379, 161, 155)),
  child("bystander-2", rect(920, 1270, 224, 235)),
];
export const runner = {
  left: 1240,
  top: 1356,
  pose: "walking",
  // The protected contours reach x=97 and x=279. The guide's 11 px inset
  // leaves 12 clear columns on either side of the running pose.
  mask: rect(99, 30, 179, 688),
  returnRect: rect(5, 0, 507, 758),
  wardrobe: "short ivory chiton with a narrow brown woven belt and bare feet",
  hint: { he: "מי רץ ליד הכד המצויר?", en: "Who is running beside the painted vase?" },
  placement: {
    depth: "near",
    standingHeightPx: 696,
    support:
      "Run barefoot to the left across the mosaic beside the painted vase, elbows bent, front knee lifted and trailing heel raised.",
    lighting: "Warm side light on the ivory tunic and soft contact shadows on the mosaic.",
    occlusion:
      "Erase the little runner completely including curls, elbows, belt, tunic and both feet. Leave the painted vase, potter, wreath bearer, wreath and kneeling child intact. Run within cyan.",
    comparators:
      "Match the young runner's depth at (1357,1457), beside the boy with the wreath. Keep the mosaic's perspective.",
  },
} satisfies SpareProfile["replacement"];
export const runnerSize = [43, 126, "bent"] as const;

// Points traced in a 512x768 inspection at (1190,1358). The final crop includes
// the whole neighbouring head. Shift the traced edges into that crop.
const shift = (path: ForegroundPoint[]): ForegroundPoint[] => path.map(([x, y]) => [x - 50, y + 2]);
export const runnerScenery: LocalPatchFixedScenery = {
  hideId: runnerId,
  regions: [
    {
      role: "fixed",
      what: "the painted vase, its handles and the seated potter",
      polygons: [
        shift([
          [50, -2],
          [70, -2],
          [72, 100],
          [80, 129],
          [110, 144],
          [114, 164],
          [104, 208],
          [118, 230],
          [128, 253],
          [131, 281],
          [127, 325],
          [122, 346],
          [106, 382],
          [89, 420],
          [85, 453],
          [94, 477],
          [114, 494],
          [123, 523],
          [129, 559],
          [145, 578],
          [148, 594],
          [142, 611],
          [133, 650],
          [106, 682],
          [99, 724],
          [50, 766],
        ]),
      ],
    },
    {
      role: "fixed",
      what: "the boy with the wreath, the leaves and the kneeling child",
      polygons: [
        shift([
          [562, -2],
          [328, -2],
          [333, 101],
          [342, 162],
          [361, 184],
          [370, 207],
          [366, 239],
          [353, 263],
          [340, 286],
          [339, 355],
          [333, 369],
          [356, 416],
          [360, 457],
          [347, 483],
          [354, 493],
          [370, 507],
          [391, 553],
          [402, 580],
          [427, 607],
          [433, 631],
          [408, 674],
          [372, 693],
          [361, 766],
          [562, 766],
        ]),
      ],
    },
    {
      role: "fixed",
      what: "the mosaic below the feet and the upper foliage",
      polygons: [
        [
          [0, 726],
          [512, 726],
          [512, 768],
          [0, 768],
        ],
        [
          [0, 0],
          [512, 0],
          [512, 19],
          [0, 19],
        ],
      ],
    },
  ],
};

export function runnerProfile(p: SpareProfile): SpareProfile {
  return {
    ...p,
    placementId: "time-flying-sandals-v12-mosaic-" + p.targetId + "-v1",
    replacement: runner,
    standingHeight: 696 / 2160,
    visibleFraction: 1,
    supportPoint: { x: (runner.left + runner.mask.left + runner.mask.width / 2) / 3840, y: 2074 / 2160 },
    hintRadius: 0.049,
    neighbors: runnerNeighbors,
  };
}
