import { SOURCE_PLACEMENT_RELEASE_SHA256 } from "./source-placement-release";
import { sourcePlacementSha256 } from "../../src/domain/scene/source-placement-release";

/** Public Great Wall art, measured in native board pixels. Keep the child and
 * crop fixed. The first return crossed the lower calligrapher's head and the
 * edge of the dancer's head, making their paint part of the join. */
export const GREAT_WALL_PRIMARY_HEADS = {
  version: "greatwall-primary-heads/v1",
  parentSha256: SOURCE_PLACEMENT_RELEASE_SHA256,
  boardId: "greatwall",
  hideId: "greatwall-v12-3",
  returnRect: { left: 30, top: 151, width: 474, height: 445 },
  neighbors: [
    { sourceId: "source-child", head: { left: 2904, top: 590, width: 130, height: 146 } },
    { sourceId: "calligraphy-girl", head: { left: 3033, top: 533, width: 120, height: 151 } },
    { sourceId: "foreground-calligrapher", head: { left: 3113, top: 973, width: 133, height: 127 } },
    { sourceId: "lion-dancer", head: { left: 2595, top: 398, width: 105, height: 123 } },
    { sourceId: "green-jacket-dancer", head: { left: 2883, top: 229, width: 95, height: 137 } },
  ],
};
export const GREAT_WALL_PRIMARY_HEADS_SHA256 = sourcePlacementSha256(GREAT_WALL_PRIMARY_HEADS);
