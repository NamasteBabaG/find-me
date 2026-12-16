import type { SpareRelease } from "../../src/domain/scene/spare-placement";

// Append-only registry. A changed placement requires a new release digest.
export function spareRelease(): SpareRelease | null { return null; }
