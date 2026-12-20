/**
 * engine-launch/v1 (2026-11-26): the one switch that lets a paid PRODUCTION order be painted by the engine QA runs.
 *
 * Until now the local-patch engine answered only `APP_ENV=qa`: a production draft was born without an engine and
 * could not be painted. Opening production is not "pretend to be QA". The engine's own path (draft pins, the
 * identity stage, painting, the world's cost rule, the spend check) also answers a production deployment that says
 * ENGINE_RELEASE=launch-v1 and has exactly the configuration QA was qualified in. Everything a person operates on
 * QA (operator tools, budget grants, tester lists, free restores, the QA cost panel) keeps its own `APP_ENV=qa` and
 * stays closed.
 *
 * Pure: no environment, no database. `src/lib/env.ts` reads the settings and refuses to boot with a gap.
 */
export const ENGINE_LAUNCH_RELEASE = "launch-v1" as const;
export type EngineRelease = "off" | typeof ENGINE_LAUNCH_RELEASE;

/** The settings the launch is checked against, as `env()` parses them. */
export type EngineLaunchSettings = Readonly<{
  appEnv: "development" | "qa" | "production";
  engineRelease: EngineRelease;
  promptRelease: string;
  identitySource: string;
  visualReview: string;
  lean: string;
  painter: string;
  qualityChannel: string;
  kingdomRelease: string;
  kingdomFourDollarGameId: string | undefined;
  searchLevelChoice: string;
  generationProvider: string;
  generationModel: string;
  generationQuality: string;
  generationEnabled: string;
  openAiKey: boolean;
  anthropicKey: boolean;
  paymentProvider: string;
  emailProvider: string;
  resendKey: boolean;
  storageProvider: string;
  databaseUrl: string;
  cronSecret: boolean;
  dailyCents: number;
  adminEmails: string;
  qaWizardMock: string;
  qaDeliverWithProblems: string;
  qaBoardConditionedWizard: boolean;
}>;

/** Kingdom releases whose ceiling is $6, stop-and-hold, no automatic refund (Guy, 2026-11-20). v8 adds the fallback placement. */
export const LAUNCH_KINGDOM_RELEASES: readonly string[] = Object.freeze(["v7", "v8"]);

/**
 * The names of every requirement a production launch does not meet. Names only, never values, so the boot error
 * can be read in a log without leaking a key. Empty means qualified.
 */
export function launchEngineGaps(s: EngineLaunchSettings): string[] {
  const gaps: string[] = [];
  const need = (ok: boolean, name: string) => { if (!ok) gaps.push(name); };
  need(s.appEnv === "production", "APP_ENV=production");
  // The engine identity QA was qualified in. Any other value is a different engine, not a nearby one.
  need(s.promptRelease === "v19", "LOCAL_PATCH_PROMPT_RELEASE=v19");
  need(s.identitySource === "face-crop-v1", "LOCAL_PATCH_IDENTITY_SOURCE=face-crop-v1");
  need(s.visualReview === "dual-high-v3", "LOCAL_PATCH_VISUAL_REVIEW=dual-high-v3");
  need(s.lean === "lean-v1", "LOCAL_PATCH_LEAN=lean-v1");
  need(s.painter === "sunburst-v1", "LOCAL_PATCH_PAINTER=sunburst-v1");
  need(s.qualityChannel === "sync", "LOCAL_PATCH_QUALITY_CHANNEL=sync");
  need(LAUNCH_KINGDOM_RELEASES.includes(s.kingdomRelease), "KINGDOM_GENERATION_RELEASE=v7|v8");
  need(!s.kingdomFourDollarGameId, "KINGDOM_QA_FOUR_DOLLAR_GAME_ID unset");
  need(s.searchLevelChoice === "on", "SEARCH_LEVEL_CHOICE=on");
  // The painter and both reviewers.
  need(s.generationProvider === "openai", "GENERATION_PROVIDER=openai");
  need(s.generationModel === "gpt-image-2.6-sunburst", "GENERATION_MODEL=gpt-image-2.6-sunburst");
  need(s.generationQuality === "medium", "GENERATION_QUALITY=medium");
  need(s.generationEnabled === "on", "GENERATION_ENABLED=on");
  need(s.openAiKey, "OPENAI_API_KEY");
  need(s.anthropicKey, "ANTHROPIC_API_KEY");
  // A painted world must be paid for, delivered, kept and finished without the parent's tab open.
  need(s.paymentProvider !== "mock", "PAYMENT_PROVIDER (a real provider)");
  need(s.emailProvider === "resend", "EMAIL_PROVIDER=resend");
  need(s.resendKey, "RESEND_API_KEY");
  need(s.storageProvider === "db", "STORAGE_PROVIDER=db");
  need(/^postgres(ql)?:\/\//.test(s.databaseUrl), "DATABASE_URL (PostgreSQL)");
  need(s.cronSecret, "CRON_SECRET");
  // A day's spend has a ceiling, and somebody hears about a world that reaches its own.
  need(Number.isInteger(s.dailyCents) && s.dailyCents > 0, "GENERATION_DAILY_CENTS>0");
  need(s.adminEmails.split(",").some(email => email.trim().length > 0), "ADMIN_EMAILS");
  // QA's own switches never ride along.
  need(s.qaWizardMock !== "on", "QA_WIZARD_MOCK off");
  need(s.qaDeliverWithProblems !== "true", "QA_DELIVER_WITH_PROBLEMS off");
  need(!s.qaBoardConditionedWizard, "QA_BOARD_CONDITIONED_WIZARD off");
  return gaps;
}

/** Whether this deployment is a production that launched the engine with no gap. */
export function launchEngineQualified(s: EngineLaunchSettings): boolean {
  return s.appEnv === "production" && s.engineRelease === ENGINE_LAUNCH_RELEASE && launchEngineGaps(s).length === 0;
}

/**
 * The engine's own environment test, for the gates on a paid order's path: QA exactly as before (the switch is
 * ignored there), or a production whose launch is qualified. Development, and a production without the launch,
 * stay closed. A caller that passes no `launch` is QA-only, so a gate nobody updated fails closed.
 */
export function engineReleaseQualified(input: { appEnv?: string; launch?: boolean }): boolean {
  return input.appEnv === "qa" || (input.appEnv === "production" && input.launch === true);
}
