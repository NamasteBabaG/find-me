import type { Dictionary } from "./dictionaries/en";
import { tf } from "./index";

/**
 * Services return machine-readable error codes (+ a Hebrew fallback reason);
 * the UI renders them in the visitor's language.
 */
export type FlowErrorCode =
  | "DRAFT_LOCKED"
  | "DRAFT_NOT_FOUND"
  | "NAME_TOO_SHORT"
  | "INVALID_CHILD_AGE"
  | "NEED_NAME"
  | "PHOTO_FIRST"
  | "UNKNOWN_PACKAGE"
  | "PACKAGE_UNAVAILABLE"
  | "PICK_PACKAGE_FIRST"
  | "WRONG_SCENE_COUNT"
  | "SCENE_UNAVAILABLE"
  | "QA_TESTERS_ONLY"
  | "PURCHASING_CLOSED"
  | "PREVIOUS_STEPS"
  | "INVALID_EMAIL"
  | "EMAIL_TYPO"
  | "SCENES_INCOMPLETE"
  | "DRAFT_SAVE_BUSY"
  | "CHECKOUT_IN_PROGRESS"
  | "CHECKOUT_OPEN_FAILED"
  | "CHECKOUT_STATUS_UNAVAILABLE"
  | "TOO_LARGE"
  | "BAD_TYPE"
  | "TOO_SMALL"
  | "UNREADABLE"
  | "PHOTO_DRAFT_OUTDATED"
  | "NO_FACE"
  | "MULTIPLE_FACES"
  | "UNCLEAR_FACE"
  | "ADULT_FACE"
  | "NOT_A_PHOTO"
  | "PHOTO_NOT_ALLOWED"
  | "PHOTO_CHECK_UNAVAILABLE"
  | "NO_FILE"
  | "PHOTO_TOO_LARGE"
  | "UPLOAD_FAILED"
  | "CONSENT_REQUIRED"
  | "TERMS_REQUIRED"
  | "SERVICE_UNAVAILABLE"
  | "TOO_MANY_REQUESTS"
  | "SEARCH_LEVEL_REQUIRED"
  | "SEARCH_LEVEL_UNAVAILABLE";

export interface FlowError {
  ok: false;
  code: FlowErrorCode;
  /** Hebrew fallback, mainly for logs/admin. */
  reason: string;
  params?: Record<string, string | number>;
}

export type FlowResult = { ok: true } | FlowError;

export function flowError(code: FlowErrorCode, reason: string, params?: Record<string, string | number>): FlowError {
  return { ok: false, code, reason, params };
}

export function errorText(t: Dictionary, err: { code?: string; reason?: string; params?: Record<string, string | number> } | null | undefined): string {
  if (!err) return "";
  const template = err.code ? t.errors[err.code] : undefined;
  return template ? tf(template, err.params ?? {}) : (err.reason ?? "");
}
