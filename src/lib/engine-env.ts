import { env } from "./env";
import { ENGINE_LAUNCH_RELEASE, engineReleaseQualified } from "../domain/generation/engine-release";
import { authorityLive, prospectiveAuthority, type AuthoritySettings, type EnrollmentAuthority } from "../domain/generation/enrollment-authority";

/**
 * engine-launch/v1, read from the environment. Kept out of env.ts on purpose: a test that mocks env() with
 * `{ APP_ENV: "qa" }` mocks this module's view of it too, so the engine stays exactly as open as that test says.
 *
 * `env()` refuses to boot a production launch with a gap, so a launch seen here is a qualified one.
 */
export function engineLaunched(): boolean {
  const e = env();
  return e.APP_ENV === "production" && e.ENGINE_RELEASE === ENGINE_LAUNCH_RELEASE;
}

/**
 * The engine's own environment: QA, or a launched production. Only the gates on a paid order's path read this;
 * every operator tool, budget grant, tester list and QA display keeps its own `APP_ENV === "qa"`.
 */
export function engineEnvironment(): boolean {
  return engineReleaseQualified({ appEnv: env().APP_ENV, launch: engineLaunched() });
}

/**
 * image26-production/v1: the settings the enrollment authority reads (enrollment-authority.ts). CHILD_PROVIDER_GRANT
 * is read exactly where the provider transport reads it (child-transport.ts), so the two can never disagree.
 */
export function authoritySettings(): AuthoritySettings {
  return { ...env(), CHILD_PROVIDER_GRANT: process.env.CHILD_PROVIDER_GRANT };
}

/** The authority a NEW draft would be enrolled under now, or null. Draft creation only. */
export function newDraftAuthority(): EnrollmentAuthority | null {
  return prospectiveAuthority(authoritySettings());
}

/**
 * Whether an enrolled game's authority still holds here. The runtime is the deployment's own payment and storage
 * provider unless a caller holds the container's (they are built from the same two settings).
 */
export function enrolledAuthorityLive(a: EnrollmentAuthority,
  rt: { paymentId: string; storageId: string } = { paymentId: env().PAYMENT_PROVIDER, storageId: env().STORAGE_PROVIDER }): boolean {
  return authorityLive(a, authoritySettings(), rt);
}
