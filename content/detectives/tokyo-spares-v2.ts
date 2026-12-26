import tokyo from "../spares/journey-v13/tokyo.json";
import { sourcePlacementSha256 as hash } from "../../src/domain/scene/source-placement-release";
import { spareProfileSchema, type SpareRelease } from "../../src/domain/scene/spare-placement";
import { correctedTokyoSpare, TOKYO_SPARE_HIDE } from "./tokyo-spare-window-v1";

// New games buy this geometry directly. Even the third mission has a new
// placement ID, so its receipt cannot be mistaken for the one-off projection
// which requires an original unspent claim and a separate recovery record.
const expected = [
  "9c22dca7d24e5c208542b9fed989d968c1af148e360aa1868c8b11c001b4f3b8",
  "5d2e86b2d6c47ad175c7acf66de2558add752dbc5c5411b71eebf13a4fc3c5d2",
  "e2d2762ae04625eacbc34b44e3c61e33eaad6da0c54ba58de7cdcffdc4fccdef",
];
function tokyoSpares(): readonly SpareRelease[] {
  const profiles = tokyo.records.map(record => spareProfileSchema.parse(record));
  const parent = profiles.find(profile => profile.hideId === TOKYO_SPARE_HIDE);
  const template = parent && correctedTokyoSpare({ profile: parent, sha256: hash(parent) })?.profile;
  if (!template || profiles.length !== expected.length) throw Error("TOKYO_SPARES: missing approved geometry");
  return profiles.map((original, index) => {
    if (hash(original.replacement) !== hash(parent!.replacement))
      throw Error("TOKYO_SPARES: common position differs");
    const profile = spareProfileSchema.parse({ ...original, placementId: original.placementId.replace(/-v1$/, "-v2"),
      replacement: template.replacement, supportPoint: template.supportPoint });
    const sha256 = hash(profile);
    if (sha256 !== expected[index]) throw Error("TOKYO_SPARES: revised mission changed");
    return { profile, sha256 };
  });
}
export const TOKYO_SPARES_V2 = tokyoSpares();
