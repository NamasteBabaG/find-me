import { spareProfileSchema, type SpareRelease } from "../../src/domain/scene/spare-placement";
import paris from "../scenes/paris/spare-hides-v1.json";

// Append-only registry. A changed placement requires a new release digest.
const v1: SpareRelease = { profile: spareProfileSchema.parse(paris),
  sha256: "8ca0ec92d93fe84bc195127fd73eea14ff14c8fbecd79275221d6c57a3be1103" };
export function spareRelease(): SpareRelease | null { return v1; }
