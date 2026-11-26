import { env } from "./env";
import { ENGINE_LAUNCH_RELEASE, engineReleaseQualified } from "../domain/generation/engine-release";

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
