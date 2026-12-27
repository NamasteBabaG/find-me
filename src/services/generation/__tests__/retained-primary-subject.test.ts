import { db, draft, state } from "./image26-fixture";
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { SINGLE_MEDIUM_VISUAL_REVIEW_VERSION } from "../../../domain/generation/single-visual-review";
import { PLAYER_ART_FINAL_CHOICE_V3 } from "../../../domain/generation/player-art-faults";
import { CHILD_PROVIDER_GRANT } from "../../../domain/generation/child-provider-grant";
import { sealDetectiveSourceFamily } from "../source-family-scope";
import { publicationSubjectPlan } from "../local-patch-dual-publication";
import {
  resolveLocalPatchBoardsForGame,
  selectedSpare,
  sourcePlacementManifestForHide,
} from "../source-placement-release";
import * as records from "../spare-choice";
import { subjectPlanOfHide, subjectPlanSha256 } from "../subject-enrollment";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it.each(["kingdom", "journey"])(
  "reconstructs every original %s Detectives subject while its spare is active",
  async (world) => {
    state.production = true;
    vi.stubEnv("CHILD_PROVIDER_GRANT", CHILD_PROVIDER_GRANT.version);
    state.dailyLimit = 15_000;
    state.face = true;
    state.spareSpots = "v3";
    state.playerArtView = PLAYER_ART_FINAL_CHOICE_V3;
    const { gameId } = await draft("retained-primary-" + world, world, true, world === "journey");
    await db.$transaction((tx) => sealDetectiveSourceFamily(tx, gameId));
    const initial = await resolveLocalPatchBoardsForGame(db, gameId, 13);
    const releases = initial.spares!.map((s) => s.release);
    expect(new Set(releases.map((s) => s.profile.hideId)).size).toBe(27);

    // Substitute only the authenticated choice read. The pin, original plans, board
    // projections and publication reader are real. Only one spare per board is active.
    const active = new Map<string, records.SpareChoice>();
    vi.spyOn(records, "readSpareChoices").mockImplementation(async (_db, id, pinned) => {
      expect(id).toBe(gameId);
      return new Map([...active].filter(([key]) => pinned.some((r) => r.sha256 === key)));
    });
    for (const release of releases) {
      const { hideId, placementId } = release.profile;
      const fact = (attempt: 1 | 2): records.SpareChoice["second"] => ({
        attempt,
        rowId: "row-" + hideId,
        hideId,
        identitySha256: digest(gameId),
        imageSha256: digest(hideId + attempt),
        contractSha256: digest(hideId),
        receiptSha256: digest("receipt" + hideId + attempt),
        renderRequestKey: "render-" + hideId + attempt,
        reviewRequestKey: "review-" + hideId + attempt,
        renderFingerprint: digest("render" + hideId + attempt),
        reviewFingerprint: digest("review" + hideId + attempt),
        kind: "seam",
        edge: "left",
      });
      const first = fact(1),
        claim = digest("claim-" + hideId);
      const original = subjectPlanOfHide(hideId, 13, initial);
      expect(original, hideId).not.toBeNull();
      const manifest = sourcePlacementManifestForHide(initial, hideId);
      active.clear();
      active.set(release.sha256, {
        first,
        second: fact(2),
        requestKey: "spare-" + hideId,
        gameId,
        placementId,
        releaseSha256: release.sha256,
        choiceSha256: claim,
      });
      const current = await resolveLocalPatchBoardsForGame(db, gameId, 13);
      expect(selectedSpare(current, hideId)?.choice?.choiceSha256, hideId).toBe(claim);
      const recovered = await publicationSubjectPlan(
        db,
        {
          gameId,
          hideId,
          variantId: first.rowId,
          sceneVersion: 13,
          attempts: 1,
          judgeJson: "{}",
          identitySha256: first.identitySha256,
          imageSha256: first.imageSha256,
        },
        manifest ?? undefined,
        {
          single: SINGLE_MEDIUM_VISUAL_REVIEW_VERSION,
          quality: { requestKey: first.reviewRequestKey, fingerprint: first.reviewFingerprint },
        },
        claim,
      );
      expect(recovered, hideId).not.toBeNull();
      expect(subjectPlanSha256(recovered!), hideId).toBe(subjectPlanSha256(original!));
    }
  },
  90_000,
);
