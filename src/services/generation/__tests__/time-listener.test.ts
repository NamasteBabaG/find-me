import { beforeAll, expect, it, vi } from "vitest";
import sharp from "sharp";
import { guidedFrameGeometry } from "@/domain/generation/guided-frame-recovery";
import { localPatchForegroundPixelsIn } from "@/domain/scene/local-patch-foreground";
import { timeEntry } from "../../../../content/time-travel/registry";
import { crabReviewDirection, turtle } from "../../../../content/time-travel/turtle-listener-v1";
import { listenerPlan } from "../subject-enrollment";
import { cave, sandals, LISTENER } from "../../../../content/time-travel/listener-v1";
import { sourcePlacementCanonical } from "@/domain/scene/source-placement-release";
import { sizedStorybookFor, storybookFor } from "@/domain/generation/time-render";
import { sceneBySlug } from "../../scene-catalog.service";
import { installReleasedTimeTravel } from "../time-travel-bootstrap";
import { timelinePinOf, timelineReceipt, timeAction } from "../time-travel-runtime";
import { timelineSize } from "../time-size-direction";
import { occludeLocalPatch } from "../local-patch-foreground";
import { composeBoundedLocalPatch } from "../local-patch-seam";

beforeAll(() => {
  installReleasedTimeTravel();
});

const cases = [
  {
    v: 13,
    slug: cave,
    digest: "cd5664211d194bed5ace9a0661ea407bc4799b0ce261200f55a8231e579092a2",
    erase: [
      [245, 235],
      [204, 197],
      [251, 337],
      [310, 366],
      [301, 540],
      [375, 505],
    ],
    keep: [
      [125, 237],
      [116, 466],
      [127, 567],
      [332, 297],
      [453, 363],
      [400, 370],
      [430, 485],
      [281, 599],
      [378, 546],
    ],
  },
  {
    v: 12,
    slug: sandals,
    digest: "ccda52d0427ac0779e13e3f66287e23213f4c2fcb81c8f9396d018f82127306e",
    erase: [
      [100, 64],
      [298, 212],
      [120, 703],
      [329, 669],
      [270, 738],
      [143, 15],
    ],
    keep: [
      [67, 263],
      [390, 96],
      [433, 628],
      [44, 537],
      [425, 738],
    ],
  },
] as const;

function read(pin: ReturnType<typeof timelineReceipt>) {
  return timelinePinOf(
    {
      actorId: null,
      actorType: "SYSTEM",
      entityType: "Game",
      entityId: "synthetic",
      metaJson: sourcePlacementCanonical(pin),
      action: timeAction,
    },
    "synthetic",
  );
}

it.each(cases)("reopens both layouts independently of the current rollout for $slug", ({ v, slug, digest }) => {
  const render = sizedStorybookFor(v);
  const old = timelineReceipt("synthetic", v, render);
  const next = timelineReceipt("synthetic", v, render, LISTENER);
  expect(next.manifestSha256).toBe(digest);
  expect(next.plateSha256).toBe(old.plateSha256);
  expect(() => read({ ...old, layout: LISTENER })).toThrow();
  expect(() => read({ ...next, sparesSha256: old.sparesSha256 })).toThrow();
  expect(() => timelineReceipt("synthetic", v, storybookFor(v), LISTENER)).toThrow();
  try {
    vi.stubEnv("TIME_TRAVEL_PLACEMENT", LISTENER);
    const legacy = timeEntry(v, slug, read(old).layout)!;
    vi.stubEnv("TIME_TRAVEL_PLACEMENT", undefined);
    const current = timeEntry(v, slug, read(next).layout)!;
    expect(legacy.family.layoutDigest).toBe(old.sha256);
    expect(current.family.layoutDigest).toBe(digest);
    const changed = current.base.rows.filter((r, i) => r.placementSha256 !== legacy.base.rows[i]!.placementSha256);
    expect(changed.map((r) => r.hide.id)).toEqual(
      v === 13
        ? ["time-cave-paintings-detectives-hide-3"]
        : [turtle + "-explorers-hide-1", turtle + "-explorers-hide-3"],
    );
    if (v === 13) {
      const original = sceneBySlug(slug, v, old.layout).targets.find((t) => t.id === "hide-3")!.slots[0]!;
      const revised = sceneBySlug(slug, v, next.layout).targets.find((t) => t.id === "hide-3")!.slots[0]!;
      expect(original.hintText?.en).toContain("flute music");
      expect(revised.hintText?.en).toContain("listening to the flute");
      expect(revised.hintText?.he).toContain("מקשיב לחליל");
      expect(revised.x).toBeCloseTo(468.5 / 3840);
      expect(revised.hintZone?.x).toBe(revised.x);
      expect(original.x).not.toBe(revised.x);
      expect(legacy.base.rows.find((r) => r.hide.id === changed[0]!.hide.id)!.hide.left).toBe(60);
      expect(changed[0]!.hide.left).toBe(244);
    }
    for (const [i, s] of current.family.spares.entries()) {
      const prev = legacy.family.spares[i]!;
      const { hideId, boardId, targetId } = s.profile;
      if (
        !(boardId === turtle && v === 12 && targetId !== "hide-2") &&
        (boardId !== slug || (v === 13 && targetId !== "hide-3"))
      )
        expect(s.sha256).toBe(prev.sha256);
      else {
        expect(() => current.family.project([{ hideId, sha256: prev.sha256 }])).toThrow(/wrong spare/);
        expect(() => legacy.family.project([{ hideId, sha256: s.sha256 }])).toThrow(/wrong spare/);
      }
      if (boardId !== slug) continue;
      const pick = (sha256: string) => [{ hideId, sha256 }];
      const a = legacy.family.project(pick(prev.sha256)).rows.find((r) => r.isSpare)!;
      const b = current.family.project(pick(s.sha256)).rows.find((r) => r.isSpare)!;
      expect(b.hide.targetId).toBe(targetId);
      expect(b.hide.left).toBe(v === 12 ? 1240 : a.hide.left);
      if (v === 12) {
        expect(b.hide.left).not.toBe(a.hide.left);
        const { crop, child, returnRect } = b.contract.effective;
        expect(child).toEqual({ left: 99, top: 30, width: 179, height: 688 });
        expect(s.profile.supportPoint.x * 3840).toBeCloseTo(crop.left + child.left + child.width / 2);
        const size = timelineSize(sizedStorybookFor(v), hideId, b.hide.placement, 8)!;
        const { target } = guidedFrameGeometry(child, returnRect, size.top);
        expect(target).toEqual({ left: 110, top: 30, width: 157, height: 688 });
        // Check both sides for the entire stride, including the potter near the feet.
        const corridor = { ...target, left: target.left - 12, width: target.width + 24 };
        expect(localPatchForegroundPixelsIn(b.foreground()!.alpha, corridor)).toBe(0);
      } else expect(b.hide).toEqual(a.hide);
      expect(b.foreground()).toBeTruthy();
      const changedRow = v === 13 ? changed[0]! : b;
      const p = changedRow.contract.effective.crop;
      for (const other of [
        ...current.base.rows.filter((r) => r.boardId === slug && r !== changedRow),
        ...(v === 13 ? [b] : []),
      ]) {
        const q = other.contract.effective.crop;
        expect(Math.max(Math.abs(p.left - q.left) - 512, Math.abs(p.top - q.top) - 768)).toBeGreaterThanOrEqual(0);
      }
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("keeps the hand, one movable coin and its shadow together only at the revised crab primary", () => {
  const { family, base } = timeEntry(12, turtle, LISTENER)!;
  const id = turtle + "-explorers-hide-3";
  const row = base.rows.find(r => r.hide.id === id)!;
  const fg = row.foreground()!;
  const { returnRect } = row.contract.effective;
  expect(row.hide.placement!.occlusion).toContain("exactly one gold coin");
  expect(fg.regions!.every(r => !r.what.includes("coin"))).toBe(true);
  // The old coin, fingers, moved coin and shadow must be fully painted, above the feather.
  for (const rect of [
    { left: 228, top: 516, width: 53, height: 31 },
    { left: 234, top: 547, width: 47, height: 45 },
  ]) {
    expect(localPatchForegroundPixelsIn(fg.alpha, rect)).toBe(0);
    expect(rect.top + rect.height).toBeLessThanOrEqual(returnRect.top + returnRect.height - 12);
  }
  const prompt = crabReviewDirection(id, row.hide.placement!.support);
  expect(prompt).toContain("noticeable incidental-prop-detail");
  expect(prompt).toContain("pictureWhole fail");
  const s = family.spares.find(s => s.profile.hideId === id)!;
  const spare = family.project([{ hideId: id, sha256: s.sha256 }]).rows.find(r => r.isSpare)!;
  for (const other of [spare, ...timeEntry(12, turtle)!.base.rows, ...base.rows.filter(r => r !== row)])
    expect(crabReviewDirection(other.hide.id, other.hide.placement?.support)).toBe("");
});

const turtleCases = [
  {
    v: 12,
    slug: turtle,
    target: "hide-1",
    erase: [
      [104, 143],
      [269, 16],
      [206, 118],
      [152, 289],
      [334, 326],
      [382, 133],
      [497, 258],
      [137, 685],
      [360, 746],
    ],
    keep: [
      [48, 521],
      [63, 607],
      [505, 540],
    ],
  },
  {
    v: 12,
    slug: turtle,
    target: "hide-3",
    erase: [
      [196, 299],
      [252, 232],
      [279, 330],
      [221, 410],
      [314, 505],
      [468, 379],
      [461, 552],
      [245, 536],
      [257, 571],
      [254, 590],
    ],
    keep: [
      [154, 314],
      [181, 325],
      [161, 522],
      [210, 537],
      [227, 573],
      [402, 172],
      [492, 600],
      [502, 573],
    ],
  },
] as const;
it("keeps the two new missions distinct from the barrel, the discoveries and the shared spare", () => {
  const entry = timeEntry(12, turtle, LISTENER)!;
  const old = timeEntry(12, turtle)!;
  const scene = sceneBySlug(turtle, 12, LISTENER);
  for (const [id, en, he, action] of [
    ["hide-1", "coconut-shell", "קוקוס", "Walk"],
    ["hide-3", "crab", "הסרטן", "Crouch"],
  ] as const) {
    const row = entry.base.rows.find((r) => r.boardId === turtle && r.hide.targetId === id)!;
    const slot = scene.targets.find((t) => t.id === id)!.slots[0]!;
    expect(slot.hintText?.en).toContain(en);
    expect(slot.hintText?.he).toContain(he);
    const { crop, child } = row.contract.effective;
    expect(slot.x).toBeCloseTo((crop.left + child.left + child.width / 2) / 3840);
    expect(slot.y).toBeCloseTo((crop.top + child.top + child.height / 2) / 2160);
    expect(slot.hintZone).toMatchObject({ x: slot.x, y: slot.y });
    expect(listenerPlan(row.hide.id).action).toContain(action);
    expect(old.base.rows.find((r) => r.hide.id === row.hide.id)!.contract.effective.crop).not.toEqual(crop);
  }
  const oldPlan = old.base.adventure.boards.find((b) => b.boardSlug === turtle)!;
  if (oldPlan.status !== "ready") throw Error("missing base");
  const spares = entry.family.spares.filter((s) => s.profile.boardId === turtle);
  expect(spares).toHaveLength(3);
  const positions = entry.base.rows.filter((r) => r.boardId === turtle).map((r) => r.contract.effective.crop);
  positions.push({ left: 745, top: 1377, width: 512, height: 768 });
  const gaps = positions.flatMap((p, i) =>
    positions.slice(i + 1).map((q) => Math.max(Math.abs(p.left - q.left) - 512, Math.abs(p.top - q.top) - 768)),
  );
  // Boat vs barrel, crab and spare. Barrel vs crab and spare. Crab vs spare.
  expect(gaps).toEqual([432, 646, 1799, 114, 1267, 641]);
  for (const s of [undefined, ...spares]) {
    const result = entry.family.project(s ? [{ hideId: s.profile.hideId, sha256: s.sha256 }] : []);
    const plan = result.adventure.boards.find((b) => b.boardSlug === turtle)!;
    if (plan.status !== "ready") throw Error("missing adventure");
    expect(plan.discoveries).toEqual(oldPlan.discoveries);
    const rows = result.rows.filter((r) => r.boardId === turtle);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const p = row.contract.effective.crop;
      if (row.isSpare) expect(p).toEqual(positions[3]);
      const rect = { x: p.left / 3840, y: p.top / 2160, w: 512 / 3840, h: 768 / 2160 };
      expect(plan.personalZones).toContainEqual(rect);
      if (row.hide.targetId === plan.postcard.targetId) expect(plan.postcard.crop).toEqual(rect);
    }
  }
});

it.each([...cases, ...turtleCases])(
  "protects every pixel outside the traced return on $slug",
  async (item) => {
    const { v, slug, keep, erase } = item;
    const { family } = timeEntry(v, slug, LISTENER)!;
    const s = family.spares.find((s) => s.profile.boardId === slug)!;
    const row = family
      .project(slug === sandals ? [{ hideId: s.profile.hideId, sha256: s.sha256 }] : [])
      .rows.find(
        (r) =>
          r.boardId === slug &&
          (slug === sandals ? r.isSpare : r.hide.targetId === ("target" in item ? item.target : "hide-3")),
      )!;
    const { crop, child, returnRect } = row.contract.effective;
    const fg = row.foreground()!;
    const size = timelineSize(sizedStorybookFor(v), row.hide.id, row.hide.placement, 8);
    expect(size).toMatchObject(
      "target" in item
        ? item.target === "hide-1"
          ? { originalHeight: 130, crown: 35 }
          : { originalHeight: 132, crown: 244 }
        : v === 13
          ? { originalHeight: 90, crown: 220, seat: 487 }
          : { originalHeight: 126, crown: 43 },
    );
    // A hard horizontal boundary across the open sky, rock or floor leaves a line.
    // Compare consecutive scanlines at both ends of the guide, inside the soft join.
    for (const edge of [child.top, child.top + child.height]) {
      for (
        let y = Math.max(returnRect.top + 1, edge - 36);
        y < Math.min(returnRect.top + returnRect.height, edge + 36);
        y++
      ) {
        let run = 0,
          max = 0;
        for (let x = child.left; x < child.left + child.width; x++) {
          const i = y * 512 + x;
          run = Math.abs(fg.alpha[i]! - fg.alpha[i - 512]!) >= 128 ? run + 1 : 0;
          max = Math.max(max, run);
        }
        expect(max, "hard edge at " + y).toBeLessThan(48);
      }
    }
    for (const [x, y] of erase) expect(fg.alpha[y * 512 + x], `erase ${x},${y}`).toBe(0);
    for (const [x, y] of keep) expect(fg.alpha[y * 512 + x], `keep ${x},${y}`).toBe(255);
    const board = await sharp(row.contract.source.art).ensureAlpha().png().toBuffer();
    const original = await sharp(board).extract(crop).png().toBuffer();
    const solid = await sharp({ create: { width: 512, height: 768, channels: 4, background: "#fe00fd" } })
      .png()
      .toBuffer();
    const masked = await occludeLocalPatch(solid, original, fg);
    const { candidate } = await composeBoundedLocalPatch(board, crop, masked.png, child, { returnRect });
    const raw = async (png: Buffer) => {
      const bytes = await sharp(png).ensureAlpha().raw().toBuffer();
      return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
    };
    const before = await raw(board),
      after = await raw(candidate);
    let outside = 0,
      changed = 0;
    for (let i = 0; i < before.length; i++) {
      if (before[i] === after[i]) continue;
      changed++;
      const x = (i % 3840) - crop.left,
        y = Math.floor(i / 3840) - crop.top;
      if (
        x < returnRect.left ||
        y < returnRect.top ||
        x >= returnRect.left + returnRect.width ||
        y >= returnRect.top + returnRect.height ||
        fg.alpha[y * 512 + x] === 255
      )
        outside++;
    }
    expect(changed).toBeGreaterThan(20_000);
    expect(outside).toBe(0);
    for (const [x, y] of erase) {
      const i = (y + crop.top) * 3840 + crop.left + x;
      expect(after[i]).not.toBe(before[i]);
    }
  },
  60_000,
);
