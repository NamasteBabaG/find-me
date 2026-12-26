import { EXPLORERS_OPERATIONAL_RELEASE } from "@/domain/generation/explorers-operational-policy";
import { DETECTIVES_OPERATIONAL_RELEASE, detectivesOperationalQualified } from "@/domain/generation/detectives-operational-policy";
import { SOURCE_BODY_REPAIR_MANIFEST_SHA256 } from "../../../../content/detectives/source-body-repair";
import { JOURNEY_WINDOW_RELEASE, JOURNEY_WINDOW_MANIFEST_SHA256, JOURNEY_WINDOW_BODY_SHA256,
  JOURNEY_FOOTWEAR_RELEASE, JOURNEY_FOOTWEAR_BODY_SHA256, JOURNEY_FOOTWEAR_SHA256,
  JOURNEY_WINDOW_SLEEVE_RELEASE, JOURNEY_WINDOW_SLEEVE_BODY_SHA256 } from '../../../../content/detectives/journey-window-release-v1';
import { promises as dns } from "node:dns";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { currentAdmin } from "@/lib/server/session";
import { callerKey, rateLimit, tooManyRequests } from "@/lib/server/rate-limit";
import { safeEqual } from "@/lib/ids";
import { NextResponse } from "next/server";
import { NEW_QA_WORLD_BUDGET_POLICY, NEW_QA_WORLD_CAP_MICRO_USD, newQaWorldBudgetEnabled } from "@/domain/generation/qa-world-budget-policy";
import { getContainer } from "@/services/container";
import { env } from "@/lib/env";
import { engineLaunched } from "@/lib/engine-env";
import { purchaseTesters } from "@/lib/purchasing";
import { BOARD_JUDGE_VERSION } from "@/infra/generation/board-verdict";
import { FINISH_INDEPENDENT_WORK } from "@/domain/generation/planner/decide";
import { deliverWithProblemsOf } from "@/services/container";
import { visualReviewPolicy } from "@/domain/generation/visual-review-policy";
import { DUAL_VISUAL_REVIEW_V3 } from "@/services/generation/visual-review-release";
import { lowPainterQualified, sunburstPainterConfigured } from "@/services/generation/painter-release";
import { qualityBatchQualified } from "@/services/generation/quality-channel";
import { LEAN_WORLD_CAP_MICRO_USD, leanReleaseQualified } from "@/services/generation/lean-release";
import { newKingdomGenerationPolicy } from "@/services/generation/kingdom-generation-release";
import { WORLD_COST_RULE, WORLD_COST_RULE_ALERT_MICRO_USD, WORLD_COST_RULE_CEILING_MICRO_USD, WORLD_COST_RULE_TARGET_MICRO_USD } from "@/services/generation/world-cost-rule";

/** world-cost-rule/v1: what NEW Explorer and Detective drafts take beside their operational pin (which keeps its own
 * historical four-dollar field). A Kingdom Detectives world takes kingdomGenerationRelease instead. */
const WORLD_COST_RULE_HEALTH = { version: WORLD_COST_RULE, targetMicroUsd: WORLD_COST_RULE_TARGET_MICRO_USD,
  alertAboveMicroUsd: WORLD_COST_RULE_ALERT_MICRO_USD, ceilingMicroUsd: WORLD_COST_RULE_CEILING_MICRO_USD, ceilingOutcome: "hold" } as const;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Can this deployment actually reach the things it needs?
 *
 * Exists because a rotated database password looks exactly like a healthy site
 * until someone tries to buy something: pages render, the database is only
 * touched further in, and Vercel does not apply a changed environment variable
 * until the next deploy. This answers the question in one request.
 *
 * FM-PM-13 S5/A3: in production the public answer is only `ok`, the commit and whether purchasing is open; that is
 * what a release is checked against. The full report (database host, providers, models, quality gates, budget caps)
 * needs the CRON_SECRET bearer or a signed-in admin. On QA the password gate in front of this route already decides
 * who reads it. Callers without the bearer are rate limited before the database is touched.
 */
export async function GET(req: Request) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const started = Date.now();
  const e = env();
  const launched = engineLaunched();
  const bearer = cronBearer(req, e.CRON_SECRET);
  if (!bearer) {
    const limited = rateLimit(callerKey(req, "health"), HEALTH_LIMIT.limit, HEALTH_LIMIT.windowMs);
    if (!limited.ok) return tooManyRequests(limited);
  }
  const full = bearer || e.APP_ENV === "qa" || e.APP_ENV === "development" || await signedInAdmin();
  const commit = process.env.APP_COMMIT ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "local";
  const db = await checkDb();
  const dualConfigured = Boolean(e.OPENAI_API_KEY?.trim() && e.ANTHROPIC_API_KEY?.trim());
  // A LOW painter outside its qualified configuration refuses every new draft, so say so here first.
  const painterUnqualified = e.APP_ENV === "qa" && e.LOCAL_PATCH_PAINTER === "low-v1" && !lowPainterQualified({ appEnv: e.APP_ENV,
    promptRelease: e.LOCAL_PATCH_PROMPT_RELEASE, reviewRelease: e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v3" ? DUAL_VISUAL_REVIEW_V3 : undefined });
  // A batch channel outside its configuration refuses every new draft; without credentials its pinned games stall.
  const batchRequested = e.APP_ENV === "qa" && e.LOCAL_PATCH_QUALITY_CHANNEL === "anthropic-batch-v1";
  const batchQualified = !batchRequested || qualityBatchQualified({ appEnv: e.APP_ENV,
    reviewRelease: e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v3" ? DUAL_VISUAL_REVIEW_V3 : undefined });
  const batchConfigured = !batchRequested || (e.GENERATION_PROVIDER === "openai" && !!e.ANTHROPIC_API_KEY?.trim());
  // local-patch-lean/v1 outside its qualified configuration refuses every new draft; without Sol's background transport
  // a lean world cannot enroll or be judged.
  const leanRequested = (e.APP_ENV === "qa" || launched) && e.LOCAL_PATCH_LEAN === "lean-v1";
  const sunburstRequested = e.APP_ENV === "qa" && e.LOCAL_PATCH_PAINTER === "sunburst-v1";
  const sunburstConfigured = !sunburstRequested || sunburstPainterConfigured({ appEnv: e.APP_ENV,
    promptRelease: e.LOCAL_PATCH_PROMPT_RELEASE, reviewRelease: e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v3" ? DUAL_VISUAL_REVIEW_V3 : undefined,
    leanRelease: leanRequested ? "local-patch-lean/v1" : undefined });
  const leanQualified = !leanRequested || leanReleaseQualified({ appEnv: e.APP_ENV, launch: launched, promptRelease: e.LOCAL_PATCH_PROMPT_RELEASE,
    reviewRelease: e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v3" ? DUAL_VISUAL_REVIEW_V3 : undefined });
  const detectivesNewPolicy = e.STORAGE_PROVIDER === "db" && detectivesOperationalQualified({
    appEnv: e.APP_ENV, launch: launched, promptRelease: e.LOCAL_PATCH_PROMPT_RELEASE,
    identitySource: e.LOCAL_PATCH_IDENTITY_SOURCE,
    reviewRelease: e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v3" ? DUAL_VISUAL_REVIEW_V3 : undefined,
    leanRelease: leanRequested ? "local-patch-lean/v1" : undefined,
  });
  const sleeveWindows = e.DETECTIVES_WINDOW_RELEASE === 'v2';
  const footwearWindows = e.DETECTIVES_WINDOW_RELEASE === 'v3';
  const windowsRequested = footwearWindows || sleeveWindows || e.DETECTIVES_WINDOW_RELEASE === 'v1';
  const windowsEnabled = windowsRequested && detectivesNewPolicy;
  const leanConfigured = !leanRequested || (e.GENERATION_PROVIDER === "openai" && !!e.OPENAI_API_KEY?.trim());
  const kingdomGeneration = detectivesNewPolicy && sunburstRequested && sunburstConfigured && leanConfigured && e.QA_WIZARD_MOCK !== 'on';
  // The production launch is already validated at boot. Keep its public
  // liveness contract while reporting draft qualification to operators.
  const qaLeanOk = e.APP_ENV !== "qa" || leanQualified && leanConfigured;
  const ok = db.ok && !(e.APP_ENV === "qa" && e.LOCAL_PATCH_VISUAL_REVIEW !== "legacy" && !dualConfigured) && !painterUnqualified
    && batchQualified && batchConfigured && qaLeanOk && sunburstConfigured && (!windowsRequested||windowsEnabled);
  // The commit is public anyway (the repository is), and a release is verified against it; the header stays.
  const headers = { "Cache-Control": "no-store", ...(/^[a-f0-9]{40}$/.test(commit) ? { "X-FindMe-Commit": commit } : {}) };
  if (!full) {
    return NextResponse.json({ ok, commit: commit.slice(0, 7),
      ...(e.APP_ENV === "production" && e.PAYMENT_PROVIDER === "payplus" ? { paymentQualification: { purchasing: e.PURCHASING_ENABLED } } : {}) },
    { status: ok ? 200 : 503, headers });
  }
  const body = {
    ok,
    db,
    host: await hostCheck(),
    appEnv: e.APP_ENV,
    // engine-launch/v1: whether this production paints paid worlds. A launch with any gap does not boot at all
    // (env.ts), so "launched" here means qualified. The engine's details stay in the protected report.
    engine: { release: e.ENGINE_RELEASE, launched },
    ...(e.QA_WIZARD_MOCK === "on" ? { wizard: { mode: "mock", providerCharges: false } } : {}),
    providers: { storage: e.STORAGE_PROVIDER, generation: e.GENERATION_PROVIDER, payment: e.PAYMENT_PROVIDER, email: e.EMAIL_PROVIDER, generationEnabled: e.GENERATION_ENABLED === "on" },
    ...(e.APP_ENV === "production" && e.PAYMENT_PROVIDER === "payplus" ? {
      paymentQualification: { environment: e.PAYPLUS_ENVIRONMENT, purchasing: e.PURCHASING_ENABLED,
        testersConfigured: purchaseTesters().length > 0, vat: e.PAYPLUS_VAT, callbackOrigin: new URL(e.APP_URL).origin,
        playerReview: e.LOCAL_PATCH_PLAYER_REVIEW, dailyGenerationCents: e.GENERATION_DAILY_CENTS, launchPriceUntil: e.LAUNCH_PRICE_UNTIL ?? null },
    } : {}),
    patchQuality: e.GENERATION_PATCH_QUALITY ?? e.GENERATION_QUALITY,
    patchRetryQuality: e.GENERATION_PATCH_RETRY_QUALITY ?? null,
    qualityGate: { version: BOARD_JUDGE_VERSION, autoApproveClean: e.QA_AUTO_APPROVE === "true", deliverWithProblems: deliverWithProblemsOf(e.QA_AUTO_APPROVE === "true", e.APP_ENV, e.QA_DELIVER_WITH_PROBLEMS === "true") },
    visualReview: { newGames: e.APP_ENV === "qa" ? e.LOCAL_PATCH_VISUAL_REVIEW : "legacy",
      configured: dualConfigured,
      detectivePlayerArtNewDrafts: {
        spareSetting: e.LOCAL_PATCH_SPARE_SPOTS ?? "off",
        catalog: e.LOCAL_PATCH_SPARE_SPOTS === "v3" ? "board-spares/v3" : "original",
        completion: e.LOCAL_PATCH_SPARE_SPOTS === "v3" ? FINISH_INDEPENDENT_WORK : "first-refused-spare",
        prospectiveOnly: true,
      },
      quality: { model: visualReviewPolicy("scene-quality").model, effort: "high" },
      continuity: { model: visualReviewPolicy("head-continuity").model, effort: "high" },
      explorersNewGames: detectivesNewPolicy ? {version:EXPLORERS_OPERATIONAL_RELEASE,reviewMode:"single-sol-medium/v1",model:"gpt-6.1-sol",effort:"medium",birthReviewMode:"single-sol-low/v1",birthEffort:"low",nativeHeadReturnEvidence:true,initialTier:"flex",oneUsableAssessmentPerImage:true,normalImageAttemptLimit:3,worldCapMicroUsd:4000000,automaticBudgetExtension:false,worldCostRule:WORLD_COST_RULE_HEALTH} : null,
      detectivesNewGames: detectivesNewPolicy ? {version:DETECTIVES_OPERATIONAL_RELEASE,reviewMode:"single-sol-medium/v1",model:"gpt-6.1-sol",effort:"medium",birthReviewMode:"single-sol-low/v1",birthEffort:"low",nativeHeadReturnEvidence:true,initialTier:"flex",oneUsableAssessmentPerImage:true,normalImageAttemptLimit:3,worldCapMicroUsd:4000000,automaticBudgetExtension:false,worldCostRule:WORLD_COST_RULE_HEALTH,
        sourceBodyManifestSha256: windowsEnabled
          ? (footwearWindows ? JOURNEY_FOOTWEAR_BODY_SHA256 : sleeveWindows ? JOURNEY_WINDOW_SLEEVE_BODY_SHA256 : JOURNEY_WINDOW_BODY_SHA256)
          : SOURCE_BODY_REPAIR_MANIFEST_SHA256,
        ...(kingdomGeneration ? { kingdomGenerationRelease: newKingdomGenerationPolicy() } : {}),
        ...(windowsEnabled ? { journeyWindowRelease: {
          version: footwearWindows ? JOURNEY_FOOTWEAR_RELEASE : sleeveWindows ? JOURNEY_WINDOW_SLEEVE_RELEASE : JOURNEY_WINDOW_RELEASE,
          manifestSha256: footwearWindows ? JOURNEY_FOOTWEAR_SHA256 : JOURNEY_WINDOW_MANIFEST_SHA256,
          prospectiveOnly: true, repeatWindowStop: 'repeat-window-stop/v1',
        } } : {}) } : null },
    // Which wording NEW hides and identities receive; stored ones keep their own.
    promptRelease: e.LOCAL_PATCH_PROMPT_RELEASE,
    // The painting quality NEW local-patch drafts are pinned to; existing games keep their own.
    painter: { newGames: e.APP_ENV === "qa" ? e.LOCAL_PATCH_PAINTER ?? "by-version" : "by-version", qualified: !painterUnqualified && sunburstConfigured,
      ...(sunburstRequested ? { model: "gpt-image-2.6-sunburst", quality: "high", complexity: "low", realFindMeQualityMeasured: false } : {}) },
    // Legacy channel configuration; new qualified Detectives use their combined SOL LOW policy; existing games keep their own.
    qualityChannel: { newGames: batchRequested ? "anthropic-batch-v1" : "sync", qualified: batchQualified, configured: batchConfigured },
    // Whether NEW local-patch drafts are pinned lean (local-patch-lean/v1), instead of the painter and channel above.
    lean: { newGames: leanRequested ? "lean-v1" : "off", qualified: leanQualified, configured: leanConfigured,
      ...(leanRequested ? { worldCapMicroUsd: LEAN_WORLD_CAP_MICRO_USD } : {}) },
    worldBudget: { newQaPolicy: newQaWorldBudgetEnabled({ appEnv: e.APP_ENV, storageId: e.STORAGE_PROVIDER ?? "",
      promptRelease: e.LOCAL_PATCH_PROMPT_RELEASE, reviewRelease: e.LOCAL_PATCH_VISUAL_REVIEW === "dual-high-v3" ? DUAL_VISUAL_REVIEW_V3 : undefined })
      ? { version: NEW_QA_WORLD_BUDGET_POLICY, capMicroUsd: NEW_QA_WORLD_CAP_MICRO_USD } : null, historicalDefaultCapMicroUsd: 5_000_000 },
    // CLI deploys carry no git sha; APP_COMMIT is set at deploy time so what is
    // checked can be shown to be what is deployed.
    commit: commit.slice(0, 7),
    tookMs: Date.now() - started,
  };
  return NextResponse.json(body, { status: ok ? 200 : 503, headers });
}

/** Anyone may ask whether the site is up; a burst of them must not become a burst of database round trips. */
const HEALTH_LIMIT = { limit: 30, windowMs: 60_000 } as const;

function cronBearer(req: Request, secret: string | undefined): boolean {
  const header = req.headers.get("authorization");
  return Boolean(secret?.trim() && header && safeEqual(`Bearer ${secret}`, header));
}

/** Only consulted in production without the bearer. A broken session lookup means "not an admin", never a 500. */
async function signedInAdmin(): Promise<boolean> {
  try {
    return Boolean(await currentAdmin());
  } catch {
    return false;
  }
}

async function checkDb(): Promise<{ ok: boolean; code?: string; error?: string }> {
  try {
    // The cheapest query that proves a real round trip, and reads nobody's data.
    await getContainer().db.$queryRaw`select 1`;
    return { ok: true };
  } catch (err) {
    // Prisma's code is the useful half and leaks nothing: P1000 is a rejected
    // password, P1001 is a server it cannot reach. Scrubbing the message can
    // leave it empty, which is the least helpful thing to say at the one moment
    // anyone reads this.
    const code = typeof (err as { code?: unknown })?.code === "string" ? ((err as { code: string }).code) : undefined;
    const name = err instanceof Error ? err.name : "Error";
    return { ok: false, code: code ?? name, error: scrub(err) || meaningOf(code) };
  }
}

/**
 * Where DATABASE_URL points, and whether that can be reached over IPv4.
 *
 * The classic failure on this stack is not a bad password: Supabase's direct
 * host is IPv6-only and a serverless function egresses IPv4, so the same URL
 * works from a laptop and never from production. Reporting which addresses
 * resolve tells those two apart at a glance.
 *
 * The pooler hostname is a shared regional endpoint and names nobody, so it is
 * safe to print. The direct host carries the project ref, so it is not.
 */
async function hostCheck(): Promise<{ host: string; port: string; ipv4: number; ipv6: number; error?: string }> {
  let host = "";
  let port = "";
  try {
    const u = new URL(process.env.DATABASE_URL ?? "");
    host = u.hostname;
    port = u.port;
  } catch {
    return { host: "<unparseable>", port: "", ipv4: 0, ipv6: 0, error: "DATABASE_URL is not a URL" };
  }
  const shown = /\.pooler\.supabase\.com$/i.test(host) ? host : "<direct host>";
  try {
    const [v4, v6] = await Promise.all([dns.resolve4(host).catch(() => []), dns.resolve6(host).catch(() => [])]);
    return { host: shown, port, ipv4: v4.length, ipv6: v6.length, ...(v4.length === 0 && v6.length === 0 ? { error: "this hostname does not resolve" } : {}) };
  } catch (err) {
    return { host: shown, port, ipv4: 0, ipv6: 0, error: err instanceof Error ? err.message.slice(0, 80) : "lookup failed" };
  }
}

function meaningOf(code: string | undefined): string {
  if (code === "P1000") return "the database rejected the credentials in DATABASE_URL";
  if (code === "P1001") return "the database host cannot be reached from here";
  if (code === "P1002") return "the database host timed out";
  return "no detail available";
}

/**
 * A database error carries the connection string often enough that printing it
 * on a public endpoint would undo the rotation this route exists to verify.
 */
function scrub(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Prisma's messages open with a blank line and an "Invalid invocation" banner,
  // so taking line zero returned an empty string — which is this route's whole
  // purpose going missing at the one moment anyone reads it.
  const line =
    raw
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !/^invalid `?prisma/i.test(l))
      .join(" ") || raw.trim();
  return line
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "<url>")
    .replace(/\b[\w.-]+\.(?:supabase\.co|pooler\.supabase\.com)\b/gi, "<host>")
    .slice(0, 200);
}
