"use client";

import { useEffect, useRef, useState } from "react";
import { PaymentWaitArt } from "./PaymentWaitArt";
import Link from "next/link";
import { LinkButton } from "@/ui/Button";
import { Notice } from "@/ui/primitives";
import { useI18n } from "@/i18n/client";
import { CREATION_MILESTONES, type CreationMilestone, type CreationState, type MilestoneState } from "@/domain/creation-progress";
import { isAfterPayment, isGameStatus } from "@/domain/order-state";
import { startSerialPoll } from "@/lib/serial-poll";
import { Icon } from "@/ui/Icon";
import { ShareGame } from "@/ui/ShareGame";

interface Status {
  status: string;
  automaticPublication?: boolean;
  /** True while generation still has work to do — the page then nudges it along. */
  pending?: boolean;
  done: boolean;
  failed: boolean;
  state: CreationState;
  playUrl: string | null;
  /** The scheduled tick is really running, so the world goes on with this page closed. Absent or false: say to keep it open. */
  backgroundWork?: boolean;
  qaPreviewUrl?: string | null;
  qaBoards?: { boardId: string; name: string; state: string; attempts: number; slots: { slotId: string; state: string; reason: string | null }[] }[] | null;
  qaCost?: { spentCents: number; reservedCents: number; capCents: number; held: boolean } | null;
  awaitingQa: boolean;
  /** A real recipient got the mail. "Ready" alone means the link works, nothing more. */
  delivered: boolean;
  /** The box's mail provider only logs — nothing reaches an inbox here. */
  mailSimulated: boolean;
  /** Where to upload a different photo, when the state asks for one. */
  newPhotoUrl: string | null;
  percent: number;
  milestones: Record<CreationMilestone, MilestoneState>;
  current: CreationMilestone | null;
  characterReady: boolean;
  /** The illustrated sticker — a GAME asset, never the photograph. */
  avatarUrl: string | null;
  spotsDone: number;
  spotsTotal: number;
  /** The board being painted right now. */
  place: { slug: string; name: string } | null;
}

/** How many polls may fail in a row before the page says so. */
const QUIET_FAILURES = 3;
/** After this the wait screen offers help with the existing checkout. */
const CONFIRMING_MS = 45_000;

/**
 * The wait, as a small game of its own.
 *
 * A parent has just paid and is now looking at the one screen in the product
 * that takes minutes. Everything here is drawn from the pipeline's own facts:
 * the character appears the moment it exists, the bar moves with every hiding
 * spot painted, and the line under the sticker names the board being painted.
 * Nothing is timed, so nothing can lie.
 *
 * Every state the backend can be in has a sentence and, where the parent can
 * do something, a button: a snag being retried, a person checking, a new photo
 * needed, a dead end. And when the page itself cannot reach the server it says
 * that, with the time of the last update, instead of showing a stale screen.
 */
export function CreatingStatus({ gameId, childName, isAdmin }: { gameId: string; childName: string; isAdmin: boolean }) {
  const { t, tf, locale } = useI18n();
  const cr = t.create.creating;
  const [s, setS] = useState<Status | null>(null);
  const [failures, setFailures] = useState(0);
  /** The QA gate's sign-in (a fixed 24 hours) ran out under an open page. */
  const [signedOut, setSignedOut] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [resend, setResend] = useState<"idle" | "busy" | "sent" | "simulated" | "wait" | "error">("idle");
  const [slowPayment, setSlowPayment] = useState(false);
  const observationRequestedFor = useRef<string | null>(null);
  const pendingPayment = s?.status === "CHECKOUT_PENDING";
  useEffect(() => {
    if (!pendingPayment) return;
    setSlowPayment(false);
    const timer = setTimeout(() => setSlowPayment(true), CONFIRMING_MS);
    return () => clearTimeout(timer);
  }, [gameId, pendingPayment]);

  useEffect(() => {
    let alive = true;
    let working = false;
    const polling = startSerialPoll({
      poll: async (signal) => {
        const res = await fetch(`/api/games/${gameId}/status`, { cache: "no-store", signal });
        if (!res.ok) {
          // On QA the gate answers every API call 401 once its sign-in has run out. The page cannot
          // reconnect by itself, and on QA the game waits for this page, so say what to do at once.
          // Polling goes on: a sign-in in another tab brings the page straight back.
          if (res.status === 401) {
            const body = (await res.json().catch(() => null)) as { code?: string } | null;
            if (alive && body?.code === "QA_ACCESS_REQUIRED") setSignedOut(true);
          }
          throw new Error(`status ${res.status}`);
        }
        const status = (await res.json()) as Status;
        if (!alive || signal.aborted) return false;
        setS(status);
        setSignedOut(false);
        setFailures(0);
        setUpdatedAt(new Date());
        // Generating a game takes minutes, more than a serverless request lives.
        // While this page is open it is the clock: each nudge does another slice
        // of the work. A cron does the same for a parent who closed the tab, and
        // both are safe to run at once (every step is idempotent).
        const paused = status.state === "held" || status.state === "delayed";
        if (status.pending && !paused && !working) {
          working = true;
          // A generation slice can take minutes. Keep status reads responsive,
          // while allowing only one nudge from this mounted component at a time.
          void fetch(`/api/jobs/tick?gameId=${gameId}`, { method: "POST", cache: "no-store" })
            .catch(() => { /* The next status read is the source of truth. */ })
            .finally(() => { working = false; });
        }
        const keepPolling = !status.done && !status.failed;
        if (keepPolling && !paused && observationRequestedFor.current !== gameId
          && (status.status === "CHECKOUT_PENDING" || (isGameStatus(status.status) && isAfterPayment(status.status)))) {
          observationRequestedFor.current = gameId;
          void fetch(`/api/games/${gameId}/payment-check`, { method: "POST", cache: "no-store", keepalive: true })
            .catch(() => { /* Status and help never depend on this diagnostic. */ });
        }
        return keepPolling;
      },
      onError: () => { if (alive) setFailures((n) => n + 1); },
    });
    // A phone that went to sleep, a tab that was switched away from: the moment
    // it is looked at again the page catches up instead of waiting out the interval.
    const onVisible = () => {
      if (document.visibilityState === "visible") polling.refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      polling.stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [gameId]);

  const offline = signedOut || failures >= QUIET_FAILURES;
  const reconnecting = signedOut ? (
    <Notice kind="warn">
      {cr.qaSignedOut}{" "}
      <a className="fm-btn fm-btn--secondary fm-btn--sm" href={`/qa-access?${new URLSearchParams({ next: `/creating/${gameId}` })}`}>{cr.qaSignIn}</a>
    </Notice>
  ) : offline ? (
    <Notice kind="warn">
      {tf(cr.reconnecting, { time: updatedAt ? updatedAt.toLocaleTimeString(locale === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" }) : "—" })}{" "}
      <LinkButton href="/library" variant="ghost" size="sm">{cr.backToLibrary}</LinkButton>
    </Notice>
  ) : null;

  const showPaymentHelp = pendingPayment && slowPayment;
  const paymentHelp = (
    <div key="payment-help" role="status" className={showPaymentHelp ? "fm-notice fm-notice--info" : "visually-hidden"}>
      {showPaymentHelp ? <>
        {cr.paymentCheck}{" "}
        <LinkButton href={`/support?order=${encodeURIComponent(gameId)}`} variant="ghost" size="sm">{cr.paymentCheckWrite}</LinkButton>
      </> : null}
    </div>
  );

  if (!s) return (
    <div className="fm-stack fm-stack--3 cp">
      <div className="create__head"><h1 className="create__title">{tf(cr.title, { name: childName })}</h1></div>
      {offline ? reconnecting : <div className="fm-card cp__card cp__card--loading" aria-busy><span className="fm-skeleton" /><span className="fm-skeleton" /><span className="fm-skeleton" /></div>}
      {paymentHelp}
    </div>
  );

  const labels: Record<CreationMilestone, string> = {
    photo: cr.milestones.photo,
    character: tf(cr.milestones.character, { name: childName }),
    hiding: tf(cr.milestones.hiding, { name: childName }),
    assemble: cr.milestones.assemble,
    check: s.automaticPublication ? cr.automaticCheck : cr.milestones.check,
  };
  /**
   * payment-step/v1 (Guy, 2026-12-11): confirming the payment is the first step of making the world, not a
   * screen of its own. The list is the same before and after payment; only the first step changes state.
   */
  const steps = (payment: MilestoneState) => (
    <ol className="cp__steps">
      <li className={`cp__step cp__step--${payment}`} aria-current={payment === "active" ? "step" : undefined}>
        <span className="cp__dot" aria-hidden>
          {payment === "done" ? <Icon name="check" strokeWidth={3} /> : payment === "active" ? <span className="fm-spinner" /> : 1}
        </span>
        <span className="cp__label" aria-live="polite">{payment === "done" ? cr.paymentStepDone : cr.paymentStep}</span>
      </li>
      {CREATION_MILESTONES.map((m, i) => {
        // Before payment no creation step has begun, whatever the server derived.
        const state: MilestoneState = payment === "done" ? s.milestones[m] : "todo";
        return (
          <li key={m} className={`cp__step cp__step--${state}`} aria-current={state === "active" ? "step" : undefined}>
            <span className="cp__dot" aria-hidden>
              {state === "done" ? <Icon name="check" strokeWidth={3} /> : state === "active" ? <span className="fm-spinner" /> : i + 2}
            </span>
            <span className="cp__label">
              {labels[m]}
              {m === "hiding" && s.spotsTotal > 0 && (state !== "todo" || s.state === "held") ? <span className="cp__count">{tf(cr.spotsCount, { done: s.spotsDone, total: s.spotsTotal })}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );

  if (s.status === "PACKAGE_SELECTED" || s.status === "PAYMENT_FAILED") {
    return (
      <div className="fm-stack fm-stack--3">
        <h1 className="create__title">{s.status === "PAYMENT_FAILED" ? cr.paymentFailed : tf(cr.title, { name: childName })}</h1>
        <LinkButton href="/checkout" variant="secondary">{cr.backToCheckout}</LinkButton>
      </div>
    );
  }

  if (s.state === "failed") {
    return (
      <div className="fm-stack fm-stack--3"><h1 className="create__title">{cr.failed}</h1>
        <Notice kind="danger"><Link href="/library">{cr.backToLibrary}</Link> {isAdmin ? <Link href={`/admin/orders/${gameId}`}>{cr.adminLink}</Link> : null}</Notice>
      </div>
    );
  }

  const paymentConfirmed = isGameStatus(s.status) && s.status !== "REFUNDED" && isAfterPayment(s.status);
  if (!pendingPayment && !paymentConfirmed) {
    return (
      <div className="fm-stack fm-stack--3 cp">
        <h1 className="create__title">{tf(cr.title, { name: childName })}</h1>
        {reconnecting}
        {steps("todo")}
      </div>
    );
  }

  const sendAgain = async () => {
    setResend("busy");
    try {
      const res = await fetch(`/api/games/${gameId}/resend`, { method: "POST", cache: "no-store" });
      const body = (await res.json()) as { ok: boolean; code?: string; outcome?: string; simulated?: boolean };
      if (res.status === 429) setResend("wait");
      else if (!body.ok || body.outcome === "failed" || body.outcome === "no-recipient") setResend("error");
      else setResend(body.simulated ? "simulated" : "sent");
    } catch {
      setResend("error");
    }
  };

  if (s.state === "delayed") {
    const delay = t.email.delayed;
    return <div className="fm-stack fm-stack--3 cp">
      {reconnecting}
      <section className="fm-card fm-card--pad-6 fm-stack fm-stack--3" aria-live="polite">
        <h1 className="create__title">{delay.subject}</h1>
        <p>{delay.body}</p>
        <p>{cr.delayedNext}</p>
        <nav className="cp__next" aria-label={cr.nextNav}>
          <LinkButton href={`/support?order=${encodeURIComponent(gameId)}`} variant="secondary">{cr.help}</LinkButton>
          <LinkButton href="/library" variant="ghost">{cr.backToLibrary}</LinkButton>
          {isAdmin && s.awaitingQa && <LinkButton href={`/admin/orders/${encodeURIComponent(gameId)}`} variant="ghost">{cr.qaAdmin}</LinkButton>}
        </nav>
      </section>
      {isAdmin && <QaBoardProgress status={s} hebrew={locale === "he"} />}
    </div>;
  }

  if (s.qaPreviewUrl) {
    return <div className="fm-card fm-card--pad-6 fm-stack fm-stack--3 fm-center">
      <h1>{locale === "he" ? "העולם מוכן לבדיקה שלך" : "Your world is ready for private QA"}</h1>
      <p>{locale === "he" ? "9 בורדים ו־27 הופעות. תוצאות השיפוט והופעות שעדיין דורשות בדיקה מוצגות במשחק; זה אינו משחק מאושר לפרסום." : "9 boards and 27 appearances. Review results and any unresolved appearances are shown in the game; this is not a published game."}</p>
      <LinkButton href={s.qaPreviewUrl} size="lg">{locale === "he" ? "פתיחת משחק הבדיקה" : "Open private QA game"}</LinkButton>
      <QaBoardProgress status={s} hebrew={locale === "he"} />
    </div>;
  }
  if (s.done && s.playUrl) {
    const mailLine = s.delivered && !s.mailSimulated ? cr.mailSent : cr.mailNotSent;
    return (
      <div className="fm-card cp__card cp cp--done">
        <div className="cp__stage cp__stage--done">
          {s.avatarUrl ? (
            // The portrait is a square painting: the round frame clips it and the picture sits a little zoomed in,
            // so the edges of its painted square never show inside the circle (Guy, 2026-11-17). Display only.
            <span className="cp__portrait">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={s.avatarUrl} alt="" className="cp__avatar" width={160} height={160} />
            </span>
          ) : (
            <span className="cp__party" aria-hidden>
              <Icon name="sparkle" />
            </span>
          )}
        </div>
        <h1 className="cp__title">{tf(cr.readyTitle, { name: childName })}</h1>
        <p className="fm-lead">{cr.readyOpen}</p>
        {/* One column, one size: the colour alone says what comes first (Guy, 2026-12-29). The game, sending it on, this
            game's management (greeting, sharing, deletion), help for this order. What is only told stands under them. */}
        <nav className="cp__actions" aria-label={cr.nextNav}>
          <LinkButton href={s.playUrl} block className="cp__open">{cr.open}</LinkButton>
          <ShareGame playUrl={s.playUrl} childName={childName} hint={false} />
          <LinkButton href={`/library/${encodeURIComponent(gameId)}`} variant="soft" block><Icon name="settings" />{cr.manageGame}</LinkButton>
          <LinkButton href={`/support?order=${encodeURIComponent(gameId)}`} variant="secondary" block><Icon name="letter" />{cr.help}</LinkButton>
        </nav>
        <div className="cp__delivery fm-small">
          <p>{t.library.share.hint}</p>
          <p>{mailLine}</p>
          {resend === "sent" ? (
            <strong>{cr.resent}</strong>
          ) : resend === "simulated" ? (
            <span>{cr.resendSimulated}</span>
          ) : resend === "wait" ? (
            <span>{cr.resendWait}</span>
          ) : (
            <>
              {resend === "error" ? <span>{cr.resendError} </span> : null}
              <button type="button" className="cp__resend" onClick={sendAgain} disabled={resend === "busy"}>
                {cr.resend}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  const percent = Math.max(0, Math.min(100, s.percent));

  return (
    <div className="fm-stack fm-stack--3 cp">
      <div className="create__head">
        <h1 className="create__title">{tf(cr.title, { name: childName })}</h1>
      </div>
      {pendingPayment ? <p className="fm-notice fm-notice--info">{cr.paymentWait}</p> : null}
      {/* Only offer to close the page when preparation continues in the background.
          Payment, a hold or a new photo request take precedence over this message. */}
      {pendingPayment || s.state === "held" || s.state === "needs_new_photo" ? null : (
        <section className="cp-time" aria-labelledby="cp-time-title">
          <span className="cp-time__icon" aria-hidden><Icon name="hourglass" /></span>
          <h2 id="cp-time-title" className="cp-time__title">{cr.timeTitle}</h2>
          <p className="cp-time__row">{s.backgroundWork ? cr.lead : cr.leadKeepOpen}</p>
        </section>
      )}
      {reconnecting}
      {s.state === "needs_new_photo" && s.newPhotoUrl ? (
        <Notice kind="warn">
          {tf(cr.needsNewPhoto, { name: childName })}{" "}
          <LinkButton href={s.newPhotoUrl} size="sm">
            {cr.newPhotoButton}
          </LinkButton>
        </Notice>
      ) : null}
      {s.state === "retrying" ? <Notice kind="info">{cr.retrying}</Notice> : null}

      <section className="fm-card cp__card" aria-live={pendingPayment ? undefined : "polite"}>
        {pendingPayment ? (
          <div className="pw__stage"><PaymentWaitArt label={cr.confirmingArt} /></div>
        ) : (
          <>
            <div className={`cp__stage${s.avatarUrl ? " cp__stage--met" : ""}`}>
              {s.avatarUrl ? (
                // The round frame clips the square portrait. The zoom keeps the painted edges outside the circle.
                <span className="cp__portrait">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.avatarUrl} alt="" className="cp__avatar" width={160} height={160} />
                </span>
              ) : (
                <span className="cp__pencil" aria-hidden>
                  <Icon name="pencil" />
                </span>
              )}
            </div>
            <h2 className="cp__title">{s.state === "held" ? cr.heldTitle : s.avatarUrl ? tf(cr.meet, { name: childName }) : tf(cr.drawing, { name: childName })}</h2>
            <p className="cp__lead">{s.state === "held" ? tf(cr.heldLead, { done: s.spotsDone, total: s.spotsTotal }) : s.place ? tf(cr.nowIn, { name: childName, place: s.place.name }) : s.avatarUrl ? cr.meetLead : cr.drawingLead}</p>

            <div className="cp__bar" role="progressbar" aria-label={cr.progressAria} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={s.state === "held" ? tf(cr.heldPercent, { percent }) : undefined}>
              <div className="cp__fill" style={{ width: `${percent}%` }} />
            </div>
            <p className="cp__percent">{tf(s.state === "held" ? cr.heldPercent : cr.percent, { percent })}</p>
          </>
        )}
      </section>

      {steps(pendingPayment ? "active" : "done")}
      {paymentHelp}

      {s.state === "held" ? (
        <Notice kind="warn">{cr.heldAction} {isAdmin ? <Link href={`/admin/orders/${gameId}`}>{cr.qaAdmin}</Link> : <Link href="/library">{cr.backToLibrary}</Link>}</Notice>
      ) : s.state === "awaiting_review" ? (
        <Notice kind="info">
          {cr.qa} {isAdmin ? <Link href={`/admin/orders/${gameId}`}>{cr.qaAdmin}</Link> : s.backgroundWork ? cr.qaParent : cr.qaParentKeepOpen}
        </Notice>
      ) : null}
      <QaBoardProgress status={s} hebrew={locale === "he"} />
    </div>
  );
}

function QaBoardProgress({ status, hebrew }: { status: Status; hebrew: boolean }) {
  if (!status.qaBoards) return null;
  const labels: Record<string, string> = hebrew ? { pending: "ממתין", "geometry-ok": "הורכב; טרם נשפט", "needs-repair": "דרוש תיקון", pass: "עבר שיפוט", "review-required": "דרושה בדיקה" } : { pending: "Pending", "geometry-ok": "Composed; not reviewed", "needs-repair": "Needs repair", pass: "Visual pass", "review-required": "Needs review" };
  return <details className="fm-card fm-card--pad-4" open={!status.pending}>
    <summary>{hebrew ? "מצב 27 ההופעות — גם תוצאות חלקיות" : "All 27 appearances — including partial results"}</summary>
    {status.qaCost && <p className="fm-small">{hebrew ? "עלות מתועדת" : "Recorded cost"}: ${(status.qaCost.spentCents / 100).toFixed(3)}; {hebrew ? "רזרבות פתוחות" : "Open reserves"}: ${(status.qaCost.reservedCents / 100).toFixed(3)}; {hebrew ? "תקרה" : "Cap"}: ${(status.qaCost.capCents / 100).toFixed(2)}</p>}
    {status.qaBoards.map(board => <div key={board.boardId}><h3>{board.name} · {board.attempts}/2</h3><ul>{board.slots.map(slot => <li key={slot.slotId}>
      {slot.slotId}: {labels[slot.state] ?? slot.state}{slot.reason && <span className="fm-small"> — {slot.reason}</span>}
    </li>)}</ul></div>)}
  </details>;
}
