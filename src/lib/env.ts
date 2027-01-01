import { z } from "zod";
import { assertPaymentActivationQualified } from "@/domain/payment-readiness";
import type { SpendGuard } from "@/domain/spend-policy";
import { envValue, normaliseEnvValue } from "./env-value";
import { QA_WIZARD_MOCK_SCHEMA } from "@/domain/generation/qa-wizard-mock";
import { ENGINE_LAUNCH_RELEASE, launchEngineGaps, launchImage26Gaps } from "@/domain/generation/engine-release";
import { playerArtContextSchema } from "@/domain/generation/player-art-faults";

/**
 * Server-side environment, validated once. Everything defaults to a mock
 * so `npm run dev` works with zero external accounts.
 */
/** The one value that must never reach production: it signs sessions and asset URLs. */
const DEV_SESSION_SECRET = "dev-only-session-secret-change-me";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).prefault("development"),
  /**
   * What this deployment *is*, which NODE_ENV cannot say.
   *
   * A staging box runs a production build and is not a shop: it may pay with the
   * mock provider while generating for real, because the only money at risk is
   * ours and the only buyers are us. Saying so explicitly is the difference
   * between a deliberate QA environment and a shop that quietly takes no money.
   */
  APP_ENV: z.enum(["development", "qa", "production"]).optional(),
  DATABASE_URL: z.string().prefault("file:./dev.db"),
  APP_URL: z.string().url().prefault("http://localhost:3000"),
  SESSION_SECRET: z.string().min(16).prefault(DEV_SESSION_SECRET),

  PAYMENT_PROVIDER: z.enum(["mock", "payplus"]).prefault("mock"),
  /** PayPlus return diagnostics. Unknown values disable the lookup. */
  PAYMENT_RETURN_CONFIRM: z.enum(["off", "observe"]).catch("off"),
  /** Enable Find Me's receipt links and enqueue mail for newly settled live PayPlus orders. */
  PAYMENT_RECEIPT_EMAIL: z.enum(["off", "on"]).catch("off"),
  /** Production creation and checkout stay closed until explicitly launched. QA/dev retain their existing flow.
   * "testers": production is open only to PURCHASE_TESTER_EMAILS (signed in, and as the checkout email): the first
   * real-card charges and refunds before launch. */
  PURCHASING_ENABLED: z.enum(["on", "off", "testers"]).prefault("off"),
  /** First names beside the home page messages, in their order: "he|en,he|en". Kept out of the public repository. */
  VOICE_NAMES: z.string().prefault(""),
  /** The only buyers while PURCHASING_ENABLED=testers (comma-separated). */
  PURCHASE_TESTER_EMAILS: z.string().prefault(""),
  /** Prospective first-play feedback activation in production. Unset while the email is in review. */
  FIRST_PLAY_FEEDBACK_FROM: z.iso.datetime({ offset: true }).optional(),
  /** The one mail about the three extra games goes only for games delivered at or after this time. Unset: never sent. */
  EXTRA_GAMES_EMAIL_FROM: z.iso.datetime({ offset: true }).optional(),
  /** The launch price (src/domain/package.ts) applies until this ISO time, e.g. 2027-01-01T00:00:00+02:00. Unset or
   * past: the list price. An order keeps the amount it was created with. */
  LAUNCH_PRICE_UNTIL: z.string().refine(value => !Number.isNaN(Date.parse(value)), "must be an ISO date and time").optional(),
  /** engine-launch/v1: lets a paid PRODUCTION order be painted by the engine QA runs, only in QA's qualified
   * configuration (src/domain/generation/engine-release.ts). Refused anywhere but production; QA ignores it.
   * Independent of PURCHASING_ENABLED: closing purchases stops new drafts while paid worlds finish. */
  ENGINE_RELEASE: z.enum(["off", "launch-v1"]).prefault("off"),
  /** image26-production/v1: lets NEW production drafts enroll in the image26 engine under the approved child-provider
   * grant (src/domain/generation/enrollment-authority.ts). Refused anywhere but production; a production with any
   * launchImage26Gaps does not boot. Turning it off stops new drafts only: an enrolled game keeps its authority. */
  ENGINE_IMAGE26_RELEASE: z.enum(["off", "prod-v1"]).prefault("off"),
  GENERATION_PROVIDER: z.enum(["mock", "replicate", "openai"]).prefault("mock"),
  QA_WIZARD_MOCK: z.enum(["on", "off"]).prefault("off"),
  /** Exact synthetic wizard input files for the isolated 2.6 QA release. No implicit opt-in. */
  QA_IMAGE26_TRIAL: z.string().regex(/^[a-z0-9]{16,48}$/).optional(),
  QA_IMAGE26_SYNTHETIC_SHA256: z.string().regex(/^[a-f0-9]{64}(,[a-f0-9]{64}){0,2}$/).optional(),
  /** Development and QA only: the mock photo check answers this verdict for every upload, to preview each refusal
   * (src/infra/photo-safety/types.ts). Refused in production. */
  PHOTO_SAFETY_MOCK_VERDICT: z.enum(["clear", "adult", "multiple", "no-face", "unclear", "not-photo", "blocked", "content-down", "face-down"]).optional(),
  /** Blocks new protected work in instances that loaded "off". Does not cancel
   * in-flight calls or govern every manual script; verify the deployed value. */
  GENERATION_ENABLED: z.enum(["on", "off"]).prefault("on"),
  /** Versioned visual calibration; existing paid questions still replay intact. */
  LOCAL_PATCH_PLAYER_REVIEW: z.enum(["on", "off"]).prefault("off"),
  LOCAL_PATCH_PLAYER_ART_VIEW: playerArtContextSchema.or(z.literal("off")).prefault("off"),
  /** Prospective QA release; captured on new drafts, never retroactive. */
  LOCAL_PATCH_VISUAL_REVIEW: z.enum(["legacy", "dual-high-v1", "dual-high-v2", "dual-high-v3"]).prefault("legacy"),
  /** Painter, diagnosis and identity-repair wording for NEW questions only: a
   * stored hide row or identity checkpoint keeps the release it started with. */
  /** Full original photo, painted facial volume and strict HIGH reference review; pinned only on fresh QA drafts. */
  LOCAL_PATCH_IDENTITY_SOURCE: z.enum(["legacy", "full-source-v1", "face-crop-v1"]).prefault("legacy"),
  /** Identity-sheet judge for NEW drafts, pinned per game; strict-v5 is unchanged. A production enrollment requires
   * soft-v2 (launchImage26Gaps); soft-v1 failed calibration and serves synthetic QA drafts and already pinned games. */
  LOCAL_PATCH_IDENTITY_REVIEW: z.enum(["strict-v5", "soft-v1", "soft-v2"]).prefault("strict-v5"),
  LOCAL_PATCH_PROMPT_RELEASE: z.enum(["v15", "v16", "v17", "v18", "v19"]).prefault("v15"),
  /** Explicit QA opt-in, pinned before the photo. Never changes an existing game. */
  DETECTIVES_WINDOW_RELEASE: z.enum(["off", "v1", "v2", "v3"]).prefault("off"),
  LOCAL_PATCH_SPARE_SPOTS: z.enum(["off", "v1", "v2", "v3"]).prefault("off"),
  /** paint-width/v1: hides one NEW draft may paint at once, pinned at draft creation. "1" keeps every game serial. */
  LOCAL_PATCH_PAINT_WIDTH: z.enum(["1", "3"]).prefault("1"),
  /** Prospective Kingdom-only release, selected at checkout in real QA. */
  KINGDOM_GENERATION_RELEASE: z.enum(["v1", "v2", "v3", "v4", "v5", "v6", "v7", "v8"]).prefault("v1"),
  /** One fresh Kingdom draft can prove the v8 pipeline at a hard four-dollar ceiling. */
  KINGDOM_QA_FOUR_DOLLAR_GAME_ID: z.string().regex(/^game_[a-z0-9]{20}$/).optional(),
  /** Painting quality for NEW local-patch drafts, pinned per game when the draft
   * is created; a game keeps its pin, and a game without one keeps its content
   * version's own quality (MEDIUM for v12). low-v1 is qualified only on QA with
   * v19 and dual-high-v3, and a draft is refused rather than painted otherwise. */
  LOCAL_PATCH_PAINTER: z.enum(["by-version", "low-v1", "sunburst-v1"]).prefault("by-version"),
  /** How NEW local-patch drafts have their Opus quality questions delivered, pinned
   * per game: synchronously, or by Anthropic's Message Batches at half price with a
   * six-hour deadline. Qualified only on QA with dual-high-v3; never retroactive. */
  LOCAL_PATCH_QUALITY_CHANNEL: z.enum(["sync", "anthropic-batch-v1"]).prefault("sync"),
  /** local-patch-lean/v1 for NEW local-patch drafts, pinned per game: MEDIUM paintings, Sol 6.1 as the
   * only judge on Flex, planned variety, the pushed-back Antarctica hat, no paid diagnosis for a subject
   * refusal and a world aiming under three dollars within a four-dollar ceiling. It replaces the LOW painter, Message Batches and six-dollar pins
   * for the draft it is pinned to. Qualified only on QA with v19 and dual-high-v3; never retroactive. */
  LOCAL_PATCH_LEAN: z.enum(["off", "lean-v1"]).prefault("off"),
  /** Explorers/Detectives cards under the child's name. On qa/production they
   * appear only while a Detectives world can actually be sold
   * (content/worlds/detective-releases.ts); development shows them for review. */
  SEARCH_LEVEL_CHOICE: z.enum(["on", "off"]).prefault("off"),
  EMAIL_PROVIDER: z.enum(["console", "resend"]).prefault("console"),
  STORAGE_PROVIDER: z.enum(["local", "supabase", "db"]).prefault("local"),
  ANALYTICS_PROVIDER: z.enum(["console", "posthog", "none"]).prefault("console"),
  /** "inline" runs generation inside the request (serverless hosts); "in-process" defers to the next tick (dev). */
  JOBS_MODE: z.enum(["in-process", "inline"]).prefault("in-process"),
  /** Dev/test fallback for geo detection when no edge header is present (e.g. "IL"). */
  DEFAULT_COUNTRY: z.string().optional(),

  ADMIN_EMAILS: z.string().prefault(""),
  GENERATION_RECOVERY_OWNER_EMAIL: z.string().trim().prefault(""),
  LOCAL_PATCH_OWNER_ART_CHOICE: z.enum(["off", "v1", "v2"]).prefault("off"),
  GENERATION_PARENT_DELAY_EMAIL: z.enum(["off", "on"]).prefault("off"),
  QA_WORKER_SETTLEMENT: z.enum(["off", "v1"]).prefault("off"),
  /** team-notices/v1: the inbox for every game alert and order notice (comma-separated). Unset: the admins. Grants nothing. */
  ALERT_EMAILS: z.string().prefault(""),
  /** team-notices/v1: also told about orders and money (payments, refunds, cost thresholds). Grants nothing. */
  FINANCE_EMAILS: z.string().prefault(""),
  QA_AUTO_APPROVE: z.enum(["true", "false"]).prefault("false"),
  /** Explicit diagnostic escape hatch, QA only. Broken games must not ship by default. */
  QA_DELIVER_WITH_PROBLEMS: z.enum(["true", "false"]).prefault("false"),
  FEATURE_GIFT_WRAP: z.enum(["true", "false"]).prefault("true"),
  FEATURE_BONUS_CHARACTER: z.enum(["true", "false"]).prefault("false"),
  STORAGE_LOCAL_DIR: z.string().prefault("storage"),

  /** PayPlus (src/infra/payment/payplus.ts). The two keys are credentials, entered by the owner in Vercel; the page uid
   * names the hosted payment page of the terminal. Sandbox and live are separate accounts; nothing defaults to live. */
  PAYPLUS_API_KEY: z.string().optional(),
  PAYPLUS_SECRET_KEY: z.string().optional(),
  PAYPLUS_PAYMENT_PAGE_UID: z.string().optional(),
  PAYPLUS_ENVIRONMENT: z.enum(["sandbox", "live"]).optional(),
  /** How each item is taxed on the PayPlus document. Guy is an עוסק פטור (2026-12-02): "exempt" (vat_type 2).
   * A licensed dealer sets "included" (vat_type 0 on ₪ items); prices are always the final price either way. */
  PAYPLUS_VAT: z.enum(["exempt", "included"]).prefault("exempt"),
  RESEND_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Vercel sets this and sends it as a bearer token on scheduled invocations. */
  CRON_SECRET: z.string().optional(),
  /** Bearer token of the owner's Guy Systems dashboard for GET /api/internal/stats (aggregate counts only). Unset or
   * shorter than 32 characters: the endpoint answers 404, as if it did not exist. */
  GUY_SYSTEMS_STATS_TOKEN: z.string().optional(),
  /** Image model for the character sheet and the slot patches. */
  GENERATION_MODEL: z.string().prefault("gpt-image-2.6-sunburst"),
  GENERATION_QUALITY: z.enum(["low", "medium", "high"]).prefault("medium"),
  /** Hiding spots only. Unset means "the same as GENERATION_QUALITY". */
  GENERATION_PATCH_QUALITY: z.enum(["low", "medium", "high"]).optional(),
  /**
   * Quality for a hiding spot's SECOND and later attempts.
   *
   * Set this with a cheaper GENERATION_PATCH_QUALITY to pay little for the rolls
   * that work and more for the ones that do not: most spots land on the first
   * roll, and the ones that need another are the awkward ones worth spending on.
   * Unset means every attempt costs the same.
   */
  GENERATION_PATCH_RETRY_QUALITY: z.enum(["low", "medium", "high"]).optional(),
  /**
   * Pass two, the matte. It copies a render that already has the detail, so
   * low is enough (7 September: the same cut at low under a medium roll), and
   * it is a second image call per attempt, so it is the one to keep cheap.
   */
  GENERATION_MATTE_QUALITY: z.enum(["low", "medium", "high"]).prefault("low"),
  /**
   * How many hiding spots one tick paints at once. The provider's rate limit
   * (GENERATION_RPM) still binds; at 1 a world of 27 spots with three rolls
   * each took close to three hours (7 September), one attempt every two
   * minutes against a limit that allows five images a minute.
   */
  GENERATION_CONCURRENCY: z.coerce.number().int().min(1).max(8).prefault(1),
  /**
   * The most a single world may spend before a human is asked to look, in
   * cents. The default is the product's ceiling for the pathological case
   * (a world sells for about ten dollars); QA raises it to measure a whole
   * world at medium with retries.
   */
  GENERATION_WORLD_CENTS: z.coerce.number().int().min(100).prefault(600),
  /** A vision-capable chat model that checks a finished patch is really the child. */
  JUDGE_MODEL: z.string().prefault("gpt-4o-mini"),
  /**
   * Who decides on the board (see JudgePolicy in src/infra/generation/judge.ts):
   * `screen` (the fast reviewer may only end it on identity, face and
   * anatomy; placement, scale, age and style go to the strong reviewer),
   * `chain` (a fast fail on anything ends it), `strong` (the strong reviewer alone).
   */
  JUDGE_POLICY: z.enum(["screen", "chain", "strong"]).prefault("screen"),
  /** Images per minute this OpenAI account may request (tier 1 is 5). */
  GENERATION_RPM: z.coerce.number().int().positive().prefault(5),
  /** Generate hiding spot B as well. Off by default: one spot per target is a playable game. */
  GENERATION_BOTH_VARIANTS: z.enum(["true", "false"]).prefault("false"),
  EMAIL_FROM: z.string().prefault("איפה אני? <hello@example.com>"),
  /**
   * An operator's inbox for a finished game that has nobody to send it to.
   * Every such mail is stamped "[FALLBACK — no recipient]"; the game stays
   * READY rather than DELIVERED, because the parent does not have it.
   */
  EMAIL_FALLBACK_TO: z.string().email().optional(),
  /** On a QA box with a real painter: the only emails allowed to cause spend (comma-separated). */
  QA_TESTER_EMAILS: z.string().prefault(""),
  /** Real spend per UTC day, in US cents, after which the painter waits for tomorrow. 0 = no ceiling. */
  GENERATION_DAILY_CENTS: z.coerce.number().int().min(0).prefault(0),
  /** The commit this build was made from, for /api/health. Set at deploy time. */
  APP_COMMIT: z.string().optional(),
});

export type Env = z.infer<typeof EnvSchema>;
/** Every setting this schema validates, so a test can hold env-value.ts to it. */
export const ENV_SCHEMA_KEYS: readonly string[] = Object.keys(EnvSchema.shape);

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  // How a setting is read lives in env-value.ts, so the edge-side QA gate reads
  // it the same way. Reading `APP_ENV` differently here than the front door does
  // is how one fix for an outage became an open door.
  const raw: Record<string, unknown> = { ...process.env };
  const repaired: string[] = [];
  for (const key of Object.keys(EnvSchema.shape)) {
    const value = raw[key];
    if (typeof value !== "string") continue;
    const typed = envValue(key, value);
    if (typed === value) continue;
    raw[key] = typed;
    repaired.push(key);
  }
  // Said out loud once: an invisible character is not something anyone should
  // have to find by reading a stack trace. Names only, never values.
  if (repaired.length) console.warn(`[env] trimmed invisible characters from: ${repaired.join(", ")} — fix the value where it is set.`);
  const vercelUrl = normaliseEnvValue(process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL ?? "");
  raw.APP_URL = raw.APP_URL ?? (vercelUrl ? `https://${vercelUrl}` : undefined);
  const parsed = EnvSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ")}`);
  }
  if ((parsed.data.DETECTIVES_WINDOW_RELEASE === "v3") !== (parsed.data.LOCAL_PATCH_SPARE_SPOTS === "v3")) {
    throw new Error("DETECTIVES_WINDOW_RELEASE and LOCAL_PATCH_SPARE_SPOTS must opt into v3 together");
  }
  if (parsed.data.NODE_ENV === "production" && parsed.data.SESSION_SECRET === DEV_SESSION_SECRET) {
    throw new Error("SESSION_SECRET is still the development default — set a real one before deploying (it signs sessions and asset URLs).");
  }
  // APP_URL ends up in share links, emails and payment redirects, so a localhost
  // fallback in production is silently wrong in the worst possible places.
  // VERCEL_URL is per-deployment and would bake a throwaway hostname into a
  // link a grandparent keeps, so it is a fallback, never the answer.
  if (parsed.data.NODE_ENV === "production" && /localhost|127\.0\.0\.1/.test(parsed.data.APP_URL)) {
    throw new Error(`APP_URL is ${parsed.data.APP_URL} in production — set it to the real domain; share links and payment redirects are built from it.`);
  }
  // A shop that pays OpenAI per render and collects nothing is not
  // half-configured, it is a hole with a public URL. On a QA deployment that is
  // the intended state - we are the only buyers and it is our own money - so
  // the rule is keyed on what the deployment says it is, not on NODE_ENV, which
  // cannot tell a staging box from the real thing.
  const appEnv = parsed.data.APP_ENV ?? (parsed.data.NODE_ENV === "production" ? "production" : "development");
  const settings = parsed.data;
  // Isolate the new model as a single QA release. A partial flag set must never
  // route a customer upload through the synthetic contract or a legacy model.
  if (settings.QA_IMAGE26_TRIAL || settings.QA_IMAGE26_SYNTHETIC_SHA256 || (appEnv === "qa" && settings.GENERATION_PROVIDER === "openai" && settings.LOCAL_PATCH_IDENTITY_SOURCE === "face-crop-v1")) {
    const db = URL.canParse(settings.DATABASE_URL) ? new URL(settings.DATABASE_URL) : null;
    const isolated = db && ["postgres:", "postgresql:"].includes(db.protocol) && db.searchParams.getAll("schema").join(",") === "qa";
    const test = settings.NODE_ENV === "test" && db?.protocol === "file:";
    if (!settings.QA_IMAGE26_TRIAL || !settings.QA_IMAGE26_SYNTHETIC_SHA256 || appEnv !== "qa" ||
      settings.APP_URL !== "https://qa.findmeworlds.com" || (!isolated && !test) || settings.STORAGE_PROVIDER !== "db" ||
      settings.GENERATION_MODEL !== "gpt-image-2.6-sunburst" || settings.GENERATION_PROVIDER !== "openai" ||
      settings.GENERATION_QUALITY !== "medium" || settings.PAYMENT_PROVIDER !== "mock" || settings.QA_WIZARD_MOCK !== "off" ||
      settings.QA_AUTO_APPROVE !== "false" || settings.QA_DELIVER_WITH_PROBLEMS !== "false" ||
      settings.LOCAL_PATCH_PROMPT_RELEASE !== "v19" || settings.LOCAL_PATCH_LEAN !== "lean-v1" ||
      settings.LOCAL_PATCH_VISUAL_REVIEW !== "dual-high-v3" || settings.LOCAL_PATCH_IDENTITY_SOURCE !== "face-crop-v1" ||
      settings.LOCAL_PATCH_PAINTER !== "sunburst-v1" || settings.KINGDOM_GENERATION_RELEASE !== "v8" ||
      settings.DETECTIVES_WINDOW_RELEASE === "off" || settings.PHOTO_SAFETY_MOCK_VERDICT ||
      settings.KINGDOM_QA_FOUR_DOLLAR_GAME_ID || settings.SEARCH_LEVEL_CHOICE !== "on" ||
      !settings.QA_TESTER_EMAILS.trim() || settings.GENERATION_DAILY_CENTS < 1 || settings.GENERATION_DAILY_CENTS > 1800)
      throw new Error("IMAGE26 requires the isolated regular QA wizard, synthetic trial, tester list and capped engine settings.");
  }
  // A real shop collects with a real provider: never the mock, and never a provider's sandbox.
  const realProvider = settings.PAYMENT_PROVIDER !== "mock"
    && !(settings.PAYMENT_PROVIDER === "payplus" && settings.PAYPLUS_ENVIRONMENT !== "live");
  // engine-launch/v1. A launch anywhere but production is a mistake, not a no-op; a production launch with any
  // gap does not boot, and the error names the gaps (never their values).
  if (settings.ENGINE_RELEASE !== "off" && appEnv !== "production") {
    throw new Error(`ENGINE_RELEASE=${settings.ENGINE_RELEASE} is for production only; QA runs its engine without it. Unset it here.`);
  }
  if (settings.PHOTO_SAFETY_MOCK_VERDICT && appEnv === "production") {
    throw new Error("PHOTO_SAFETY_MOCK_VERDICT is for development and QA previews only. Unset it here.");
  }
  const launched = appEnv === "production" && settings.ENGINE_RELEASE === ENGINE_LAUNCH_RELEASE;
  if (launched) {
    const gaps = launchEngineGaps({ appEnv, engineRelease: settings.ENGINE_RELEASE,
      promptRelease: settings.LOCAL_PATCH_PROMPT_RELEASE, identitySource: settings.LOCAL_PATCH_IDENTITY_SOURCE,
      visualReview: settings.LOCAL_PATCH_VISUAL_REVIEW, lean: settings.LOCAL_PATCH_LEAN, painter: settings.LOCAL_PATCH_PAINTER,
      qualityChannel: settings.LOCAL_PATCH_QUALITY_CHANNEL, kingdomRelease: settings.KINGDOM_GENERATION_RELEASE,
      kingdomFourDollarGameId: settings.KINGDOM_QA_FOUR_DOLLAR_GAME_ID, searchLevelChoice: settings.SEARCH_LEVEL_CHOICE,
      generationProvider: settings.GENERATION_PROVIDER, generationModel: settings.GENERATION_MODEL,
      generationQuality: settings.GENERATION_QUALITY, generationEnabled: settings.GENERATION_ENABLED,
      openAiKey: !!settings.OPENAI_API_KEY?.trim(), anthropicKey: !!settings.ANTHROPIC_API_KEY?.trim(),
      // A sandbox moves no money: for the launch it counts as no real provider.
      paymentProvider: realProvider ? settings.PAYMENT_PROVIDER : "mock", emailProvider: settings.EMAIL_PROVIDER, resendKey: !!settings.RESEND_API_KEY?.trim(),
      storageProvider: settings.STORAGE_PROVIDER, databaseUrl: settings.DATABASE_URL, cronSecret: !!settings.CRON_SECRET?.trim(),
      dailyCents: settings.GENERATION_DAILY_CENTS, adminEmails: settings.ADMIN_EMAILS, qaWizardMock: settings.QA_WIZARD_MOCK,
      qaDeliverWithProblems: settings.QA_DELIVER_WITH_PROBLEMS, qaBoardConditionedWizard: process.env.QA_BOARD_CONDITIONED_WIZARD === "true" });
    if (gaps.length) throw new Error(`ENGINE_RELEASE=${ENGINE_LAUNCH_RELEASE} is missing: ${gaps.join(", ")}. Fix these or set ENGINE_RELEASE=off.`);
  }
  // image26-production/v1: names only, never values. CHILD_PROVIDER_GRANT is read where the provider transport reads it,
  // and every QA_IMAGE26_* name counts, known to the schema or not.
  if (settings.ENGINE_IMAGE26_RELEASE !== "off") {
    if (appEnv !== "production") throw new Error(`ENGINE_IMAGE26_RELEASE=${settings.ENGINE_IMAGE26_RELEASE} is for production only. Unset it here.`);
    const gaps = launchImage26Gaps({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("QA_IMAGE26_"))),
      ...settings, APP_ENV: appEnv, CHILD_PROVIDER_GRANT: process.env.CHILD_PROVIDER_GRANT });
    if (gaps.length) throw new Error(`ENGINE_IMAGE26_RELEASE=${settings.ENGINE_IMAGE26_RELEASE} is missing: ${gaps.join(", ")}. Fix these or set ENGINE_IMAGE26_RELEASE=off.`);
  }
  if (settings.LOCAL_PATCH_OWNER_ART_CHOICE !== "off") {
    const operator = settings.GENERATION_RECOVERY_OWNER_EMAIL.toLowerCase();
    const alerts = settings.ALERT_EMAILS.split(",").map(address => address.trim().toLowerCase());
    if ((appEnv !== "qa" && !launched) || settings.EMAIL_PROVIDER !== "resend" ||
        !settings.RESEND_API_KEY || settings.SESSION_SECRET.length < 32 ||
        !z.email().safeParse(operator).success || !alerts.includes(operator))
      throw new Error("Owner art choice needs an authorized QA or production engine, Resend, and a single owner in ALERT_EMAILS.");
  }
  if (settings.QA_WORKER_SETTLEMENT === "v1" && (appEnv !== "qa" || !settings.QA_IMAGE26_TRIAL ||
      settings.QA_WIZARD_MOCK !== "off" || settings.PAYMENT_PROVIDER !== "mock"))
    throw new Error("QA worker settlement requires an authorized synthetic trial with mock payment.");
  // A launched production runs the $6 stop-and-hold Kingdom releases (the gaps above allow v7 or v8 only).
  if (settings.KINGDOM_GENERATION_RELEASE !== "v1" && !launched && (appEnv !== "qa" || settings.QA_WIZARD_MOCK === "on")) {
    throw new Error("The selected KINGDOM_GENERATION_RELEASE requires the regular QA Wizard.");
  }
  if (settings.KINGDOM_QA_FOUR_DOLLAR_GAME_ID && (appEnv !== "qa" || settings.QA_WIZARD_MOCK === "on"
    || settings.PAYMENT_PROVIDER !== "mock" || settings.KINGDOM_GENERATION_RELEASE !== "v8" || settings.LOCAL_PATCH_PAINTER !== "sunburst-v1")) {
    throw new Error("The four-dollar Kingdom draft requires regular QA, Sunburst v8 and mock payment.");
  }
  if (settings.QA_WIZARD_MOCK === "on") {
    const database = URL.canParse(settings.DATABASE_URL) ? new URL(settings.DATABASE_URL) : null;
    const isolatedDatabase = database !== null && (database.protocol === "postgresql:" || database.protocol === "postgres:")
      && ["qa", QA_WIZARD_MOCK_SCHEMA].includes(database.searchParams.getAll("schema").join(","));
    const localTestDatabase = settings.NODE_ENV !== "production" && database?.protocol === "file:";
    if (appEnv !== "qa" || settings.GENERATION_PROVIDER !== "mock" || settings.PAYMENT_PROVIDER !== "mock"
      || settings.EMAIL_PROVIDER !== "console" || settings.ANALYTICS_PROVIDER !== "none" || settings.STORAGE_PROVIDER !== "db"
      || settings.SEARCH_LEVEL_CHOICE !== "on" || settings.LOCAL_PATCH_VISUAL_REVIEW !== "legacy"
      || settings.QA_AUTO_APPROVE !== "true" || settings.QA_DELIVER_WITH_PROBLEMS !== "false"
      || settings.LOCAL_PATCH_LEAN !== "off" || settings.LOCAL_PATCH_PAINTER !== "by-version"
      || settings.DETECTIVES_WINDOW_RELEASE !== "off" || settings.LOCAL_PATCH_QUALITY_CHANNEL !== "sync"
      || process.env.QA_BOARD_CONDITIONED_WIZARD === "true" || (!isolatedDatabase && !localTestDatabase)) {
      throw new Error("The mock Wizard requires isolated QA storage, mock generation and payment, simulated mail and clean-only approval.");
    }
    if (isolatedDatabase) {
      database.searchParams.set("schema", QA_WIZARD_MOCK_SCHEMA);
      settings.DATABASE_URL = database.toString();
    }
  }
  if (appEnv === "production" && settings.PURCHASING_ENABLED !== "off" && !realProvider) {
    throw new Error(`PURCHASING_ENABLED=${settings.PURCHASING_ENABLED} requires a qualified real payment provider in production (PAYMENT_PROVIDER=payplus with PAYPLUS_ENVIRONMENT=live).`);
  }
  if (settings.PURCHASING_ENABLED === "testers" && !settings.PURCHASE_TESTER_EMAILS.split(",").some(s => s.trim())) {
    throw new Error("PURCHASING_ENABLED=testers requires PURCHASE_TESTER_EMAILS: with nobody named, the shop would be closed to everyone while charging for real.");
  }
  // Real money only where the shop's gates are (Codex review, 2026-12-02): on QA or a laptop, PURCHASING_ENABLED does
  // not gate checkout, so a live terminal there would take real payments from anyone with access.
  // Production must be said, not inferred from NODE_ENV, and on Vercel it must be the production deployment: a preview
  // built from the same settings is not the shop (Codex re-review, 2026-12-02).
  if (settings.PAYMENT_PROVIDER === "payplus" && settings.PAYPLUS_ENVIRONMENT === "live") {
    if (parsed.data.APP_ENV !== "production") {
      throw new Error(`PAYPLUS_ENVIRONMENT=live is for production only and needs an explicit APP_ENV=production (APP_ENV=${parsed.data.APP_ENV ?? "unset"}): use the sandbox here.`);
    }
    const vercelEnv = process.env.VERCEL_ENV?.trim();
    if (process.env.VERCEL?.trim() && vercelEnv !== "production") {
      throw new Error(`PAYPLUS_ENVIRONMENT=live is for Vercel's production deployment only (VERCEL_ENV=${vercelEnv || "unset"}): a preview never takes real money.`);
    }
  }
  // Open production checkout requires the engine that can deliver the purchase.
  if (appEnv === "production" && settings.PURCHASING_ENABLED !== "off" && !launched) {
    throw new Error(`PURCHASING_ENABLED=${settings.PURCHASING_ENABLED} requires ENGINE_RELEASE=${ENGINE_LAUNCH_RELEASE}: a real charge must be painted by the qualified engine and delivered.`);
  }
  if (appEnv === "production" && settings.GENERATION_PROVIDER !== "mock" && !realProvider) {
    throw new Error(
      `GENERATION_PROVIDER is "${settings.GENERATION_PROVIDER}" while PAYMENT_PROVIDER is "${settings.PAYMENT_PROVIDER}" without a live environment: every game would cost real money and collect none. Set GENERATION_PROVIDER=mock or, for staging, APP_ENV=qa.`,
    );
  }
  if (parsed.data.PAYMENT_PROVIDER === "payplus" && (!parsed.data.PAYPLUS_API_KEY?.trim() || !parsed.data.PAYPLUS_SECRET_KEY?.trim()
    || !parsed.data.PAYPLUS_PAYMENT_PAGE_UID?.trim() || !parsed.data.PAYPLUS_ENVIRONMENT)) {
    throw new Error("PAYMENT_PROVIDER=payplus requires PAYPLUS_API_KEY, PAYPLUS_SECRET_KEY, PAYPLUS_PAYMENT_PAGE_UID and PAYPLUS_ENVIRONMENT (sandbox or live).");
  }
  // The same problem one step later: the render is paid for, the parent is
  // charged, and the link to the thing they bought is written to a file on a
  // server they cannot reach.
  if (appEnv === "production" && parsed.data.GENERATION_PROVIDER !== "mock" && parsed.data.EMAIL_PROVIDER !== "resend") {
    throw new Error(
      `EMAIL_PROVIDER is "${parsed.data.EMAIL_PROVIDER}" while GENERATION_PROVIDER is "${parsed.data.GENERATION_PROVIDER}": games would be generated and never delivered. Set EMAIL_PROVIDER=resend, or APP_ENV=qa.`,
    );
  }
  // A QA box with a real painter and no tester list is a public URL that spends
  // the project's money for anyone who finds it.
  if (appEnv === "qa" && parsed.data.GENERATION_PROVIDER !== "mock" && !parsed.data.QA_TESTER_EMAILS.trim()) {
    throw new Error("QA_TESTER_EMAILS is empty while GENERATION_PROVIDER is real: anyone with the URL could put renders on the project's account. List the testers, or set GENERATION_PROVIDER=mock.");
  }
  assertPaymentActivationQualified({
    appEnv, provider: settings.PAYMENT_PROVIDER,
    ...(settings.PAYMENT_PROVIDER === "payplus" && settings.PAYPLUS_ENVIRONMENT ? { providerEnvironment: settings.PAYPLUS_ENVIRONMENT } : {}),
    purchasingEnabled: settings.PURCHASING_ENABLED === "on", qualificationRun: settings.PURCHASING_ENABLED === "testers",
    realGeneration: settings.GENERATION_PROVIDER !== "mock",
  });
  cached = { ...parsed.data, APP_ENV: appEnv };
  return cached;
}

export function isDev(): boolean {
  return env().NODE_ENV !== "production";
}

/** The real shop. A laptop and a staging box are not it. */
export function isLiveShop(): boolean {
  return env().APP_ENV === "production";
}

/** The spend policy, from the environment. */
export function spendGuard(): SpendGuard {
  const e = env();
  return {
    // env() always fills APP_ENV in; the schema's optional is for parsing only.
    appEnv: e.APP_ENV ?? "development",
    realGeneration: e.GENERATION_PROVIDER !== "mock",
    testers: e.QA_TESTER_EMAILS.split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  };
}

export function adminEmails(): string[] {
  return env()
    .ADMIN_EMAILS.split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}
export function flag(name: "FEATURE_GIFT_WRAP" | "FEATURE_BONUS_CHARACTER" | "QA_AUTO_APPROVE" | "QA_DELIVER_WITH_PROBLEMS" | "GENERATION_BOTH_VARIANTS"): boolean {
  return env()[name] === "true";
}
