import { spareProfileSchema, type SpareRelease } from "../../src/domain/scene/spare-placement";
import { sourcePlacementSha256 } from "../../src/domain/scene/source-placement-release";
import paris from "../scenes/paris/spare-hides-v1.json";
import sydney from "../scenes/sydney/spare-hides-qa-v1.json";
import giza from "../scenes/giza/spare-hides-qa-v1.json";

// Append-only registry. A changed placement requires a new release digest.
const v1: SpareRelease = { profile: spareProfileSchema.parse(paris),
  sha256: "8ca0ec92d93fe84bc195127fd73eea14ff14c8fbecd79275221d6c57a3be1103" };
export function spareRelease(): SpareRelease | null { return v1; }

// The original single-board release remains readable by its original hash.
// The two additional positions are QA candidates on the public art only.
// They have no human art approval and cannot enroll a production draft.
export const QA_SPARES_SHA256 = "a9c7ea2c166ed988cd47faa07f70dc553178ed3139b2a1c39025315b7c896321";
export const QA_SPARES: readonly SpareRelease[] = Object.freeze([
  v1,
  { profile: spareProfileSchema.parse(sydney), sha256: "99297f825854108dfda7415162db61746263610f91bab44a34587d68425bdf3a" },
  { profile: spareProfileSchema.parse(giza), sha256: "d5e43765c1e0576987baa0f7caff4a3765ddc48234b0b05bea38205d7c6f99a4" },
]);

export function registeredSpares(digest: string): readonly SpareRelease[] {
  const releases = digest === v1.sha256 ? [v1] : digest === QA_SPARES_SHA256 ? QA_SPARES : [];
  if (!releases.length || releases.some(r => sourcePlacementSha256(r.profile) !== r.sha256) ||
      new Set(releases.map(r => r.profile.boardId)).size !== releases.length ||
      digest === QA_SPARES_SHA256 && sourcePlacementSha256({
        version: "journey-spares-qa/v1", releases: releases.map(r => r.sha256),
      }) !== digest) throw Error("SPARE: unknown or changed placement release");
  return releases;
}
