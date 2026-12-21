/**
 * The one enrollment authority of the image26 engine (face-crop identity, local-patch v12/v13).
 *
 * A game is enrolled under exactly one of two authorities, pinned on the draft when it is created:
 *   - `qa-trial`: the audited synthetic QA trial, exactly as `syntheticProviderScope` defines it today;
 *   - `production`: a paid PayPlus order under the approved real-child provider grant
 *     (child-provider-grant.ts), opened for new drafts by ENGINE_IMAGE26_RELEASE=prod-v1.
 *
 * `prospectiveAuthority` is read only when a draft is created. `authorityLive` is read by every gate after that,
 * and never reads the release switch: turning the switch off stops new drafts but never strands a paid game.
 * Removing CHILD_PROVIDER_GRANT closes every production gate at once (the privacy kill switch).
 *
 * Pure TypeScript: settings arrive as a plain object, never from the environment.
 */
import { syntheticProviderScope } from "./child-image-policy";
import { CHILD_PROVIDER_GRANT, grantActive } from "./child-provider-grant";
import { launchImage26Gaps, type Image26LaunchSettings } from "./engine-release";

export const PRODUCTION_IMAGE26 = "image26-production/v1" as const;

export type EnrollmentAuthority =
  | { kind: "qa-trial"; trial: string }
  | { kind: "production"; release: typeof PRODUCTION_IMAGE26; grant: string; payment: "payplus" };

/** Everything both authorities read. A superset of what `syntheticProviderScope` reads. */
export type AuthoritySettings = Image26LaunchSettings & Parameters<typeof syntheticProviderScope>[0];

/** The authority a NEW draft would be enrolled under, or null when neither is open. Draft creation only. */
export function prospectiveAuthority(s: AuthoritySettings): EnrollmentAuthority | null {
  if (syntheticProviderScope(s)) return { kind: "qa-trial", trial: s.QA_IMAGE26_TRIAL! };
  if (launchImage26Gaps(s).length) return null;
  return { kind: "production", release: PRODUCTION_IMAGE26, grant: CHILD_PROVIDER_GRANT.version, payment: "payplus" };
}

/**
 * Whether an enrolled game's authority still holds on this deployment. Every gate asks this. A malformed or
 * unknown record (it may be read back from storage) is closed.
 */
export function authorityLive(a: EnrollmentAuthority, s: AuthoritySettings,
  rt: { paymentId: string; storageId: string }): boolean {
  if (!a || typeof a !== "object") return false;
  if (a.kind === "qa-trial") return syntheticProviderScope(s) && a.trial === s.QA_IMAGE26_TRIAL;
  if (a.kind !== "production" || a.release !== PRODUCTION_IMAGE26 || a.payment !== "payplus") return false;
  return s.APP_ENV === "production" && a.grant === CHILD_PROVIDER_GRANT.version &&
    grantActive(CHILD_PROVIDER_GRANT, { appEnv: s.APP_ENV, grantVersion: s.CHILD_PROVIDER_GRANT }) &&
    rt.paymentId === "payplus" && rt.storageId === "db" && s.GENERATION_ENABLED === "on";
}

/** Only the trial must prove its source is one of the listed synthetic images. */
export const syntheticSourceRequired = (a: EnrollmentAuthority) => a.kind === "qa-trial";
/** Only the trial may use the synthetic-trial prompts. */
export const syntheticPromptsAllowed = (a: EnrollmentAuthority) => a.kind === "qa-trial";
