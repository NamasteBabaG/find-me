import { turtle, turtlePrimary, explorerSizes } from "../../../content/time-travel/turtle-listener-v1";
import { LISTENER, cave, sandals, listenerId, listener, listenerNeighbors, listenerScenery, listenerSize, runnerProfile, runnerScenery } from "../../../content/time-travel/listener-v1";
import { placementFiles } from "../../../content/time-travel/v1/placement-files";
import { AdventureCatalogSchema } from "../../domain/adventure/content";
import { assertPlaceable, cropOf, LocalPatchBoardSchema, maskForHide, type LocalPatchHide } from "../../domain/scene/local-patch-hides";
import { localPatchReturnRegion } from "../../domain/scene/local-patch-return-region";
import { prepareSourceNeighborContract, SOURCE_NEIGHBOR_CONTRACT_VERSION } from "../../domain/scene/local-patch-source-neighbors";
import { sourcePlacementContractSchema, sourcePlacementSha256 as hash } from "../../domain/scene/source-placement-release";
import { spareAdventure, sparePlacement, spareProfileSchema } from "../../domain/scene/spare-placement";
import type { LocalPatchFixedScenery } from "../../domain/scene/local-patch-foreground";
import { applyFixedScenery } from "./local-patch-foreground";
import { validateSceneDefinition } from "../../domain/scene/schema";
import { WorldDefinitionSchema } from "../../domain/world";
import timeline from "../../../content/worlds/timetravel/world.json";
import explorers from "../../../content/time-travel/v1/explorers.json";
import detectives from "../../../content/time-travel/v1/detectives.json";

// Only the explicit local bootstrap can register this inactive family.
// Both source geometry and each spare (including its hand-drawn regions) are pinned.
const families = {
  explorers: { pack: explorers, version: 12, digest: "ef948b6712e035f7facd1f2611ae8920e4dcdc3eb6ac64c07facaffdc61ba412" },
  detectives: { pack: detectives, version: 13, digest: "11941eef8b0daebe7fb0e5368de11aae43662c96fffbb38c0774e561e0d1ef45" },
} as const;
type Level = keyof typeof families;
const sceneHashes = {
  explorers: "6429394161bc5eea27229939d7cecffd1b168b1a1cf6c9f90a200f2f5e113229",
  detectives: "02993e1768c6082fd9312ecd8502b2bd63dfaeb15b11bc5e75ecca773b563ae8",
};
const timelineHash = "5cecb65dca13b4f9aeb7c748e6b1480a6d3024740e05efe33c7023bd6724ec77";
export const timeTravelPin = (level: Level) => ({
  reviewContext: "fit-source-heads/v1" as const,
  version: "time-travel-placement/v1" as const, level, sceneVersion: families[level].version, sha256: families[level].digest,
  sceneSha256: sceneHashes[level], timelineSha256: timelineHash,
});
type Window = { hideId: string; fixedScenery: LocalPatchFixedScenery | null };
type SpareFile = { windowContract: Window; records: unknown[] };

function scenery(window: Window, expected: string, hide: LocalPatchHide) {
  if (window.hideId !== expected || (window.fixedScenery && window.fixedScenery.hideId !== expected))
    throw Error("TIME_TRAVEL: incorrect window binding");
  // A board has one fourth position, but its published identity is the mission it replaced.
  return window.fixedScenery ? { ...window.fixedScenery, hideId: hide.id } : null;
}

export function timeTravelPlacements(pin: ReturnType<typeof timeTravelPin>, layout?: typeof LISTENER) {
  const { level } = pin;
  if (!Object.hasOwn(families, level) || hash(pin) !== hash(timeTravelPin(level)))
    throw Error("TIME_TRAVEL: invalid placement pin");
  const { pack, version } = families[level];
  const revised = layout === LISTENER;
  function updated(id:string) {
    if (!revised) return;
    if (version === 12) return turtlePrimary(id);
    if (id === listenerId) return { hide:listener, neighbors:listenerNeighbors, scenery:listenerScenery };
  }
  const spares = placementFiles[level].spares as unknown as readonly SpareFile[];
  if (pack.active || pack.sceneVersion !== version || pack.boards.length !== 9 || hash({pack,spares}) !== pin.sha256)
    throw Error("TIME_TRAVEL: catalog differs from the pinned revision");
  // The legacy timeline uses nine unrelated board IDs. Borrow only its route
  // layout and bilingual shell. Do not mutate or activate the legacy offering.
  const rawScenes: readonly unknown[] = placementFiles[level].scenes;
  if (hash(rawScenes) !== pin.sceneSha256 || hash(timeline) !== pin.timelineSha256)
    throw Error("TIME_TRAVEL: scene or timeline differs from the pinned revision");
  const scenes = rawScenes.map((raw,i) => {
    const {ok,scene} = validateSceneDefinition(raw);
    const b = pack.boards[i]!;
    if (!ok || !scene || scene.active || scene.slug !== b.board || scene.version !== version ||
        scene.art.sha256 !== b.source.sha256 || "public" + scene.art.base !== b.source.path ||
        scene.targets.length !== 3 || !scene.targets.every((t,j) => t.id === b.definition.hides[j]?.targetId))
      throw Error("TIME_TRAVEL: invalid inactive scene " + b.board);
    for (const previous of b.definition.hides) {
      const listener = updated(previous.id)?.hide;
      if (!listener) continue;
      const target = scene.targets.find(t => t.id === listener.targetId)!;
      const {left,top,width,height} = listener.mask;
      const x = (listener.left + left + width/2)/3840, y = (listener.top + top + height/2)/2160;
      target.action = listener.placement.support;
      for (const slot of target.slots)
        Object.assign(slot, { x, y, scale:Math.min(0.25,height/2160), hintZone:{x,y,r:height/4320}, hintText:listener.hint });
    }
    return scene;
  });
  const world = WorldDefinitionSchema.parse({ ...timeline, active: false, purchasable: false, slug: pack.worldSlug,
    nodes: timeline.nodes.map(n => ({...n,boardSlug:scenes[n.routeIndex-1]!.slug})) });
  if (new Set(world.nodes.map(n=>n.boardSlug)).size !== 9) throw Error("TIME_TRAVEL: duplicate route");
  const catalog = AdventureCatalogSchema.parse({ version: 1, releaseId: "time-travel-" + level + "-v1",
    boards: pack.boards.map(b => {
      if (!revised || !(version === 13 && b.board === cave || version === 12 && b.board === turtle)) return b.adventure;
      const relocate = <T extends {x:number;y:number}>(z:T) => {
        const before = b.definition.hides.find(h=>z.x===h.left/3840 && z.y===h.top/2160);
        const next = before && updated(before.id)?.hide;
        return next ? {...z,x:next.left/3840,y:next.top/2160} : z;
      };
      const {postcard,personalZones} = b.adventure;
      return {...b.adventure, personalZones:personalZones.map(relocate),postcard:{...postcard,crop:relocate(postcard.crop)}};
    }) });
  const boards = pack.boards.map((b,i) => {
    const board = LocalPatchBoardSchema.parse(b.definition);
    const moveRunner = revised && version === 12 && board.board === sandals;
    board.hides = board.hides.map(h=>structuredClone(updated(h.id)?.hide ?? h));
    const source = { art: b.source.path, sha256: b.source.sha256, width: b.source.width, height: b.source.height };
    assertPlaceable(board, source);
    const file = spares[i]!;
    if (board.hides.length !== 3 || file.records.length !== 3) throw Error("TIME_TRAVEL: missing mission");
    const missions = board.hides.map((hide,j) => {
      const crop = cropOf(hide), child = maskForHide(hide);
      const returnRect = localPatchReturnRegion(crop, child, hide.returnRect).local;
      const ctx = { boardId: b.board, hideId: hide.id, source, crop, returnRect };
      const listening = updated(hide.id);
      const check = prepareSourceNeighborContract({ version: SOURCE_NEIGHBOR_CONTRACT_VERSION, ...ctx, ...b.sourceNeighbors[j], ...(listening ? {neighbors:listening.neighbors} : {}) }, ctx);
      if (!check.ok) throw Error("TIME_TRAVEL: invalid source neighbours");
      const base = { crop, child, returnRect };
      const contract = sourcePlacementContractSchema.parse({ boardId: b.board, hideId: hide.id, source, sceneVersion: version,
        basePlacementSha256: hash({ sceneVersion: version, source, board: { ...board, hides: undefined }, hide }),
        base, effective: base, sourceNeighbors: { contract: check.contract, contractSha256: check.contractSha256 },
        recovery: { version: "source-placement-recovery/v1", crop: "fixed", childEnvelope: "within-authored",
          returnWindow: "within-authored", minimumFeather: 12, sourceHeads: "intact-at-boundary" } });
      const prior = spareProfileSchema.parse(file.records[j]);
      const profile = !listening && !moveRunner ? prior : spareProfileSchema.parse(moveRunner ? runnerProfile(prior)
        : { ...prior, originalCrop:crop, placementId:prior.placementId.replace(/-v1$/, "-v2") });
      if (profile.hideId !== hide.id || profile.targetId !== hide.targetId) throw Error("TIME_TRAVEL: spare mission mismatch");
      const release = { profile, sha256: hash(profile) };
      const moved = sparePlacement(board, contract, release);
      const primary = listening ? listening.scenery : scenery(b.windowContracts[j] as unknown as Window, hide.id, hide);
      const spare = moveRunner ? {...runnerScenery,hideId:hide.id} : scenery(file.windowContract, b.board + "-" + level + "-spare", moved.hide);
      return { hideId: hide.id, targetId: hide.targetId, release,
        primary: { hide, contract, scenery: primary }, spare: { hide: moved.hide, contract: moved.contract, scenery: spare } };
    });
    return { board, missions };
  });

  // One choice per board. A second selection on the same board, an unknown
  // mission or a stale release digest must never fall back to the original.
  function project(choices: readonly { hideId: string; sha256: string }[]) {
    const found = new Set<string>();
    let adventure = structuredClone(catalog);
    const rows = boards.flatMap(({board,missions}) => {
      const selected = choices.filter(c => missions.some(m => m.hideId === c.hideId));
      if (selected.length > 1) throw Error("TIME_TRAVEL: duplicate board spare");
      return missions.map(m => {
        const pick = selected.find(c => c.hideId === m.hideId);
        if (pick) {
          if (pick.sha256 !== m.release.sha256) throw Error("TIME_TRAVEL: wrong spare receipt");
          found.add(pick.hideId);
          adventure = spareAdventure(adventure, m.release);
        }
        const plan = pick ? m.spare : m.primary;
        return { boardId: board.board, hide: structuredClone(plan.hide), contract: structuredClone(plan.contract), isSpare: !!pick,
          placementSha256: hash({ pin, contract: plan.contract, scenery: plan.scenery, spare: pick?.sha256 }),
          foreground: () => plan.scenery ? applyFixedScenery(plan.hide, structuredClone(plan.scenery)) : null };
      });
    });
    if (found.size !== choices.length) throw Error("TIME_TRAVEL: unknown spare");
    return { rows, adventure };
  }
  // A spare keeps the mission id. Select the foreground by the actual layout,
  // never by a process-global "latest" choice from a different order.
  function layoutFor(id:string, placement: LocalPatchHide["placement"], mask?:LocalPatchHide["mask"]) {
    const entry = boards.find(b => b.missions.some(m => m.hideId === id));
    const mission = entry?.missions.find(m => m.hideId === id);
    if (!mission || !entry) return undefined;
    const plans=[mission.primary,mission.spare].filter(p =>
      hash(p.hide.placement)===hash(placement) && (mask===undefined || hash(p.hide.mask)===hash(mask)));
    if (plans.length!==1) throw Error("TIME_TRAVEL: unregistered foreground layout");
    const index = plans[0] === mission.spare ? 3 : entry.missions.indexOf(mission);
    return { ...plans[0]!, boardId: entry.board.board, index };
  }
  function sizeLayoutFor(id: string, placement: LocalPatchHide["placement"]) {
    const layout = layoutFor(id, placement);
    if (!layout) return undefined;
    return { boardId: layout.boardId, index: layout.index, hide: structuredClone(layout.hide) };
  }
  function sceneryFor(id:string, placement: LocalPatchHide["placement"], mask?:LocalPatchHide["mask"]) {
    return structuredClone(layoutFor(id, placement, mask)?.scenery);
  }
  const layoutDigest = revised ? hash({pin,layout,boards,scenes,catalog,size:version===13?listenerSize:explorerSizes}) : pin.sha256;
  return { layoutDigest, world, scenes, project, sceneryFor, sizeLayoutFor, boards: boards.map(b => structuredClone(b.board)),
    spares: boards.flatMap(b => b.missions.map(m => structuredClone(m.release))) };
}
