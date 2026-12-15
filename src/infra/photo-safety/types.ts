import type { CropBox } from "../generation/types";

export const blockingPhotoCategories = [
  "sexual/minors", "sexual", "violence/graphic", "self-harm/intent", "self-harm/instructions", "self-harm",
] as const;
export type BlockingPhotoCategory = typeof blockingPhotoCategories[number];

/** "unsure" is an answer, not a failure: it never refuses a photo. */
export type ApparentAdult = "yes" | "no" | "unsure";

/**
 * The face verdict is about the region the game will draw: the circle the
 * parent confirmed (`photoCropJson`), or the whole photo when there is none.
 * Generation draws that region, so a grandparent beside the child in the photo
 * is fine, and a grandparent inside the circle is not.
 */
export interface PhotoFace {
  faceCount: 0 | 1 | 2; // in the drawn region; 2 represents two or more people
  faceClear: boolean;
  realPhoto: boolean;
  /** The one face in the drawn region is unmistakably a grown-up. */
  apparentAdult: ApparentAdult;
}

export type PhotoSafetyVerdict =
  | { kind: "blocked"; category: BlockingPhotoCategory }
  | { kind: "unreadable" }
  | { kind: "content-unavailable" }
  | { kind: "content-clear"; face: PhotoFace | null };

export interface PhotoSafetyRequest {
  /** The confirmed crop, normalised to the upright photo, exactly as the upload sends it. */
  crop: CropBox | null;
}

/** An upload decoded and cut for the provider, in this process. What it holds is the provider's own business. */
export interface PreparedPhoto { readonly kind: "prepared-photo" }

/**
 * Two steps, so the slow local one runs before anything waits on the database (Keren, 15.12: the screening holds
 * its game's photo lock while the provider answers, so the time under it is kept short).
 */
export interface PhotoSafetyProvider {
  /** Decode the upload and cut the circle. Sends nothing; null when the file cannot be read. */
  prepare(buffer: Buffer, request: PhotoSafetyRequest): Promise<PreparedPhoto | null>;
  /**
   * Moderation, then the face estimate. Starts no request at or after `notAfter` (epoch ms): the end of the UTC day
   * whose paid slot this call used (Codex, 15.12: a call paused past midnight was paid from the day before).
   */
  check(photo: PreparedPhoto, options: { notAfter: number }): Promise<PhotoSafetyVerdict>;
}

const child: PhotoFace = { faceCount: 1, faceClear: true, realPhoto: true, apparentAdult: "no" };

/** Verdicts a local or QA preview can force (`PHOTO_SAFETY_MOCK_VERDICT`), to see each refusal without a real photo. */
export const MOCK_PHOTO_VERDICTS = {
  clear: { kind: "content-clear", face: child },
  adult: { kind: "content-clear", face: { ...child, apparentAdult: "yes" } },
  multiple: { kind: "content-clear", face: { ...child, faceCount: 2 } },
  "no-face": { kind: "content-clear", face: { ...child, faceCount: 0, faceClear: false } },
  unclear: { kind: "content-clear", face: { ...child, faceClear: false } },
  "not-photo": { kind: "content-clear", face: { ...child, realPhoto: false } },
  blocked: { kind: "blocked", category: "violence/graphic" },
  "content-down": { kind: "content-unavailable" },
  "face-down": { kind: "content-clear", face: null },
} as const satisfies Record<string, PhotoSafetyVerdict>;
export type MockPhotoVerdict = keyof typeof MOCK_PHOTO_VERDICTS;

/** Local/QA never send uploaded images to an external provider. */
export function mockPhotoSafetyWith(verdict: MockPhotoVerdict): PhotoSafetyProvider {
  return {
    async prepare() { return { kind: "prepared-photo" }; },
    async check() { return MOCK_PHOTO_VERDICTS[verdict]; },
  };
}
export const mockPhotoSafety: PhotoSafetyProvider = mockPhotoSafetyWith("clear");
