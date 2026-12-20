import { FACE_CROP, IMAGE26 } from "./planner/image26";
export { FACE_CROP, FACE_IDENTITY26, validFaceSelection } from "./planner/image26";

/** No endpoint-specific approval for family data has been verified. The
 * audited three-seat QA release is the only authority to send new inputs.
 * No setting can assert a DPA or turn a production photo into a test input. */
export function syntheticProviderScope(s: {
  APP_ENV?: string; PAYMENT_PROVIDER?: string; GENERATION_PROVIDER?: string; GENERATION_MODEL?: string;
  GENERATION_ENABLED?: string; QA_IMAGE26_TRIAL?: string; QA_IMAGE26_SYNTHETIC_SHA256?: string;
  LOCAL_PATCH_IDENTITY_SOURCE?: string;
}) {
  return s.APP_ENV === "qa" && s.PAYMENT_PROVIDER === "mock" && s.GENERATION_PROVIDER === "openai" &&
    s.GENERATION_MODEL === IMAGE26 && s.GENERATION_ENABLED === "on" && s.LOCAL_PATCH_IDENTITY_SOURCE === FACE_CROP &&
    /^[a-z0-9]{16,48}$/.test(s.QA_IMAGE26_TRIAL ?? "") &&
    /^[a-f0-9]{64}(,[a-f0-9]{64}){0,2}$/.test(s.QA_IMAGE26_SYNTHETIC_SHA256 ?? "");
}
