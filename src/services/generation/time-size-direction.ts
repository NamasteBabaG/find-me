import { LOCAL_PATCH_RETURN_FEATHER } from "../../domain/scene/local-patch-return-region";
import { timelineLayoutFor } from "./time-travel-runtime";
import { turtlePrimary } from "../../../content/time-travel/turtle-listener-v1";
import { listenerSize, runnerSize } from "../../../content/time-travel/listener-v1";
import { timeEntry } from "../../../content/time-travel/registry";
import { guidedFrameGeometry } from "../../domain/generation/guided-frame-recovery";
import { SIZE_EXPLORERS, isSizedStorybook, type TimeRender } from "../../domain/generation/time-render";
import { sizeDirection, timeMeasurements, timeSize } from "../../domain/generation/time-size";
import type { LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { maskForHide } from "../../domain/scene/local-patch-hides";

export const sizedProps =
  "HELD THINGS: repaint an old prop whole in the child's hands or remove it whole. Never leave it floating. Keep the feet, knees or seat on the authored support, never on foreground objects.";

// The spare retains the primary mission ID. Resolve against the sealed layout,
// not a retry counter (which also covers repairs at the original position).

export function timelineSize(
  render: TimeRender | undefined,
  id: string | undefined,
  placement: LocalPatchHide["placement"],
  age: number,
) {
  if (!isSizedStorybook(render)) return undefined;
  const version = render === SIZE_EXPLORERS ? 12 : 13;
  const revision = id && timelineLayoutFor(id, placement);
  const family = timeEntry(version, undefined, revision || undefined)?.family;
  const layout = id && family?.sizeLayoutFor(id, placement);
  if (!layout || !family) throw Error("TIMELINE: missing measured placement");
  const { hide, boardId, index } = layout;
  const level = version === 12 ? "explorers" : "detectives";
  const board = boardId.slice("time-".length);
  const measurement = revision ? (version === 13 ? listenerSize : turtlePrimary(id!)?.size ?? runnerSize) : timeMeasurements[level][board]?.[index];
  if (!measurement || !hide.returnRect) throw Error("TIMELINE: unknown size ruler");
  const frame = guidedFrameGeometry(maskForHide(hide), hide.returnRect).target;
  return timeSize(measurement, frame, age, hide.returnRect.top + LOCAL_PATCH_RETURN_FEATHER);
}

export function timelineSizeDirection(
  render: TimeRender | undefined,
  id: string | undefined,
  placement: LocalPatchHide["placement"],
  age: number,
  offsetY?: number,
) {
  const size = timelineSize(render, id, placement, age);
  return size && sizeDirection(size, age, offsetY);
}
