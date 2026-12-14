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
  /** Faces anywhere in the photo. A signal only: the region decides. */
  photoFaceCount: 0 | 1 | 2;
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

export interface PhotoSafetyProvider {
  check(buffer: Buffer, request?: PhotoSafetyRequest): Promise<PhotoSafetyVerdict>;
}

const child: PhotoFace = { faceCount: 1, faceClear: true, realPhoto: true, apparentAdult: "no", photoFaceCount: 1 };

/** Verdicts a local or QA preview can force (`PHOTO_SAFETY_MOCK_VERDICT`), to see each refusal without a real photo. */
export const MOCK_PHOTO_VERDICTS = {
  clear: { kind: "content-clear", face: child },
  adult: { kind: "content-clear", face: { ...child, apparentAdult: "yes" } },
  multiple: { kind: "content-clear", face: { ...child, faceCount: 2, photoFaceCount: 2 } },
  "no-face": { kind: "content-clear", face: { ...child, faceCount: 0, faceClear: false, photoFaceCount: 0 } },
  unclear: { kind: "content-clear", face: { ...child, faceClear: false } },
  "not-photo": { kind: "content-clear", face: { ...child, realPhoto: false } },
  blocked: { kind: "blocked", category: "violence/graphic" },
  "content-down": { kind: "content-unavailable" },
  "face-down": { kind: "content-clear", face: null },
} as const satisfies Record<string, PhotoSafetyVerdict>;
export type MockPhotoVerdict = keyof typeof MOCK_PHOTO_VERDICTS;

/** Local/QA never send uploaded images to an external provider. */
export function mockPhotoSafetyWith(verdict: MockPhotoVerdict): PhotoSafetyProvider {
  return { async check() { return MOCK_PHOTO_VERDICTS[verdict]; } };
}
export const mockPhotoSafety: PhotoSafetyProvider = mockPhotoSafetyWith("clear");
