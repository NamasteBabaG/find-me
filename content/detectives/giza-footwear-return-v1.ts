import { sourcePlacementSha256 } from "../../src/domain/scene/source-placement-release";
import { JOURNEY_WINDOW_MANIFEST } from "./journey-window-release-v1";

const placement = JOURNEY_WINDOW_MANIFEST.entries[2];
export const GIZA_FOOTWEAR_AUTHORING = Object.freeze({
  hideId: placement.hideId,
  boardId: "giza",
  sceneVersion: 13,
  parentReturn: placement.returned,
  band: Object.freeze({ left: 176, top: 540, width: 161, height: 76 }),
  returned: Object.freeze({ ...placement.returned, height: 466 }),
  // These SOURCE pixels remain in front of the child's restored footwear.
  runner: Object.freeze({ left: 275, top: 570, width: 67, height: 63 }),
  ribbon: Object.freeze({ left: 0, top: 605, width: 185, height: 163 }),
  hoop: Object.freeze({ left: 0, top: 520, width: 176, height: 85 }),
  foreground: Object.freeze({ left: 90, top: 412, width: 50, height: 58 }),
});
export const GIZA_FOOTWEAR_AUTHORING_SHA256 = sourcePlacementSha256(GIZA_FOOTWEAR_AUTHORING);
