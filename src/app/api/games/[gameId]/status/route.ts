import { canManageGameCreation, draftBelongsTo } from "@/domain/game/access";
import { NextResponse } from "next/server";
import { qaAccessDenied } from "@/lib/server/qa-access";
import { getContainer } from "@/services/container";
import { creationStep, isPlayable } from "@/domain/order-state";
import { creationProgress, type CreationSignals } from "@/domain/creation-progress";
import { isPlannerDelayed } from "@/domain/generation-health";
import { LOCAL_PATCH_EVIDENCE_RETRY_WAIT, LOCAL_PATCH_IMAGE_REPLACEMENT_WAIT, LOCAL_PATCH_NEEDS_RELEASE, LOCAL_PATCH_QUALITY_FAILED,
  LOCAL_PATCH_RECOVERY_BUDGET_WAIT, LOCAL_PATCH_RECOVERY_EXHAUSTED, LOCAL_PATCH_STYLE } from "@/services/generation/local-patch-world";
import { isLocalPatchAdvisoryVersion } from "@/domain/scene/local-patch-catalog";
import { selfRepairEnabled } from "@/domain/scene/local-patch-self-repair";
import { statusOf } from "@/services/game-status";
import { RESUMABLE_STATUSES } from "@/services/generation/pipeline";
import { ensurePlayerLink } from "@/services/share-link.service";
import { backgroundWorkForGames } from "@/services/jobs-heartbeat.service";
import { STUCK_AFTER_MS } from "@/services/payment-stuck-charge.service";
import { signedAssetUrl } from "@/services/asset.service";
import { FIXED_WORLD_STYLE_VERSION, isFixedWorldStyle, readFixedWorldStage, fixedWorldConfigSha256 } from "@/services/generation/fixed-world-stage-record";
import { findScene } from "../../../../../../content/scenes";
import { currentUser, draftTokenFromCookie, isAdminEmail } from "@/lib/server/session";
import { pick } from "@/i18n";
import { BOARD_WIZARD_STYLE, readBoardWizard, readBoardWizardBudgetAuthority } from "@/services/generation/board-conditioned-wizard";
import { characterNeedsApproval, identityApprovedForDisplay } from "@/services/generation/board-wizard-identity-gate";
import { env } from "@/lib/env";
import { payPlusFrameEnabled } from "@/lib/payplus-frame";
import { engineEnvironment } from "@/lib/engine-env";
import { auditWorldBudget } from "@/services/generation/world-budget";
import { applyBoardWizardBudgetCap } from "@/services/generation/board-wizard-budget";
import { identityRevisionPending, identityRevisionHeldOf } from "@/services/generation/identity-source-revision-state";
import { openAdmittedInterruptions } from "@/services/generation/subject-upgrade";
import { readLocalPatchExtraAttemptPlan } from "@/services/generation/local-patch-extra-attempt";
import { qaFiveCompletionStatus } from "@/services/generation/qa-five-dollar-completion";
import { qaSunburstTailCompletionStatus } from "@/services/generation/qa-sunburst-tail-completion";

export const runtime = "nodejs";

const PAINTED = new Set(["GENERATED", "APPROVED"]);
const checkoutHeaders = { "Cache-Control": "private, no-store" };

/** Read the exact checkout without running the preparation, asset or delivery logic. */
async function checkoutPaymentState(gameId: string, orderId: string) {
  const missing = () => NextResponse.json({ error: "not found" }, { status: 404, headers: checkoutHeaders });
  if (!payPlusFrameEnabled() || !/^[\w-]{1,160}$/.test(orderId)) return missing();
  const c = getContainer();
  const [order, user, token] = await Promise.all([
    c.db.order.findFirst({ where: { id: orderId, gameId, provider: "payplus", game: { deletedAt: null } },
      select: { paymentStatus: true, paidAt: true, userId: true, game: { select: { ownerId: true, draftToken: true } } } }),
    currentUser(),
    draftTokenFromCookie(),
  ]);
  if (!order || order.game.ownerId !== order.userId || !draftBelongsTo(order.game, token, user?.id ?? null)) return missing();
  return NextResponse.json({ paid: order.paymentStatus === "PAID" && order.paidAt !== null }, { headers: checkoutHeaders });
}

/**
 * Polled by /creating. Visible to the draft owner (cookie), the account owner, or an admin.
 *
 * Carries the pipeline's own bookkeeping — the character, the count of painted
 * hiding spots, the board being painted now — so the page can show a real
 * percentage instead of a spinner that moves three times in twenty minutes.
 * The avatar is a GAME asset (the illustrated sticker, never the photograph),
 * so a signed URL for it is safe to hand out.
 */
export async function GET(req: Request, ctx: { params: Promise<{ gameId: string }> }) {
  const denied = await qaAccessDenied(req);
  if (denied) return denied;
  const { gameId } = await ctx.params;
  const checkoutOrder = new URL(req.url).searchParams.get("checkout");
  if (checkoutOrder !== null) return checkoutPaymentState(gameId, checkoutOrder);
  const c = getContainer();
  const [game, user, draftToken] = await Promise.all([
    c.db.game.findUnique({
      where: { id: gameId },
      include: { childProfile: { select: { avatarAssetId: true, identityAssetId: true, originalPhotoAssetId: true, ageYears: true } }, scenes: { orderBy: { orderIndex: "asc" }, include: { targets: { select: { status: true } } } } },
    }),
    currentUser(),
    draftTokenFromCookie(),
  ]);
  if (!game) return NextResponse.json({ error: "not found" }, { status: 404 });
  const allowed = canManageGameCreation(game, draftToken, user?.id ?? null, isAdminEmail(user?.email));
  if (!allowed) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const status = statusOf(game);
  const step = creationStep(status);
  const locale = game.locale === "he" ? "he" : "en";

  // The character: the sticker cut from the identity sheet. A stale id (a
  // purged asset after a new photo) must not put a broken picture on the page.
  //
  // READY says the file is saved. It does not say the drawing was approved, and
  // the two were being treated as one: the character appeared the moment its
  // asset landed - before the style review had run - and stayed on the page
  // after a review that refused it. The first character a parent sees is meant
  // to be their child already drawn in the language of the boards, so an
  // unreviewed one is a result nobody has stood behind yet.
  //
  // The question is whether there is a DRAWING to approve, not which engine the
  // game will eventually route to. Keying this on the board-wizard style skipped
  // the entire window it exists for: the style is only set by a successful
  // enrolment, which happens after the identity is approved, so a character that
  // was pending review - or had just been refused - was still `collage-v1` and
  // sailed straight past the gate.
  const avatarId = game.childProfile?.avatarAssetId ?? null;
  const avatar = avatarId ? await c.db.asset.findUnique({ where: { id: avatarId }, select: { status: true } }) : null;
  const reviewed = game.styleVersion === LOCAL_PATCH_STYLE || characterNeedsApproval(game.childProfile)
    ? !!game.childProfile && await identityApprovedForDisplay(c, game.childProfile,
      game.styleVersion === LOCAL_PATCH_STYLE && game.scenes.length === 9 && game.scenes.every(scene => scene.sceneVersion === game.scenes[0]?.sceneVersion)
        ? game.scenes[0]?.sceneVersion : undefined)
    : true;
  const characterReady = avatar?.status === "READY" && reviewed;
  const avatarUrl = characterReady && avatarId ? signedAssetUrl(c, avatarId) : null;

  // Hiding spots: the catalog says how many there are, the rows say how many landed.
  let spotsTotal = 0;
  let spotsDone = 0;
  let place: { slug: string; name: string } | null = null;
  for (const gs of game.scenes) {
    const def = findScene(gs.sceneSlug, gs.sceneVersion);
    const total = def?.targets.length ?? 0;
    const done = gs.targets.filter((t) => PAINTED.has(t.status)).length;
    spotsTotal += total;
    spotsDone += Math.min(done, total);
    if (!place && def && done < total) place = { slug: def.slug, name: pick(def.name, locale) };
  }

  const boardWizard = game.styleVersion === BOARD_WIZARD_STYLE;
  const loadStatusJob = () => c.db.generationJob.findUnique({ where: { id: `job_${gameId}` },
    select: { gameId: true, status: true, stepsJson: true, currentStep: true, noProgressClaims: true, nextEligibleAt: true } });
  let statusJobRead: ReturnType<typeof loadStatusJob> | undefined;
  const readStatusJob = () => statusJobRead ??= loadStatusJob();
  let qaPreviewUrl: string | null = null;
  let qaBoards: { boardId: string; name: string; state: string; attempts: number; slots: { slotId: string; state: string; reason: string | null }[] }[] | null = null;
  let qaCost: { spentCents: number; reservedCents: number; capCents: number; held: boolean } | null = null;
  let localPatchBudgetHeld = false;
  let localPatchLedgerUnavailable = false;
  let localPatchRecoveryCheckAllowed = false;
  // The hold and recovery signals belong to the engine (QA or the launched engine, engine-launch/v1); the cost
  // panel stays QA's, so a parent in production never sees the world's dollars.
  if (game.styleVersion === LOCAL_PATCH_STYLE && engineEnvironment()) {
    try {
      const worldId = `${gameId}:board-wizard`;
      const ledger = await c.db.worldBudgetLedger.findUnique({ where: { worldId } }).catch(error => {
        localPatchLedgerUnavailable = true;
        throw error;
      });
      const snapshot = ledger ? JSON.parse(ledger.snapshotJson) : { worldId, requests: [] };
      if (snapshot.worldId !== worldId) throw new Error("Wrong local-patch budget world");
      // This ledger already includes identity, painting and judging. Adding
      // asset costs here would count the same image purchase a second time.
      // Use the engine's shared authority reader, including a recorded Detective
      // completion grant. A copied policy chain can falsely hold active work.
      const extension = await readBoardWizardBudgetAuthority(c, worldId);
      const ledgerCap = extension?.capMicroUsd === 4_000_000 ? undefined : extension?.capMicroUsd;
      const audit = applyBoardWizardBudgetCap(auditWorldBudget(snapshot, ledgerCap), extension?.capMicroUsd);
      if (env().APP_ENV === "qa") qaCost = { spentCents: audit.settledMicroUsd / 10_000, reservedCents: audit.reservedMicroUsd / 10_000,
        capCents: audit.capMicroUsd / 10_000, held: audit.held };
      localPatchBudgetHeld = audit.held;
      localPatchRecoveryCheckAllowed = audit.held && audit.overCapMicroUsd === 0
        && audit.conflictRequestKeys.length === 0 && audit.overrunRequestKeys.length === 0;
    } catch {
      // An unreadable account is not permission to keep asking for purchases.
      // Do not fabricate a zero cost for malformed or unavailable evidence.
      localPatchBudgetHeld = true;
    }
  }
  // The owner/admin may see a recorded explicit five-dollar completion. The
  // birth ceiling stays four dollars; qaCost above already uses the verified
  // resolver, so an active grant shows its real five-dollar ceiling there.
  let qaCompletionAuthority: { kind: "explicit-five-dollar-completion"; birthCapCents: number; capCents: number; status: "active" | "withdrawn" | "invalid" } | null = null;
  if (game.styleVersion === LOCAL_PATCH_STYLE && env().APP_ENV === "qa" && user && (user.id === game.ownerId || isAdminEmail(user.email))) {
    try {
      const five = await qaFiveCompletionStatus(c, gameId) ?? await qaSunburstTailCompletionStatus(c, gameId);
      if (five) qaCompletionAuthority = { kind: "explicit-five-dollar-completion", birthCapCents: five.baseCapMicroUsd / 10_000, capCents: five.capMicroUsd / 10_000, status: five.status };
    } catch { qaCompletionAuthority = { kind: "explicit-five-dollar-completion", birthCapCents: 400, capCents: 500, status: "invalid" }; }
  }
  let boardWizardPending = false;
  let boardWizardState: CreationSignals["boardWizardState"] = boardWizard ? "unavailable" : undefined;
  let fixedAssemblyReady: boolean | undefined = boardWizard ? false : undefined;
  if (boardWizard) { spotsTotal = 27; spotsDone = 0; place = null; }
  if (boardWizard && env().APP_ENV === "qa") {
    const job = await readStatusJob();
    if (job) {
      try {
        const record = readBoardWizard(job.stepsJson);
        qaBoards = record.boards.map(b => ({ boardId: b.boardId, name: pick(findScene(b.boardId)?.name ?? { he: b.boardId, en: b.boardId }, locale), state: b.state, attempts: b.attempts,
          slots: record.catalog.boards.find(c => c.boardId === b.boardId)!.slots.map(slot => { const visual = b.visual.find(v => v.slotId === slot.slot.id); return { slotId: slot.slot.id, state: visual?.state ?? b.state, reason: visual?.reason ?? b.reason }; }) }));
        const ledger = await c.db.worldBudgetLedger.findUnique({ where: { worldId: `${gameId}:board-wizard` } });
        if (ledger) { const audit = auditWorldBudget(JSON.parse(ledger.snapshotJson)); qaCost = { spentCents: audit.settledMicroUsd / 10_000, reservedCents: audit.reservedMicroUsd / 10_000, capCents: record.capMicroUsd / 10_000, held: audit.held }; }
        spotsTotal = record.catalog.boards.reduce((total, board) => total + board.slots.length, 0);
        spotsDone = record.boards.filter(b => b.state === "geometry-ok")
          .reduce((total, board) => total + record.catalog.boards.find(c => c.boardId === board.boardId)!.slots.length, 0);
        boardWizardPending = record.state === "running" && !qaCost?.held && RESUMABLE_STATUSES.includes(status);
        boardWizardState = record.state === "running" && !boardWizardPending ? "held" : record.state;
        // DONE is a completed queue slice, not a completed game. Require the
        // actual full assembly before advancing the progress milestones.
        fixedAssemblyReady = spotsTotal > 0 && spotsDone === spotsTotal && !!game.configJson && job.status === "DONE" && !game.deletedAt;
        const nextBoard = record.boards.find(b => b.state === "pending") ?? record.boards.find(b => b.visual.some(v => v.state === "pending"));
        const nextDefinition = nextBoard ? findScene(nextBoard.boardId) : null;
        place = boardWizardPending && nextDefinition ? { slug: nextDefinition.slug, name: pick(nextDefinition.name, locale) } : null;
        if (["review-required", "held"].includes(record.state) && fixedAssemblyReady && (user?.id === game.ownerId || isAdminEmail(user?.email))) qaPreviewUrl = `/qa-review/${gameId}`;
      } catch { /* A corrupt capsule is not progress or a playable preview. */ }
    }
  }
  const fixed = isFixedWorldStyle(game.styleVersion);
  if (fixed && !boardWizard) {
    fixedAssemblyReady = false;
    const job = await readStatusJob();
    try {
      const proof = job && job.gameId === gameId && job.status === "DONE" ? readFixedWorldStage(job.stepsJson) : null;
      fixedAssemblyReady = !!(game.styleVersion === FIXED_WORLD_STYLE_VERSION && !game.deletedAt && proof?.state === "staged" &&
        proof.gameId === game.id && proof.ownerId === game.ownerId && proof.childProfileId === game.childProfileId &&
        game.configJson && fixedWorldConfigSha256(JSON.parse(game.configJson)) === proof.configSha256);
    } catch { /* Missing or corrupt private proof must never announce a ready game. */ }
  }
  // Identity review can stop BEFORE enrollment changes styleVersion. Only the
  // explicit lifecycle marker reclassifies that legacy-looking manual review;
  // an ordinary legacy MANUAL_REVIEW retains its existing progress semantics.
  if (!fixed && (env().APP_ENV === "qa" || game.styleVersion === LOCAL_PATCH_STYLE && engineEnvironment()) && status === "MANUAL_REVIEW") {
    const job = await readStatusJob();
    try {
      const marker = (JSON.parse(job?.stepsJson ?? "{}") as { boardWizardIdentity?: { version?: unknown; state?: unknown; reason?: unknown } } | null)?.boardWizardIdentity;
      if (job?.gameId === gameId && job.status === "DONE" && marker?.version === "board-wizard-identity-lifecycle/v1" && marker.state === "held"
        && ["unresolved-identity", "identity-enrollment-failed", "identity-style-review-required", "identity-attempt-limit", "identity-new-photo-needed"].includes(String(marker.reason))) {
        boardWizardState = "held"; fixedAssemblyReady = false;
        spotsDone = 0; spotsTotal = 27; place = null;
      }
    } catch { /* Malformed/unrelated legacy metadata is not an identity hold marker. */ }
  }
  // A world parked for a person is not a world in progress. The tick already
  // refuses it; this is the half the PARENT sees, and without it the screen goes
  // on saying the game is being made and goes on asking for another slice.
  const referenceRepair = game.styleVersion === LOCAL_PATCH_STYLE && await identityRevisionPending(c.db, gameId)
    ? await identityRevisionHeldOf(c.db, gameId) ? "held" as const : "active" as const : undefined;
  if (referenceRepair) { spotsDone = 0; place = null; } // Prior canonical approvals are not progress on the replacement.
  const localPatchJob = game.styleVersion === LOCAL_PATCH_STYLE ? await readStatusJob() : undefined;
  const plannerDelayed = isPlannerDelayed(status, localPatchJob);
  const parkedStep = localPatchJob?.currentStep;
  const parked = parkedStep === LOCAL_PATCH_NEEDS_RELEASE || parkedStep === LOCAL_PATCH_RECOVERY_EXHAUSTED;
  const activeLocalJob = localPatchJob?.status === "QUEUED" || localPatchJob?.status === "RUNNING";
  const coolingDown = (localPatchJob?.nextEligibleAt?.getTime() ?? 0) > Date.now();
  const imageWait = activeLocalJob && parkedStep === LOCAL_PATCH_IMAGE_REPLACEMENT_WAIT && localPatchRecoveryCheckAllowed;
  const activeRetry = activeLocalJob && (parkedStep === LOCAL_PATCH_EVIDENCE_RETRY_WAIT
    || parkedStep === LOCAL_PATCH_RECOVERY_BUDGET_WAIT || parkedStep === LOCAL_PATCH_IMAGE_REPLACEMENT_WAIT
    || (localPatchJob.noProgressClaims ?? 0) > 0 || localPatchLedgerUnavailable);
  const qualityFailed = game.styleVersion === LOCAL_PATCH_STYLE
    && !(game.scenes.length === 9 && game.scenes.every(scene => selfRepairEnabled(scene.sceneVersion)))
    && (await readStatusJob())?.currentStep === LOCAL_PATCH_QUALITY_FAILED;
  // A held account may be waiting for the same bounded automatic continuation
  // the worker will perform next. Read that worker's admission proof; a queued
  // job alone, an unclassified unknown, or spare money never grants recovery.
  // This is progress only: reservations, full unknowns and publication gates stay unchanged.
  let automaticReviewRecovery = false;
  if (!referenceRepair && !parked && !qualityFailed && localPatchRecoveryCheckAllowed
    && parkedStep === "local-patch" && activeLocalJob) {
    try {
      if (!await readLocalPatchExtraAttemptPlan(c, gameId)) {
        const open = await openAdmittedInterruptions(c, gameId);
        automaticReviewRecovery = open !== "blocked" && open.size > 0;
      }
    } catch { /* Unreadable recovery evidence remains held. */ }
  }
  const progress = creationProgress({ status, characterReady, spotsDone, spotsTotal, fixedAssemblyReady, boardWizardState, plannerDelayed,
    ...(parked || localPatchBudgetHeld && !(automaticReviewRecovery || imageWait || activeLocalJob && localPatchLedgerUnavailable)
      ? { operatorHold: true } : {}), ...(referenceRepair ? { referenceRepair } : {}) });
  if ((automaticReviewRecovery || activeRetry || coolingDown) && progress.state === "working") progress.state = "retrying";
  // GENERATION_FAILED normally means an automatic retry; this exact durable
  // marker is a terminal quality exception only for historical engines. The
  // current collection resumes automatically, including before its first tick.
  if (qualityFailed && !localPatchBudgetHeld) {
    progress.state = "failed"; progress.failed = true; progress.current = null; progress.done = false;
  }
  const playUrl = isPlayable(status) && progress.done ? (await ensurePlayerLink(c, gameId)).url : null;
  const backgroundWork = !progress.done && progress.state !== "delayed" && (await backgroundWorkForGames(c.db, [gameId])).has(gameId);
  // payment-stuck/v1 (Keren, 2026-12-08): after 15 minutes unconfirmed, the parent is told not to pay again. Same
  // threshold as the cron's first question to PayPlus, so the page says it about when the team is told.
  const paymentCheck = status === "CHECKOUT_PENDING" && !!await c.db.order.findFirst({ where: { gameId, paymentStatus: "PENDING", paidAt: null,
    refundedAt: null, checkoutUrl: { not: null }, createdAt: { lte: new Date(Date.now() - STUCK_AFTER_MS) } }, orderBy: { createdAt: "desc" }, select: { id: true } });
  return NextResponse.json(
    {
      status,
      automaticPublication: game.styleVersion === LOCAL_PATCH_STYLE && game.scenes.length === 9
        && isLocalPatchAdvisoryVersion(game.scenes[0]?.sceneVersion) && game.scenes.every(scene => scene.sceneVersion === game.scenes[0]?.sceneVersion),
      ...step,
      ...(fixedAssemblyReady === false ? { step: characterReady ? 2 : 1 } : {}),
      ...progress,
      playUrl,
      backgroundWork,
      paymentCheck,
      qaPreviewUrl,
      qaBoards,
      qaCost,
      qaCompletionAuthority,
      awaitingQa: progress.state === "awaiting_review" || progress.state === "held" ||
        progress.state === "delayed" && parkedStep === LOCAL_PATCH_RECOVERY_EXHAUSTED,
      pending: qualityFailed || progress.state === "held" || progress.state === "delayed" || coolingDown ? false
        : boardWizard ? boardWizardPending : !fixed && RESUMABLE_STATUSES.includes(status),
      // "Ready" and "sent" are different facts: DELIVERED means a real recipient
      // got the mail. On a box whose mail provider is the console, nothing was.
      delivered: status === "DELIVERED" && progress.done,
      mailSimulated: c.email.id === "console",
      newPhotoUrl: progress.state === "needs_new_photo" ? `/creating/${gameId}/photo` : null,
      characterReady,
      avatarUrl,
      spotsDone,
      spotsTotal,
      place: progress.current === "hiding" ? place : null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
