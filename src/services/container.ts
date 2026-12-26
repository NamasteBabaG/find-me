import { installReleasedTimeTravel } from "./generation/time-travel-bootstrap";
import path from "node:path";
import { JOURNEY_WINDOW_RELEASE, JOURNEY_WINDOW_SLEEVE_RELEASE, JOURNEY_FOOTWEAR_RELEASE, type JourneyWindowRelease } from '../../content/detectives/journey-window-release-v1';
import { EXPLORERS_OPERATIONAL_RELEASE, type ExplorersOperationalRelease } from "../domain/generation/explorers-operational-policy";
import { DETECTIVES_OPERATIONAL_RELEASE, detectivesOperationalQualified, type DetectivesOperationalRelease } from "../domain/generation/detectives-operational-policy";
import { WORLD_COST_RULE, type WorldCostRule } from "./generation/world-cost-rule";
import { adminEmails, env, flag } from "@/lib/env";
import { businessProfile } from "@/lib/business-profile";
import { engineEnvironment, engineLaunched } from "@/lib/engine-env";
import { prisma, productionWorkerPrisma, screeningPrisma, type Db } from "@/infra/db/prisma";
import type { StorageProvider } from "@/infra/storage/types";
import { LocalDiskStorage } from "@/infra/storage/local";
import type { PaymentProvider } from "@/infra/payment/types";
import { MockPaymentProvider } from "@/infra/payment/mock";
import { PayPlusProvider } from "@/infra/payment/payplus";
import type { AvatarProvider, FaceDetector, PatchJudge } from "@/infra/generation/types";
import { MockAvatarProvider, NoopFaceDetector } from "@/infra/generation/mock";
import { OpenAiAvatarProvider } from "@/infra/generation/openai";
import { NoPatchJudge, OpenAiPatchJudge } from "@/infra/generation/judge";
import type { EmailProvider } from "@/infra/email/types";
import { ConsoleEmailProvider } from "@/infra/email/console";
import { ResendEmailProvider } from "@/infra/email/resend";
import type { AnalyticsSink } from "@/infra/analytics/types";
import { ConsoleAnalytics, NoopAnalytics } from "@/infra/analytics/console";
import type { JobRunner } from "@/infra/jobs/types";
import { InProcessJobRunner } from "@/infra/jobs/in-process";
import { InlineJobRunner } from "@/infra/jobs/inline";
import { DbStorage } from "@/infra/storage/db";
import { runGenerationPipeline } from "./generation/pipeline";
import { prepareVisualReview, requestVisualReview, type VisualReviewQuestion } from "./generation/visual-review";
import type { LocalPatchJudgeResult } from "./generation/local-patch-judge";
import { DUAL_VISUAL_REVIEW_V2, DUAL_VISUAL_REVIEW_V3, DUAL_VISUAL_REVIEW_VERSION, type DualVisualReviewVersion } from "./generation/visual-review-release";
import { LOCAL_PATCH_LOW_PAINTER, LOCAL_PATCH_SUNBURST_PAINTER, type LocalPatchPainterRelease } from "./generation/painter-release";
import { QUALITY_BATCH_CHANNEL, type QualityChannelRelease } from "./generation/quality-channel";
import { LOCAL_PATCH_LEAN_RELEASE, type LocalPatchLeanRelease } from "./generation/lean-release";
import type { BackgroundReviewTransport, QualityBatchTransport } from "@/infra/generation/types";
import { AnthropicMessageBatches } from "@/infra/generation/anthropic-message-batches";
import { OpenAiBackgroundReviews } from "@/infra/generation/openai-background-review";
import { mockPhotoSafetyWith, type PhotoSafetyProvider } from "@/infra/photo-safety/types";
import { OpenAiPhotoSafety } from "@/infra/photo-safety/openai";

/**
 * Composition root. Every provider is chosen here, by env, exactly once.
 * Services receive the container explicitly (no hidden globals) so they are
 * trivial to test with fakes.
 */
export interface Container {
  db: Db;
  /** Trusted datasource identity for raw SQL schema qualification; never expose or log it. */
  databaseUrl?: string;
  storage: StorageProvider;
  payment: PaymentProvider;
  avatars: AvatarProvider;
  /** Checks a finished hiding spot actually shows the child. */
  judge: PatchJudge;
  faces: FaceDetector;
  email: EmailProvider;
  photoSafety?: PhotoSafetyProvider;
  /** The photo screening's own connection, made on first use (screeningPrisma). Absent: the screening uses db. */
  screeningDb?: () => Db;
  analytics: AnalyticsSink;
  jobs: JobRunner;
  appUrl: string;
  secret: string;
  /** Where a game-ready mail goes when the game has no owner email. Unset means it does not go. */
  emailFallbackTo?: string | null;
  /** A finished game with no problems is delivered without a person (QA_AUTO_APPROVE). */
  autoApprove?: boolean;
  /**
   * A finished game WITH problems is delivered too, and the admins get the
   * problems. Only with explicit QA_DELIVER_WITH_PROBLEMS opt-in on a QA box.
   * Disabled by default; QA_AUTO_APPROVE alone never enables this escape hatch.
   */
  deliverWithProblems?: boolean;
  /** Who is told when a game goes out with problems, or does not go out at all (ADMIN_EMAILS). */
  adminEmails?: string[];
  /** team-notices/v1: the alerts inbox (ALERT_EMAILS; the admins when unset) and the finance inbox (FINANCE_EMAILS).
   * Both only receive; neither grants anything. src/domain/team-notices.ts. */
  alertEmails?: string[];
  financeEmails?: string[];
  /** Explicit provider selection for newly pinned QA games. No model fallback. */
  visualReview?: { request(question: VisualReviewQuestion, timeoutMs?: number): Promise<LocalPatchJudgeResult> };
  pinDualVisualReview?: boolean;
  /** Which dual pairing new drafts pin (explicit; absent means the original v1). */
  dualVisualReviewRelease?: DualVisualReviewVersion;
  /** The painter release new local-patch drafts pin (explicit; absent means each
   * content version's own quality, MEDIUM for v12). */
  localPatchPainter?: LocalPatchPainterRelease;
  /** How new local-patch drafts pin their Opus quality questions to be delivered
   * (explicit; absent means synchronously, as every game before it). */
  qualityChannel?: QualityChannelRelease;
  /** local-patch-lean/v1 for new local-patch drafts (explicit; absent means none). A lean draft
   * takes neither the LOW painter, the Message Batches channel nor the six-dollar budget pin. */
  leanRelease?: LocalPatchLeanRelease;
  /** Prospective Detective drafts only; existing games retain every pinned contract. */
  detectivesOperationalRelease?: DetectivesOperationalRelease;
  detectivesWindowRelease?: JourneyWindowRelease;
  /** Prospective Explorers use the same single LOW judge, with their own source binding. */
  explorersOperationalRelease?: ExplorersOperationalRelease;
  /** world-cost-rule/v1 for new operational drafts: alert above $5, stop and hold at $6 (Guy, 2026-11-20).
   * Kingdom Detectives worlds take their kingdom-generation pin at checkout instead. */
  worldCostRule?: WorldCostRule;
  /** Message Batches, for games pinned to it. Kept whenever credentials exist, so a
   * pinned game is never stranded by a later change to new-draft enrollment. */
  qualityBatch?: QualityBatchTransport;
  /** OpenAI background Responses, used only by a world enrolled in the subject upgrade
   * (`local-patch-subject-upgrade/v1`) for its new Sol continuity questions. */
  backgroundReview?: BackgroundReviewTransport;
}

/**
 * The QA-only half of the no-human gate, held out as a pure function so the
 * WIRING is under test, not only the pipeline: the flag alone never ships a
 * game with problems outside APP_ENV=qa, or without a separate diagnostic opt-in.
 */
export function deliverWithProblemsOf(qaAutoApprove: boolean, appEnv: string | undefined, diagnosticOptIn = false): boolean {
  return qaAutoApprove && appEnv === "qa" && diagnosticOptIn;
}

const emailList = (value: string | undefined) => (value ?? "").split(",").map(email => email.trim().toLowerCase()).filter(Boolean);

function build(db: Db): Container {
  const e = env();
  // engine-launch/v1: the engine's pins answer QA, or a production that launched it (engine-release.ts).
  const engine = engineEnvironment();
  const qualifiedDetectives=detectivesOperationalQualified({appEnv:e.APP_ENV,launch:engineLaunched(),promptRelease:e.LOCAL_PATCH_PROMPT_RELEASE,identitySource:e.LOCAL_PATCH_IDENTITY_SOURCE,
    reviewRelease:e.LOCAL_PATCH_VISUAL_REVIEW==='dual-high-v3'?DUAL_VISUAL_REVIEW_V3:undefined,leanRelease:e.LOCAL_PATCH_LEAN==='lean-v1'?LOCAL_PATCH_LEAN_RELEASE:undefined});
  const detectivesWindowRelease = e.DETECTIVES_WINDOW_RELEASE === 'v3' ? JOURNEY_FOOTWEAR_RELEASE
    : e.DETECTIVES_WINDOW_RELEASE === 'v2' ? JOURNEY_WINDOW_SLEEVE_RELEASE
    : e.DETECTIVES_WINDOW_RELEASE === 'v1' ? JOURNEY_WINDOW_RELEASE : undefined;
  if(detectivesWindowRelease&&(!qualifiedDetectives||e.STORAGE_PROVIDER!=='db'))throw Error('DETECTIVES_WINDOW_RELEASE requires the qualified QA engine and DB storage');
  const storageRoot = path.resolve(process.cwd(), e.STORAGE_LOCAL_DIR);

  // A provider that is named but not built must never fall back silently: that is
  // how a deploy ends up "configured for OpenAI" while quietly serving mocks.
  const notBuilt = (key: string, value: string, use: string) => {
    throw new Error(`${key}=${value} is not implemented yet — use ${use} (src/services/container.ts)`);
  };
  if (e.STORAGE_PROVIDER === "supabase") notBuilt("STORAGE_PROVIDER", e.STORAGE_PROVIDER, '"db" or "local"');
  if (e.GENERATION_PROVIDER === "replicate") notBuilt("GENERATION_PROVIDER", e.GENERATION_PROVIDER, '"openai" or "mock"');
  if (e.ANALYTICS_PROVIDER === "posthog") notBuilt("ANALYTICS_PROVIDER", e.ANALYTICS_PROVIDER, '"console" or "none"');
  const storage: StorageProvider = e.STORAGE_PROVIDER === "db" ? new DbStorage(db) : new LocalDiskStorage(storageRoot);

  // PayPlus callbacks are signed with the secret key (src/infra/payment/payplus.ts).
  const payment: PaymentProvider = e.PAYMENT_PROVIDER === "payplus"
    ? new PayPlusProvider({ apiKey: e.PAYPLUS_API_KEY ?? "", secretKey: e.PAYPLUS_SECRET_KEY ?? "", paymentPageUid: e.PAYPLUS_PAYMENT_PAGE_UID ?? "",
      environment: e.PAYPLUS_ENVIRONMENT ?? "sandbox", callbackUrl: new URL("/api/webhooks/payment", e.APP_URL).toString(), vat: e.PAYPLUS_VAT })
    : new MockPaymentProvider(e.APP_URL, e.SESSION_SECRET);

  const email: EmailProvider = e.QA_WIZARD_MOCK === "on"
    ? { id: "console", async send() { return { id: "qa-wizard-mock" }; } }
    : e.EMAIL_PROVIDER === "resend"
      ? new ResendEmailProvider(e.RESEND_API_KEY ?? "", e.EMAIL_FROM, businessProfile().email)
      : new ConsoleEmailProvider(path.join(storageRoot, "outbox"));

  const analytics: AnalyticsSink = e.ANALYTICS_PROVIDER === "none" ? new NoopAnalytics() : new ConsoleAnalytics();

  const container: Container = {
    db,
    databaseUrl: e.DATABASE_URL,
    storage,
    payment,
    avatars:
      e.GENERATION_PROVIDER === "openai"
        ? new OpenAiAvatarProvider(e.OPENAI_API_KEY ?? "", { model: e.GENERATION_MODEL, quality: e.GENERATION_QUALITY, patchQuality: e.GENERATION_PATCH_QUALITY, perMinute: e.GENERATION_RPM,
          ...(e.APP_ENV === "qa" && process.env.QA_BOARD_CONDITIONED_WIZARD === "true" ? { tries: 1 } : {}) })
        : new MockAvatarProvider(),
    // Whoever draws also judges: an account that can paint a child can look at
    // one, and a deployment on mocks should not be sending every spot to review.
    judge: e.GENERATION_PROVIDER === "openai" && e.OPENAI_API_KEY ? new OpenAiPatchJudge(e.OPENAI_API_KEY, { model: e.JUDGE_MODEL, policy: e.JUDGE_POLICY }) : new NoPatchJudge(),
    photoSafety: e.APP_ENV === "production" && e.PAYMENT_PROVIDER === "payplus" && e.PAYPLUS_ENVIRONMENT === "live"
      ? new OpenAiPhotoSafety(e.OPENAI_API_KEY ?? "") : mockPhotoSafetyWith(e.PHOTO_SAFETY_MOCK_VERDICT ?? "clear"),
    screeningDb: screeningPrisma,
    faces: new NoopFaceDetector(),
    email,
    analytics,
    jobs: e.JOBS_MODE === "inline" ? new InlineJobRunner() : new InProcessJobRunner(),
    appUrl: e.APP_URL,
    secret: e.SESSION_SECRET,
    emailFallbackTo: e.EMAIL_FALLBACK_TO ?? null,
    autoApprove: flag("QA_AUTO_APPROVE"),
    deliverWithProblems: deliverWithProblemsOf(flag("QA_AUTO_APPROVE"), e.APP_ENV, flag("QA_DELIVER_WITH_PROBLEMS")),
    adminEmails: adminEmails(),
    alertEmails: emailList(e.ALERT_EMAILS),
    financeEmails: emailList(e.FINANCE_EMAILS),
    pinDualVisualReview: engine && e.LOCAL_PATCH_VISUAL_REVIEW !== "legacy",
    // A new question version is chosen by name, never by default: the deployed
    // dual-high-v1 value keeps meaning v1 exactly.
    dualVisualReviewRelease: e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v3" ? DUAL_VISUAL_REVIEW_V3
      : e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v2" ? DUAL_VISUAL_REVIEW_V2 : DUAL_VISUAL_REVIEW_VERSION,
    // Chosen by name like the review: the default keeps every content version's
    // own quality, and only drafts created while low-v1 is set are painted LOW.
    ...(e.LOCAL_PATCH_PAINTER === "low-v1" ? { localPatchPainter: LOCAL_PATCH_LOW_PAINTER } : {}),
    ...(engine && e.LOCAL_PATCH_PAINTER === "sunburst-v1" ? { localPatchPainter: LOCAL_PATCH_SUNBURST_PAINTER } : {}),
    ...(e.LOCAL_PATCH_QUALITY_CHANNEL === "anthropic-batch-v1" ? { qualityChannel: QUALITY_BATCH_CHANNEL } : {}),
    ...(e.LOCAL_PATCH_LEAN === "lean-v1" ? { leanRelease: LOCAL_PATCH_LEAN_RELEASE } : {}),
    ...(qualifiedDetectives ? {detectivesOperationalRelease:DETECTIVES_OPERATIONAL_RELEASE,explorersOperationalRelease:EXPLORERS_OPERATIONAL_RELEASE,worldCostRule:WORLD_COST_RULE,
      ...(detectivesWindowRelease ? {detectivesWindowRelease} : {})}:{}),
    ...(e.GENERATION_PROVIDER === "openai" && e.ANTHROPIC_API_KEY?.trim() ? { qualityBatch: new AnthropicMessageBatches(e.ANTHROPIC_API_KEY) } : {}),
    // Kept whenever the credential exists, so an enrolled world is never stranded mid-poll.
    ...(e.GENERATION_PROVIDER === "openai" && e.OPENAI_API_KEY?.trim() ? { backgroundReview: new OpenAiBackgroundReviews(e.OPENAI_API_KEY) } : {}),
    // Keep the transport available for a pinned game even when new enrollment
    // is disabled. Missing credentials fail before a paid reservation.
    ...(e.GENERATION_PROVIDER === "openai" && e.ANTHROPIC_API_KEY?.trim() && e.OPENAI_API_KEY?.trim()
      ? { visualReview: { request: (question: VisualReviewQuestion, timeoutMs?: number) =>
        // The key follows the provider that answers, not the role: Sol may answer the quality question.
        requestVisualReview(prepareVisualReview(question).policy.provider === "anthropic" ? e.ANTHROPIC_API_KEY! : e.OPENAI_API_KEY!, question, fetch, timeoutMs) } } : {}),
  };

  container.jobs.register("generate-game", ({ gameId }) => runGenerationPipeline(container, gameId));
  warnAboutMocks(e);
  return container;
}

const g = globalThis as unknown as { __findmeContainer?: Container; __findmeProductionWorkerContainer?: Container };

export function getContainer(runtime?: "production-worker"): Container {
  if (process.env.NODE_ENV !== "test") installReleasedTimeTravel();
  if (runtime === "production-worker") return g.__findmeProductionWorkerContainer ??= build(productionWorkerPrisma());
  return g.__findmeContainer ??= build(prisma);
}

/**
 * Production may run on mocks on purpose (the public demo does), but it must say
 * so out loud — "it looked configured" is not an acceptable way to lose a payment.
 */
function warnAboutMocks(e: ReturnType<typeof env>): void {
  if (e.NODE_ENV !== "production") return;
  const mocks: string[] = [];
  if (e.PAYMENT_PROVIDER === "mock") mocks.push("payments are simulated (no money moves)");
  if (e.EMAIL_PROVIDER === "console") mocks.push("email is written to disk, not sent");
  if (e.STORAGE_PROVIDER === "local") mocks.push("assets go to local disk, which a serverless host throws away");
  if (e.GENERATION_PROVIDER === "mock") mocks.push("child sprites come from the procedural mock, not a real generator");
  if (mocks.length === 0) return;
  console.warn(`[container] PRODUCTION IS RUNNING ON MOCKS: ${mocks.join("; ")}.`);
}
