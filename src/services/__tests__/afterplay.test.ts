import { beforeEach, describe, expect, it, vi } from "vitest";
import { afterplayFixture } from "@/domain/game/__tests__/afterplay-fixture";
import type { Container } from "../container";
import { otherAfterplayWorlds } from "../afterplay.service";

const { sign, read } = vi.hoisted(() => ({ sign: vi.fn(), read: vi.fn() }));
vi.mock("../adventure-album.service", () => ({ albumSeed: read }));
vi.mock("../asset.service", () => ({ signedAssetUrl: sign }));

const { config, finds } = afterplayFixture("other");
const owned = { id: "main" };
const row = (cfg = config) => ({
  id: "other",
  configJson: JSON.stringify(cfg),
  adventureAlbum: { snapshotJson: "{}" },
});
function backend() {
  const game = {
    findFirst: vi.fn().mockResolvedValue({ familyChildId: "sample-child" }),
    findMany: vi.fn().mockResolvedValue([owned, row()]),
  };
  const asset = { count: vi.fn().mockResolvedValue(27) };
  const c = { db: { game, asset } } as unknown as Container;
  return { game, asset, run: () => otherAfterplayWorlds(c, "sample-owner", owned.id) };
}

describe("reading other completed worlds", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    read.mockReturnValue({ finds, discoveries: [] });
    sign.mockImplementation((_: unknown, id: string) => "/synthetic/" + id);
  });
  it("only reads for the signed in owner of a paid, available game on the same child's shelf", async () => {
    const { game, asset, run } = backend();
    const list = await run();
    const paid = {
      ownerId: "sample-owner",
      deletedAt: null,
      familyChild: { ownerId: "sample-owner", deletedAt: null },
      status: { in: ["READY", "DELIVERED"] },
      orders: { some: { userId: "sample-owner", paymentStatus: "PAID", refundedAt: null } },
    };
    expect(game.findFirst.mock.calls[0]![0].where).toEqual({ ...paid, id: "main" });
    expect(game.findMany.mock.calls[0]![0].where).toEqual({ ...paid, familyChildId: "sample-child" });
    expect(asset.count.mock.calls[0]![0].where).toMatchObject({
      ownerId: "sample-owner",
      providerRequestId: "other",
      type: "TARGET_SPRITE",
      status: "READY",
      deletedAt: null,
      visibility: "GAME",
    });
    expect(list).toHaveLength(1);
    expect(list![0]!.boards).toHaveLength(9);
    expect(sign).toHaveBeenCalledTimes(27);
    expect(JSON.stringify(list)).not.toContain("avatar");
    expect(JSON.stringify(list)).not.toContain("/api/assets/");
  });
  it("denies missing owner access, or removal between reads", async () => {
    const { game, run } = backend();
    game.findFirst.mockResolvedValueOnce(null);
    expect(await run()).toBeNull();
    expect(game.findMany).not.toHaveBeenCalled();
    game.findMany.mockResolvedValueOnce([row()]);
    expect(await run()).toBeNull();
    expect(sign).not.toHaveBeenCalled();
  });
  it("skips an incomplete world, foreign art, wrong game and missing layers before signing", async () => {
    const { game, asset, run } = backend();
    read.mockReturnValueOnce({ finds: finds.slice(0, 26), discoveries: [] });
    expect(await run()).toEqual([]);
    const broken = structuredClone(config);
    broken.scenes[0]!.art.base = "/unavailable";
    game.findMany.mockResolvedValueOnce([owned, row(broken), row({ ...config, gameId: "unrelated" })]);
    expect(await run()).toEqual([]);
    expect(asset.count).not.toHaveBeenCalled();
    asset.count.mockResolvedValueOnce(26);
    expect(await run()).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });
});
