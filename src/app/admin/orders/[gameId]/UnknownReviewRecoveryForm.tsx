import { getI18n } from "@/i18n/server";
import { getContainer } from "@/services/container";
import { planUnknownReviewRecovery } from "@/services/generation/unknown-review-recovery";
import { applyUnknownReviewRecoveryAction } from "../../unknown-review-recovery-action";

export async function UnknownReviewRecoveryForm({ gameId }: { gameId: string }) {
  const plan = await planUnknownReviewRecovery(getContainer(), gameId).catch(() => null);
  if (!plan) return null;
  const { t } = await getI18n();
  const copy = t.adminUnknownReviewRecovery;
  const reserve = new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 6,
  }).format(plan.reserveMicroUsd / 1_000_000);
  return (
    <form className="fm-card fm-stack fm-stack--2" action={applyUnknownReviewRecoveryAction}>
      <h2>{copy.title}</h2>
      <p>{copy.reserve} <bdi>{reserve}</bdi></p>
      <p>{copy.description}</p>
      <input type="hidden" name="gameId" value={gameId} />
      <input type="hidden" name="planSha256" value={plan.planSha256} />
      <label className="fm-row" style={{ minBlockSize: "var(--touch-min)" }}>
        <input type="checkbox" name="confirm" required />{copy.confirm}
      </label>
      <button className="fm-btn fm-btn--sea" type="submit">{copy.authorize}</button>
    </form>
  );
}
