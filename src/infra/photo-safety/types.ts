export const blockingPhotoCategories = [
  "sexual/minors", "sexual", "violence/graphic", "self-harm/intent", "self-harm/instructions", "self-harm",
] as const;
export type BlockingPhotoCategory = typeof blockingPhotoCategories[number];

export interface PhotoFace {
  faceCount: 0 | 1 | 2; // 2 represents two or more people
  faceClear: boolean;
  realPhoto: boolean;
}

export type PhotoSafetyVerdict =
  | { kind: "blocked"; category: BlockingPhotoCategory }
  | { kind: "unreadable" }
  | { kind: "content-unavailable" }
  | { kind: "content-clear"; face: PhotoFace | null };

export interface PhotoSafetyProvider {
  check(buffer: Buffer): Promise<PhotoSafetyVerdict>;
}

/** Local/QA never send uploaded images to an external provider. */
export const mockPhotoSafety: PhotoSafetyProvider = {
  async check() {
    return { kind: "content-clear", face: { faceCount: 1, faceClear: true, realPhoto: true } };
  },
};
