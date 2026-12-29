import { beforeAll, expect, it, vi } from "vitest";
import sharp from "sharp";
import { guidedFrameGeometry } from "@/domain/generation/guided-frame-recovery";
import { localPatchForegroundPixelsIn } from "@/domain/scene/local-patch-foreground";
import { timeEntry } from "../../../../content/time-travel/registry";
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
    digest: "6d19067528a52b8e2f613a5b5acd5efb65b2db4f68827e73971babb79919460d",
    erase: [
      [245, 235],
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
    digest: "812f60600e6cc9091d067cc774a3049eeec35f2baf6a4ed57c35ba133da8f453",
    erase: [
      [100, 64],
      [298, 212],
      [120, 703],
      [329, 669],
    ],
    keep: [
      [67, 263],
      [390, 96],
      [433, 628],
      [44, 537],
      [270, 738],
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
    expect(changed.map((r) => r.hide.id)).toEqual(v === 13 ? ["time-cave-paintings-detectives-hide-3"] : []);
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
      if (boardId !== slug || (v === 13 && targetId !== "hide-3")) expect(s.sha256).toBe(prev.sha256);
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

it.each(cases)(
  "protects every pixel outside the traced return on $slug",
  async ({ v, slug, keep, erase }) => {
    const { family } = timeEntry(v, slug, LISTENER)!;
    const s = family.spares.find((s) => s.profile.boardId === slug)!;
    const row = family
      .project(v === 12 ? [{ hideId: s.profile.hideId, sha256: s.sha256 }] : [])
      .rows.find((r) => r.boardId === slug && (v === 12 ? r.isSpare : r.hide.targetId === "hide-3"))!;
    const { crop, child, returnRect } = row.contract.effective;
    const fg = row.foreground()!;
    const size = timelineSize(sizedStorybookFor(v), row.hide.id, row.hide.placement, 8);
    expect(size).toMatchObject(
      v === 13 ? { originalHeight: 90, crown: 220, seat: 487 } : { originalHeight: 126, crown: 43 },
    );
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
