import type { LocalPatchFixedScenery } from "../../src/domain/scene/local-patch-foreground";
import type { LocalPatchHide } from "../../src/domain/scene/local-patch-hides";
import { runnerSize } from "./listener-v1";

export const turtle = "time-turtle-island";
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });
const boat = {
  id: turtle + "-explorers-hide-1",
  targetId: "hide-1",
  left: 3056,
  top: 1200,
  pose: "walking",
  mask: rect(102, 26, 372, 728),
  returnRect: rect(82, 0, 430, 768),
  wardrobe: "open moss green vest, short white cotton shirt, sand coloured shorts, bare feet",
  hint: { he: "מי צועד במים עם סירה מקליפת קוקוס?", en: "Who is wading with a coconut-shell boat?" },
  placement: {
    depth: "near",
    standingHeightPx: 716,
    support:
      "Walk to the right in the shallow surf, holding a small coconut-shell sailboat in both hands. Both bare feet touch the water.",
    lighting: "Warm sunlight from above, cool turquoise reflections below.",
    occlusion:
      "Replace the wading boy completely, including the straw hat, both feet, the whole coconut boat, mast and sail. Leave hair uncovered. Repaint the little boat whole. Preserve the purple starfish and seated boy to the left.",
    comparators: "Use the wading child in the green vest for scale, at the front of the beach.",
  },
} satisfies LocalPatchHide;
const crab = {
  id: turtle + "-explorers-hide-3",
  targetId: "hide-3",
  left: 1898,
  top: 800,
  pose: "crouching",
  mask: rect(282, 222, 200, 342),
  returnRect: rect(178, 187, 334, 425),
  wardrobe: "white short sleeved linen shirt, olive rolled trousers, bare feet",
  hint: { he: "מי מתכופף לראות מה מצא הסרטן?", en: "Who is crouching to see what the crab found?" },
  placement: {
    depth: "middle",
    standingHeightPx: 620,
    support:
      "Crouch low on the wet sand to the right of the crab, left hand reaching towards the gold coin, one knee up. Look down to the left.",
    lighting: "Warm sunlight with cool reflections from the shallow water.",
    occlusion:
      "Replace the curly haired crouching boy completely, including his curls, bent legs, fingers and bare feet. Replace the old coin and shadow completely. Paint exactly one gold coin with its shadow on wet sand just right of the crab, below the reaching fingertips. Keep the hand visible, never behind the coin. Preserve the crab, the girl on the left and her curls, the map and all hands above it.",
    comparators: "Use the crouching boy by the coin at the water's edge for depth. Keep the knees folded.",
  },
} satisfies LocalPatchHide;

// A spare inherits the mission ID. Never change its question or the old turtle question.
export function crabReviewDirection(id: string, support: string | undefined) {
  if (id !== crab.id || support !== crab.placement.support) return "";
  return "\nCRAB COIN: inspect the hand and coin together in SHIPPING. A second coin or a coin visibly covering the reaching hand is a noticeable incidental-prop-detail. Report pictureWhole fail with that located fault. A single moved coin, natural fingertip contact or tiny variations pass. Judge actual anatomy separately.";
}

const surf: LocalPatchFixedScenery = {
  hideId: boat.id,
  regions: [
    {
      role: "fixed",
      what: "the seated child and sleeve on the left",
      polygons: [
        [
          [0, 378],
          [37, 410],
          [50, 450],
          [41, 469],
          [72, 516],
          [67, 546],
          [79, 569],
          [69, 579],
          [81, 605],
          [78, 637],
          [47, 678],
          [0, 696],
        ],
      ],
    },
    {
      role: "fixed",
      what: "the tip of the purple starfish on the right",
      polygons: [
        [
          [512, 518],
          [494, 532],
          [493, 547],
          [503, 554],
          [512, 556],
        ],
      ],
    },
  ],
};
const shore: LocalPatchFixedScenery = {
  hideId: crab.id,
  regions: [
    {
      role: "fixed",
      what: "the girl on the left including loose curls",
      polygons: [
        [
          [0, 216],
          [90, 239],
          [142, 262],
          [173, 289],
          [177, 305],
          [184, 314],
          [185, 332],
          [180, 341],
          [187, 352],
          [186, 373],
          [164, 392],
          [119, 404],
          [90, 480],
          [62, 552],
          [0, 617],
        ],
      ],
    },
    {
      role: "fixed",
      what: "the red crab and the scarf at lower right",
      polygons: [
        [
          [0, 532],
          [91, 494],
          [163, 482],
          [204, 507],
          [218, 525],
          [224, 541],
          [231, 557],
          [233, 585],
          [219, 610],
          [0, 636],
        ],
        [
          [512, 548],
          [501, 562],
          [487, 585],
          [480, 607],
          [469, 626],
          [512, 635],
        ],
      ],
    },
    {
      role: "fixed",
      what: "hands holding the map above the curls",
      polygons: [
        [
          [0, 0],
          [512, 0],
          [512, 196],
          [452, 198],
          [421, 202],
          [394, 210],
          [349, 199],
          [316, 205],
          [278, 207],
          [246, 214],
          [215, 211],
          [185, 222],
          [161, 246],
          [0, 200],
        ],
      ],
    },
  ],
};
// Native anatomical measurements independent of the hat and curls.
const boatSize = [35, 130, "standing"] as const;
const crabSize = [244, 132, "folded"] as const;
export const explorerSizes = [runnerSize, boatSize, crabSize] as const;
const places = [
  {
    hide: boat,
    scenery: surf,
    size: boatSize,
    head: "turned to the right, slightly raised",
    gaze: "looking ahead over the sail",
    neighbors: [
      { sourceId: "original-child-1", head: rect(3156, 1213, 230, 165) },
      { sourceId: "bystander-1", head: rect(2874, 1418, 177, 142) },
    ],
  },
  {
    hide: crab,
    scenery: shore,
    size: crabSize,
    head: "tilted down to the left",
    gaze: "looking at the crab and the coin",
    neighbors: [
      { sourceId: "original-child-3", head: rect(2088, 1022, 145, 159) },
      { sourceId: "bystander-1", head: rect(1872, 1020, 204, 180) },
      { sourceId: "bystander-2", head: rect(2414, 1320, 143, 145) },
    ],
  },
];
export const turtlePrimary = (id: string) => places.find((p) => p.hide.id === id);
