import { Suspense } from "react";
import { WholeSourceContextForm } from "./WholeSourceContextForm";
import { QaCompletionCapacityForm } from "./QaCompletionCapacityForm";
import { CrownReturnRepairForm } from "./CrownReturnRepairForm";
import { gameShape } from "@/services/world-catalog.service";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getContainer } from "@/services/container";
import { requireAdmin } from "@/lib/server/require-admin";
import { orderDetailForAdmin } from "@/services/admin.service";
import { ensurePlayerLink } from "@/services/share-link.service";
import { parseGameConfig } from "@/domain/game/config";
import { withFreshAssetUrls } from "@/services/asset.service";
import { formatPriceILS } from "@/domain/package";
import { isPlayable } from "@/domain/order-state";
import { StaticScenePreview } from "@/game/components/StaticScenePreview";
import { ComposedSprite } from "@/game/components/ComposedSprite";
import { Notice } from "@/ui/Shell";
import { AttemptStrip } from "./AttemptStrip";
import { BoardWizardRecoveryForm } from "./BoardWizardRecoveryForm";
import { LocalPatchRepairResumeForm } from "./LocalPatchRepairResumeForm";
import { DetectivesCompletionExtensionForm } from "./DetectivesCompletionExtensionForm";
import { DetectivesCompletionBudgetForm } from "./DetectivesCompletionBudgetForm";
import { LeanCapacityRecoveryForm } from "./LeanCapacityRecoveryForm";
import { IdentitySourceRevisionForm } from "./IdentitySourceRevisionForm";
import { LeanReviewRecoveryForm } from "./LeanReviewRecoveryForm";
import { UnknownReviewRecoveryForm } from "./UnknownReviewRecoveryForm";
import { OneHideOwnerRecoveryForm } from "./OneHideOwnerRecoveryForm";
import { LocalPatchPaidRepairForm } from "./LocalPatchPaidRepairForm";
import { LocalPatchExtraAttemptForm } from "./LocalPatchExtraAttemptForm";
import { ManualRescueForm } from "./ManualRescueForm";
import { LocalPatchPartialReleaseForm } from "./LocalPatchPartialReleaseForm";
import { adjustTargetAction, adminDeleteAction, adminRotateLinkAction, approveAction, checkPayPlusChargeAction, holdForPayPlusDashboardRefundAction, reconcilePayPlusOrderAction, recutAvatarAction, refundAction, regenTargetAction, requestPhotoAction, retryAction } from "../../actions";
import { canCheckPayPlusCharge, payPlusDashboardRefundHeld, type PayPlusChargeCheck } from "@/services/payment-charge-reconciliation.service";
import { canCloseUnissuedPayPlusOrder } from "@/services/checkout-close.service";
import { LOCAL_PATCH_NEEDS_RELEASE } from "@/services/generation/local-patch-world";
import { isOneHideWaitStep } from "@/services/generation/one-hide-owner-record";
import { LOCAL_PATCH_HUMAN_CONFIRMATION } from "@/services/generation/local-patch-human-approval";
import { getI18n } from "@/i18n/server";

// The explicit as-is action hashes the 27 retained crops and publishes them
// transactionally; it makes no provider calls, but is not a short page action.
export const maxDuration = 300;

/** What the row's last review means to a person: reviewed and passed, reviewed and failed, could not decide, or never reviewed. */
function judgeLabel(judge: { verdict: string; reason: string; claimedVerdict?: string } | null): string {
  if (!judge) return "⚠ לא נבדק";
  if (judge.claimedVerdict && judge.claimedVerdict !== judge.verdict) return "? סתירה בין סיכום השופט לבדיקותיו";
  if (judge.verdict === "pass") return "✓ ללא הסתייגות מסכמת";
  if (judge.verdict === "fail") return "⚠ הסתייגויות השופט";
  if (judge.verdict === "ok") return "✓ נבדק";
  if (judge.verdict === "bad") return "✗ נדחה בבדיקה";
  return "? השופט לא הכריע";
}

export default async function AdminOrderPage({ params, searchParams }: { params: Promise<{ gameId: string }>; searchParams: Promise<{ v?: string; qaCompletion?: string; sourceContext?: string; repair?: string; paidRepair?: string; partialRelease?: string; delivery?: string; refund?: string; manualRescue?: string; chargeCheck?: string; checkoutRecovery?: string; leanRecovery?: string; unknownReviewRecovery?: string; referenceRepair?: string; capacityRecovery?: string; detectivesBudget?: string; detectivesExtension?: string; oneHide?: string }> }) {
  const actor = await requireAdmin();
  const [{ gameId }, { v, qaCompletion, sourceContext, repair, paidRepair, partialRelease, delivery, refund, manualRescue, chargeCheck, checkoutRecovery, leanRecovery, unknownReviewRecovery, referenceRepair, capacityRecovery, detectivesBudget, detectivesExtension, oneHide }, { t }] = await Promise.all([params, searchParams, getI18n()]);
  const variant: "A" | "B" = v === "B" ? "B" : "A";
  const c = getContainer();
  const detail = await orderDetailForAdmin(c, gameId);
  if (!detail) notFound();
  const { game, status, costCents, localPatchCost, activity, failedSpots, paintedSpots, awaitingQa, playable } = detail;
  // Asset signatures expire; the stored config is re-signed on the way out.
  const config = game.configJson ? withFreshAssetUrls(getContainer(), parseGameConfig(game.configJson)) : null;
  const legacyControls = game.styleVersion !== "local-patch-world-v1";
  const order = game.orders[0] ?? null;
  const checkableOrder = order && canCheckPayPlusCharge(order) && c.payment.lookupCheckoutCharge ? order : null;
  const showCloseUnissued = order && canCloseUnissuedPayPlusOrder(order) && c.payment.id === "payplus"
    && c.payment.checkoutRetryLeavesUnreachableSale === true
    && ["CHECKOUT_PENDING", "PACKAGE_SELECTED", "PAYMENT_FAILED"].includes(status);
  const chargeEvidence = chargeCheck && Object.hasOwn(t.adminPayPlusCharge.evidence, chargeCheck)
    ? t.adminPayPlusCharge.evidence[chargeCheck as PayPlusChargeCheck] : null;
  const [playUrl, dashboardRefundHeld] = await Promise.all([
    isPlayable(status) ? ensurePlayerLink(c, gameId).then(link => link.url) : null,
    checkableOrder ? payPlusDashboardRefundHeld(c.db, checkableOrder.id) : false,
  ]);
  const avatarId = game.childProfile?.avatarAssetId;
  const photoId = game.childProfile?.originalPhotoAssetId;
  const recoveryHold = game.jobs.find(job => isOneHideWaitStep(job.currentStep));

  return (
    <div className="fm-stack fm-stack--3">
      <Link href="/admin/orders" className="fm-small">
        ➜ כל ההזמנות
      </Link>
      <div className="fm-row fm-row--between">
        <h1>
          {game.title ?? "משחק"} <span className="fm-badge fm-badge--outline">{status}</span>
        </h1>
        <div className="fm-row">
          {awaitingQa ? (
            <form action={approveAction}>
              <input type="hidden" name="gameId" value={gameId} />
              {game.styleVersion === "local-patch-world-v1" ? <label className="fm-small">
                <input type="checkbox" name="confirmAsIs" value={LOCAL_PATCH_HUMAN_CONFIRMATION} required />
                קיבלתי אישור מהמשתמש לפרסם את כל 27 התמונות הנוכחיות כפי שהן, כולל האחרונות שנפסלו. ללא רינדור נוסף; פסיקת השופט נשמרת.
              </label> : null}
              <button className="fm-btn" type="submit">
                ✓ אישור ופרסום
              </button>
            </form>
          ) : null}
          {status === "GENERATION_FAILED" || status === "NEEDS_REGENERATION" || status === "NEEDS_NEW_PHOTO" ? (
            <form action={retryAction}>
              <input type="hidden" name="gameId" value={gameId} />
              <button className="fm-btn fm-btn--sea" type="submit">
                ↻ הרצה מחדש
              </button>
            </form>
          ) : null}
        </div>
      </div>
      {game.lastError ? <Notice kind="danger">{game.lastError}</Notice> : null}
      {oneHide === "queued" ? <Notice>{t.adminOneHideRecovery.queued}</Notice> : null}
      {oneHide === "blocked" ? <Notice kind="danger">{t.adminOneHideRecovery.blocked}</Notice> : null}
      {recoveryHold ? (
        <Suspense fallback={null}><OneHideOwnerRecoveryForm gameId={gameId} operatorId={actor.id} /></Suspense>
      ) : null}
      {refund === "recorded" ? <Notice>{t.adminRefund.recorded}</Notice> : null}
      {refund === "review" ? <Notice kind="danger">{t.adminRefund.review}</Notice> : null}
      {chargeEvidence ? <Notice>{chargeEvidence}</Notice> : null}
      {repair === "queued" ? <Notice>ניסיונות התיקון אושרו ונוספו לתור היצירה בשרת.</Notice> : null}
      {repair === "blocked" ? <Notice kind="danger">התיקון לא אושר. רעננו ובדקו את מצב המשחק, ההרשאה והחיובים לפני ניסיון נוסף.</Notice> : null}
      {leanRecovery === "applied" ? <Notice>העולם שוחרר. התור הרגיל ימשיך אותו בסבב המתוזמן הבא, ושאלות על תמונות שהספק סיים בכשל יישאלו ב-default.</Notice> : null}
      {leanRecovery === "blocked" ? <Notice kind="danger">השחרור לא בוצע. רעננו ובדקו את מצב המשחק, ה-job וספר החשבונות לפני ניסיון נוסף.</Notice> : null}
      {unknownReviewRecovery === "authorized" ? <Notice>{t.adminUnknownReviewRecovery.authorized}</Notice> : null}
      {unknownReviewRecovery === "blocked" ? <Notice kind="danger">{t.adminUnknownReviewRecovery.blocked}</Notice> : null}
      {paidRepair === "queued" ? <Notice>התיקונים מתמונות שכבר שולמו נוספו לתור לבדיקה. אין רינדור חדש ואין אישור פרסום בשלב זה.</Notice> : null}
      {partialRelease === "published" && playable ? <Notice>המשחק פורסם עם המחבואים שנשארו. מספר המחבואים והכוכבים בכל לוח תואם לתמונות שבמשחק.</Notice> : null}
      {partialRelease === "published" && playable && delivery === "pending" ? <Notice kind="danger">המשחק פורסם, אך המשך מסירת הקישור לא אושר. יש לבדוק את מצב הקישור והמשלוח.</Notice> : null}
      {referenceRepair === "started" ? <Notice>{t.adminIdentityRevision.started}</Notice> : null}
      {referenceRepair === "blocked" ? <Notice kind="danger">{t.adminIdentityRevision.blocked}</Notice> : null}
      {capacityRecovery === "authorized" ? <Notice>{t.adminIdentityRevision.capacityRecoveryAuthorized}</Notice> : null}
      {capacityRecovery === "blocked" ? <Notice kind="danger">{t.adminIdentityRevision.capacityRecoveryBlocked}</Notice> : null}
      {detectivesBudget === "authorized" ? <Notice>{t.adminIdentityRevision.detectivesBudgetAuthorized}</Notice> : null}
      {detectivesBudget === "blocked" ? <Notice kind="danger">{t.adminIdentityRevision.detectivesBudgetBlocked}</Notice> : null}
      {detectivesExtension === "authorized" ? <Notice>{t.adminIdentityRevision.detectivesBudgetAuthorized}</Notice> : null}
      {detectivesExtension === "blocked" ? <Notice kind="danger">{t.adminIdentityRevision.detectivesBudgetBlocked}</Notice> : null}
      <DetectivesCompletionExtensionForm gameId={gameId} />
      <DetectivesCompletionBudgetForm gameId={gameId} />
      {qaCompletion==="authorized"?<Notice>{t.adminQaCompletion.authorized}</Notice>:null}
      {qaCompletion==="blocked"?<Notice kind="danger">{t.adminQaCompletion.blocked}</Notice>:null}
      <Suspense fallback={null}><QaCompletionCapacityForm gameId={gameId} /></Suspense>
      <CrownReturnRepairForm gameId={gameId} />
      <Suspense fallback={null}><WholeSourceContextForm gameId={gameId} outcome={sourceContext}/></Suspense>
      <IdentitySourceRevisionForm gameId={gameId} />
      <LeanCapacityRecoveryForm gameId={gameId} />
      <LocalPatchPartialReleaseForm gameId={gameId} />
      <BoardWizardRecoveryForm gameId={gameId} />
      <LocalPatchRepairResumeForm gameId={gameId} />
      <LeanReviewRecoveryForm gameId={gameId} />
      {status === "TARGETS_GENERATING" && game.jobs[0]?.currentStep === LOCAL_PATCH_NEEDS_RELEASE
        ? <Suspense fallback={null}><UnknownReviewRecoveryForm gameId={gameId} /></Suspense> : null}
      <LocalPatchPaidRepairForm game={game} />
      <LocalPatchExtraAttemptForm gameId={gameId} />

      <div className="admin__grid">
        <div className="fm-stack fm-stack--3">
          {config ? (
            config.scenes.map((scene) => {
              const gs = game.scenes.find((s) => s.sceneSlug === scene.slug);
              return (
                <section key={scene.slug} className="fm-card review-scene">
                  <div className="fm-row fm-row--between">
                    <h2>{scene.name}</h2>
                    <div className="fm-row">
                      <Link href={`?v=A`} className={`fm-badge ${variant === "A" ? "fm-badge--ink" : "fm-badge--outline"}`}>
                        מיקום A
                      </Link>
                      <Link href={`?v=B`} className={`fm-badge ${variant === "B" ? "fm-badge--ink" : "fm-badge--outline"}`}>
                        מיקום B
                      </Link>
                      <span className="fm-badge fm-badge--outline">{gs?.generationStatus}</span>
                    </div>
                  </div>
                  <StaticScenePreview scene={scene} variant={variant} showZones />
                  <div className="fm-stack fm-stack--1">
                    {scene.targets.map((t) => {
                      const row = gs?.targets.find((x) => x.targetId === t.id);
                      const adj = t.adjust ?? { dx: 0, dy: 0, scale: 1 };
                      return (
                        <div key={t.id} className="target-row">
                          <div className="target-row__thumb">
                            {t.sprite.kind === "composed" ? (
                              <ComposedSprite faceUrl={t.sprite.faceUrl} bodyTemplate={t.sprite.bodyTemplate} />
                            ) : (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={t.sprite.url} alt={t.item} />
                            )}
                          </div>
                          <div className="fm-stack fm-stack--1">
                            <strong>{t.mission}</strong>
                            <span className="fm-small">
                              {t.targetType} · {row?.status} · ניסיונות {row?.attempts ?? 0} · {t.sprite.kind}
                            </span>
                            {t.sprite.kind === "image" && t.sprite.rect ? (
                              // A painted patch is a piece of the world: it is drawn, tapped and
                              // pointed at from its own alpha (target-geometry), and dx/dy/scale
                              // do not apply to it. The form used to accept them and change nothing.
                              <span className="fm-small">מחבוא מצויר: המיקום, אזור הלחיצה והראש באים מהפאץ׳ עצמו; אין כאן dx/dy/scale. לתיקון נעשה במסלול ההתאוששות התואם למנוע.</span>
                            ) : (
                              <form action={adjustTargetAction} className="adjust">
                                <input type="hidden" name="gameId" value={gameId} />
                                <input type="hidden" name="targetInstanceId" value={row?.id ?? ""} />
                                <label className="fm-small">
                                  dx <input className="fm-input" name="dx" type="number" step="0.005" min="-0.2" max="0.2" defaultValue={adj.dx} />
                                </label>
                                <label className="fm-small">
                                  dy <input className="fm-input" name="dy" type="number" step="0.005" min="-0.2" max="0.2" defaultValue={adj.dy} />
                                </label>
                                <label className="fm-small">
                                  scale <input className="fm-input" name="scale" type="number" step="0.05" min="0.5" max="2" defaultValue={adj.scale} />
                                </label>
                                <button className="fm-btn fm-btn--secondary fm-btn--sm" type="submit" disabled={!row}>
                                  עדכון
                                </button>
                              </form>
                            )}
                          </div>
                          {legacyControls ? <form action={regenTargetAction}>
                            <input type="hidden" name="gameId" value={gameId} />
                            <input type="hidden" name="targetInstanceId" value={row?.id ?? ""} />
                            <button className="fm-btn fm-btn--ghost fm-btn--sm" type="submit" disabled={!row}>
                              ↻ Regenerate
                            </button>
                          </form> : null}
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          ) : (
            <Notice kind="info">עדיין אין קונפיגורציה — המשחק לא הורכב.</Notice>
          )}

          {paintedSpots.length > 0 ? (
            <section className="fm-card fm-stack fm-stack--2">
              <h3>המחבואים שיצאו ({paintedSpots.length})</h3>
              <p className="fm-small">
                {t.adminIdentityRevision.reviewScope}
              </p>
              <div className="fm-stack fm-stack--2">
                {paintedSpots.map((spot) => (
                  <details key={spot.id} id={`hide-${spot.sceneSlug}-${spot.targetId}`} className="fm-stack fm-stack--1">
                    <summary className="fm-row" style={{ gap: "var(--space-2)", cursor: "pointer" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`/api/assets/${spot.assetId}`}
                        alt={`${spot.sceneSlug}/${spot.targetId}`}
                        style={{ width: 72, height: 100, objectFit: "contain", background: "var(--surface-2)", borderRadius: "var(--radius-2)" }}
                      />
                      <span className="fm-small" dir="ltr">
                        {spot.sceneSlug}/{spot.targetId}
                        {spot.attempts > 1 ? ` · ${spot.attempts} attempts` : ""}
                        <div title={spot.judge?.reason ?? ""}>{judgeLabel(spot.judge)}{spot.judge?.model ? ` · ${spot.judge.model}` : ""}</div>
                      </span>
                      {legacyControls ? <form action={regenTargetAction}>
                        <input type="hidden" name="gameId" value={gameId} />
                        <input type="hidden" name="targetInstanceId" value={spot.targetInstanceId} />
                        <button className="fm-btn fm-btn--ghost fm-btn--sm" type="submit">
                          ↻
                        </button>
                      </form> : null}
                    </summary>
                    {spot.judge ? <div className="fm-stack fm-stack--1">
                      <p className="fm-small" dir="auto">{spot.judge.reason}</p>
                      {spot.judge.faults?.length ? <ul className="fm-small" dir="auto">{spot.judge.faults.map((fault, index) => <li key={index}>{fault.check}: {fault.where}</li>)}</ul> : null}
                      <a href={`/api/assets/${spot.assetId}`} className="fm-small" target="_blank" rel="noreferrer">לפתוח את תמונת המחבוא בגודל מלא</a>
                    </div> : null}
                    <AttemptStrip attempts={spot.history} />
                  </details>
                ))}
              </div>
            </section>
          ) : null}

          {failedSpots.length > 0 ? (
            <section className="fm-card fm-stack fm-stack--2">
              <h3>מחבואים שלא יצאו ({failedSpots.length})</h3>
              <p className="fm-small">לכל ניסיון: מה הצייר צייר, מה המעבר השני ענה, מה נחתך, ומה השופט ראה — עם השלב שדחה אותו. ״לא נשמר״ הוא ניסיון שנרשם לפני שהראיה הזאת נשמרה, לא ראיה שנמחקה.</p>
              {failedSpots.map((spot) => (
                <div key={spot.id} className="fm-stack fm-stack--1">
                  <div className="fm-row fm-row--between">
                    <strong dir="ltr">
                      {spot.sceneSlug}/{spot.targetId}/{spot.variant}
                    </strong>
                    <span className="fm-small">
                      {spot.status} · ניסיונות {spot.attempts} · {(spot.costCents / 100).toFixed(2)} USD
                    </span>
                  </div>
                  {spot.lastError ? (
                    <span className="fm-small" dir="ltr">
                      {spot.lastError}
                    </span>
                  ) : null}
                  {spot.history.length > 0 ? (
                    <AttemptStrip attempts={spot.history} />
                  ) : spot.rejectedAssetIds.length > 0 ? (
                    <div className="fm-row">
                      {spot.rejectedAssetIds.map((assetId) => (
                        <a key={assetId} href={`/api/assets/${assetId}`} target="_blank" rel="noreferrer" title="פתיחת התמונה המלאה שנדחתה">
                          {/* Never hide anatomy or seams behind a square cover crop. */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={`/api/assets/${assetId}`} alt="ציור שנדחה" className="photo-thumb" style={{ objectFit: "contain" }} />
                        </a>
                      ))}
                    </div>
                  ) : (
                    <span className="fm-small">אין תמונות שמורות מהניסיונות האלה.</span>
                  )}
                  {legacyControls ? <form action={regenTargetAction}>
                    <input type="hidden" name="gameId" value={gameId} />
                    <input type="hidden" name="targetInstanceId" value={spot.targetInstanceId} />
                    <button className="fm-btn fm-btn--ghost fm-btn--sm" type="submit">
                      ↻ נסו שוב את המחבוא הזה
                    </button>
                  </form> : null}
                </div>
              ))}
            </section>
          ) : null}
        </div>

        <aside className="fm-stack fm-stack--3">
          <section className="fm-card fm-stack fm-stack--2">
            <h3>פרטים</h3>
            <dl className="kv">
              <dt>ילד/ה</dt>
              <dd>{game.childProfile?.displayName}</dd>
              <dt>מייל</dt>
              <dd className="kv__code" dir="ltr">{game.owner?.email}</dd>
              <dt>חבילה</dt>
              <dd>
                {game.packageTier} · {(() => { const s = gameShape(game.scenes); return `${s.worlds} עולמות · ${s.places} מקומות · ${s.spots} מחבואים`; })()}
              </dd>
              <dt>תשלום</dt>
              <dd>
                {order ? `${formatPriceILS(order.amountAgorot, order.currency === "USD" ? "USD" : "ILS")} · ${order.paymentStatus} · ${order.provider}` : "—"}
              </dd>
              <dt>עלות יצירה</dt>
              {/* The ledger detail belongs to this value. A <dd> of its own fell into the label column and
                  stretched it until every value wrapped letter by letter (Guy, 9.12). */}
              <dd>
                {costCents === null ? "עלות לא זמינה — נדרש בירור" : `${(costCents / 100).toFixed(2)} USD`}
                {localPatchCost && <span className="kv__note">
                  בפנקס: {(localPatchCost.settledMicroUsd / 1_000_000).toFixed(6)} USD
                  {localPatchCost.estimated ? " — כולל אומדני תעריף, לא חשבונית ספק" : ""}.
                  {" "}זהות {(localPatchCost.byScope.identity.settledMicroUsd / 1_000_000).toFixed(4)},
                  {" "}תמונות {((localPatchCost.byScope.image.settledMicroUsd + localPatchCost.byScope.sheet.settledMicroUsd + localPatchCost.byScope.repair.settledMicroUsd) / 1_000_000).toFixed(4)},
                  {" "}שיפוט {(localPatchCost.byScope.judge.settledMicroUsd / 1_000_000).toFixed(4)} USD.
                  {localPatchCost.unresolved && <> הסכום אינו סופי: {localPatchCost.unknownCharges} חיובים לא ידועים; {(localPatchCost.reservedMicroUsd / 1_000_000).toFixed(4)} USD שמורים ואינם חיוב נוסף.</>}
                </span>}
              </dd>
              <dt>Game id</dt>
              <dd className="kv__code" dir="ltr">{game.id}</dd>
              <dt>קישור</dt>
              <dd>{playUrl ? <a href={playUrl} target="_blank" rel="noreferrer">לפתיחת המשחק</a> : "—"}</dd>
            </dl>
            <div className="fm-row">
              {photoId ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/assets/${photoId}`} alt="תמונת מקור" className="photo-thumb" />
              ) : (
                <span className="fm-badge fm-badge--outline">תמונת המקור נמחקה</span>
              )}
              {avatarId ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/assets/${avatarId}`} alt="אווטאר" className="photo-thumb" style={{ borderRadius: game.styleVersion === "local-patch-world-v1" ? "12px" : "999px", objectFit: "contain" }} />
              ) : null}
            </div>
            {game.childProfile?.identityAssetId ? (
              // A display-only derivative of the retained sheet, never a new render.
              <form action={recutAvatarAction}>
                <input type="hidden" name="gameId" value={gameId} />
                <button className="fm-btn fm-btn--secondary fm-btn--sm" type="submit">
                  {game.styleVersion === "local-patch-world-v1"
                    ? "◎ להציג את כל הפנים — תיקון תצוגה ללא עלות"
                    : "◎ לחתוך את האווטאר מחדש סביב הפנים"}
                </button>
              </form>
            ) : null}
          </section>

          <section className="fm-card fm-stack fm-stack--2">
            <h3>פעולות</h3>
            {legacyControls ? <form action={requestPhotoAction} className="fm-stack fm-stack--1">
              <input type="hidden" name="gameId" value={gameId} />
              <input className="fm-input" name="note" placeholder="הערה להורה (תמונה חדשה)" />
              <button className="fm-btn fm-btn--secondary fm-btn--sm" type="submit">
                בקשת תמונה חדשה
              </button>
            </form> : null}
            {playable ? (
              <form action={adminRotateLinkAction}>
                <input type="hidden" name="gameId" value={gameId} />
                <button className="fm-btn fm-btn--secondary fm-btn--sm" type="submit">
                  ביטול והחלפת קישור
                </button>
              </form>
            ) : null}
            {checkoutRecovery === "unpaid" ? <Notice>{t.adminPayPlusCharge.unpaidClosed}</Notice> : null}
            {checkoutRecovery === "void" ? <Notice>{t.adminPayPlusCharge.voidRecorded}</Notice> : null}
            {checkoutRecovery === "review" ? <Notice kind="danger">{t.adminPayPlusCharge.recoveryReview}</Notice> : null}
            {showCloseUnissued && order ? (
              <form action={reconcilePayPlusOrderAction} className="fm-stack fm-stack--1">
                <input type="hidden" name="gameId" value={gameId} />
                <input type="hidden" name="orderId" value={order.id} />
                <button className="fm-btn fm-btn--secondary" type="submit" name="operation" value="close-unissued">
                  {t.adminPayPlusCharge.closeUnissued}
                </button>
              </form>
            ) : null}
            {checkableOrder ? (
              <form action={checkPayPlusChargeAction} className="fm-stack fm-stack--1">
                <input type="hidden" name="gameId" value={gameId} />
                <input type="hidden" name="orderId" value={checkableOrder.id} />
                <p className="fm-small">{t.adminPayPlusCharge.reference} <bdi>{checkableOrder.id}</bdi></p>
                <button className="fm-btn fm-btn--secondary" type="submit">{t.adminPayPlusCharge.check}</button>
                {dashboardRefundHeld ? <>
                  <Notice>{t.adminPayPlusCharge.held}</Notice>
                  {c.payment.confirmCheckoutCancellation ? (
                    <button className="fm-btn fm-btn--secondary" type="submit" formAction={reconcilePayPlusOrderAction}
                      name="operation" value="record-void">{t.adminPayPlusCharge.recordVoid}</button>
                  ) : null}
                </> :
                  <button className="fm-btn fm-btn--secondary" type="submit" formAction={holdForPayPlusDashboardRefundAction}>{t.adminPayPlusCharge.hold}</button>}
              </form>
            ) : null}
            {order?.paymentStatus === "PAID" ? (
              <form action={refundAction}>
                <input type="hidden" name="gameId" value={gameId} />
                <input type="hidden" name="orderId" value={order.id} />
                <button className="fm-btn fm-btn--danger fm-btn--sm" type="submit">
                  החזר כספי
                </button>
              </form>
            ) : null}
            {manualRescue === "recorded" ? <Notice>{t.adminManualRescue.recorded}</Notice> : null}
            {manualRescue === "rejected" ? <Notice kind="danger">{t.adminManualRescue.rejected}</Notice> : null}
            {game.paidAt ? <ManualRescueForm gameId={gameId} /> : null}
            <form action={adminDeleteAction}>
              <input type="hidden" name="gameId" value={gameId} />
              <button className="fm-btn fm-btn--danger fm-btn--sm" type="submit">
                מחיקת המשחק
              </button>
            </form>
          </section>

          <section className="fm-card fm-stack fm-stack--2">
            <h3>יומן</h3>
            <ul className="log">
              {activity.map((a) => (
                <li key={a.id}>
                  <span>
                    {a.action} <span className="fm-muted">({a.actorType})</span>
                  </span>
                  <time>{a.createdAt.toLocaleTimeString("he-IL")}</time>
                </li>
              ))}
            </ul>
            {game.jobs[0] ? (
              <p className="fm-small">
                job: {game.jobs[0].status} · {game.jobs[0].currentStep ?? "—"} · attempts {game.jobs[0].attempts}
              </p>
            ) : null}
            {/* A world parked for a person says WHY here, because the only other
                place it exists is a job column nobody opens a database to read. */}
            {game.jobs[0]?.currentStep === LOCAL_PATCH_NEEDS_RELEASE ? (
              <p className="fm-small" style={{ color: "var(--fm-danger, #b00)" }}>
                ממתין לשחרור ידני: {game.jobs[0].lastError ?? LOCAL_PATCH_NEEDS_RELEASE}
              </p>
            ) : null}
            {recoveryHold ? (
              <p className="fm-small" style={{ color: "var(--fm-danger, #b00)" }}>
                ההתאוששות האוטומטית מוצתה, נדרשת החלטת שירות: {recoveryHold.lastError ?? recoveryHold.currentStep}
              </p>
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  );
}
