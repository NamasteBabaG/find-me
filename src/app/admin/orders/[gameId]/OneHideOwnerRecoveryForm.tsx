import { tf } from "@/i18n";
import { getI18n } from "@/i18n/server";
import { getContainer } from "@/services/container";
import { oneHideOwnerOptions } from "@/services/generation/one-hide-owner-recovery";
import { authorizeOneHideOwnerRecovery } from "../../one-hide-owner-action";

export async function OneHideOwnerRecoveryForm({ gameId, operatorId }: { gameId: string; operatorId: string }) {
  const options = await oneHideOwnerOptions(getContainer(), gameId, operatorId);
  if (!options || !options.candidates.length && !options.canRepair) return null;
  const { t } = await getI18n();
  const copy = t.adminOneHideRecovery;
  return (
    <section className="fm-card fm-stack fm-stack--2">
      <h2>{copy.title}</h2>
      <p>{copy.scope} <bdi>{options.hideId}</bdi></p>
      {options.candidates.length ? (
        <form action={authorizeOneHideOwnerRecovery} className="fm-stack fm-stack--2">
          <input type="hidden" name="gameId" value={gameId} />
          <input type="hidden" name="mode" value="saved" />
          <fieldset className="fm-stack fm-stack--1">
            <legend>{copy.choose}</legend>
            {options.candidates.map((id, i) => (
              <div className="fm-row" key={id} style={{ minBlockSize: "var(--touch-min)" }}>
                <label className="fm-row"><input type="radio" name="assetId" value={id} required />
                  {tf(copy.candidate, { number: i + 1 })}
                </label>
                <a href={`/api/assets/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer">{copy.preview}</a>
              </div>
            ))}
          </fieldset>
          <label>{copy.reason}<textarea className="fm-input" name="reason" minLength={10} maxLength={500} required /></label>
          <label className="fm-row" style={{ minBlockSize: "var(--touch-min)" }}>
            <input type="checkbox" name="confirm" value="yes" required />{copy.confirmSaved}
          </label>
          <button className="fm-btn" type="submit">{copy.approve}</button>
        </form>
      ) : null}
      {options.canRepair ? (
        <form action={authorizeOneHideOwnerRecovery} className="fm-stack fm-stack--2">
          <input type="hidden" name="gameId" value={gameId} />
          <input type="hidden" name="mode" value="repair" />
          <h3>{copy.repair}</h3>
          <p>{copy.paidScope}</p>
          <label>{copy.cap}<input className="fm-input" name="cap" type="text" inputMode="decimal" dir="ltr" defaultValue="1.00" required /></label>
          <label className="fm-row" style={{ minBlockSize: "var(--touch-min)" }}>
            <input type="checkbox" name="confirm" value="yes" required />{copy.confirmRepair}
          </label>
          <button className="fm-btn fm-btn--sea" type="submit">{copy.authorize}</button>
        </form>
      ) : null}
    </section>
  );
}
