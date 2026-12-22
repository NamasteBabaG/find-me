import { registeredSpares, QA_FLOWERS_SHA256, QA_SPARES_SHA256 } from "../content/detectives/spare-release";
import { KINGDOM_FALLBACK_PLACEMENT } from "../content/detectives/kingdom/fallback-placement-v1";
import { SOURCE_PLACEMENT_RELEASE } from "../content/adventures/source-placement-release";
import { INTEGRATED_WIZARD_CATALOG } from "../content/adventures/wizard-integrated-release";
import { detectivePlacementFamily } from "../content/detectives/family-releases";
import { sparePlacement, spareAdventure, spareSceneVersion } from "../src/domain/scene/spare-placement";
import { worldOfBoard } from "../content/worlds";
import { AUTHORED_BOARD_SPARES, authoredBoardSpareGaps } from "../src/services/generation/board-spare-release";
import { localPatchBoardsForVersion } from "../src/domain/scene/local-patch-catalog";

const args = process.argv.slice(2);
const requireComplete = args.includes("--require-complete");
const parisPrimary = args.includes("--paris-primary");
if (args.some(arg => arg !== "--require-complete" && arg !== "--paris-primary"))
  throw new Error("Usage: tsx scripts/audit-board-alternatives.ts [--require-complete] [--paris-primary]");

const registered = registeredSpares(parisPrimary ? QA_FLOWERS_SHA256 : QA_SPARES_SHA256);
const rows = [12, 13].flatMap(version => localPatchBoardsForVersion(version).map(board => {
  const world = worldOfBoard(board.board);
  if (!world) throw new Error("Unknown world for board " + board.board);
  const slots = board.hides.map(hide => hide.targetId);
  if (slots.length !== 3 || new Set(slots).size !== slots.length)
    throw new Error("Expected three distinct active hides for " + board.board);
  const authored = AUTHORED_BOARD_SPARES.filter(({ profile }) =>
    profile.version === "spare-placement/v2" && profile.sceneVersion === version && profile.boardId === board.board);
  const active = authored.length ? authored : version === 13 && world.slug === "journey"
    ? registered.filter(spare => spare.profile.boardId === board.board) : [];
  const auto: readonly string[] = active.map(spare => spare.profile.targetId);
  return {
    world: world.slug,
    version,
    board: board.board,
    automaticallyReplaceableSlots: auto,
    slotsWithoutAnAutomaticAlternative: slots.filter(slot => !auto.includes(slot)),
    legacyAlternate: version === 13 && world.slug === "kingdom" && board.board === KINGDOM_FALLBACK_PLACEMENT.boardId
      ? KINGDOM_FALLBACK_PLACEMENT.targetId : null,
  };
}));
const invalidAuthoredRecords = AUTHORED_BOARD_SPARES.flatMap(release => {
  const profile = release.profile;
  const version = spareSceneVersion(profile);
  const world = worldOfBoard(profile.boardId);
  if (!world) return [{ hideId: profile.hideId, fault: "unknown board" }];
  const family = version === 13 ? detectivePlacementFamily(world.slug) : null;
  const board = family?.base.find(entry => entry.board.board === profile.boardId)?.board ??
    localPatchBoardsForVersion(version).find(entry => entry.board === profile.boardId);
  const contract = (family?.manifest ?? SOURCE_PLACEMENT_RELEASE).inventory.find(entry => entry.hideId === profile.hideId);
  if (!board || !contract) return [{ hideId: profile.hideId, fault: "missing original placement" }];
  try {
    sparePlacement(board, contract, release);
    spareAdventure(family?.adventure ?? INTEGRATED_WIZARD_CATALOG, release);
    return [];
  } catch (error) {
    return [{ hideId: profile.hideId, fault: error instanceof Error ? error.message : "invalid placement" }];
  }
});
const full = rows.filter(row => row.slotsWithoutAnAutomaticAlternative.length === 0).length;
console.log(JSON.stringify({
  scope: "registered synthetic QA routes",
  missingAuthoredReleaseMappings: authoredBoardSpareGaps().length,
  invalidAuthoredRecords,
  boards: rows.length,
  boardsWithAnAutomaticAlternative: rows.filter(row => row.automaticallyReplaceableSlots.length > 0).length,
  boardsWithAllThreeSlotsCovered: full,
  rows,
}, null, 2));
if (invalidAuthoredRecords.length || requireComplete && (full !== rows.length || authoredBoardSpareGaps().length)) process.exitCode = 1;
