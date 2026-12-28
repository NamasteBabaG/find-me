import { MANUAL_RESCUE_KINDS, MANUAL_RESCUE_REASONS } from "@/domain/manual-rescue";
import { getI18n } from "@/i18n/server";
import { recordManualRescueAction } from "../../actions";

/** Files that a person released this paid game outside the admin buttons. It only writes a record, never touches the game. */
export async function ManualRescueForm({ gameId }: { gameId: string }) {
  const { t } = await getI18n(), copy = t.adminManualRescue;
  return <form className="fm-stack fm-stack--1" action={recordManualRescueAction}>
    <h4>{copy.title}</h4>
    <p className="fm-small">{copy.intro}</p>
    <input type="hidden" name="gameId" value={gameId} />
    <label className="fm-small">{copy.kindLabel}
      <select className="fm-input" name="kind" required>
        {MANUAL_RESCUE_KINDS.map(kind => <option key={kind} value={kind}>{copy.kinds[kind]}</option>)}
      </select>
    </label>
    <label className="fm-small">{copy.reasonLabel}
      <select className="fm-input" name="reason" required>
        {MANUAL_RESCUE_REASONS.map(reason => <option key={reason} value={reason}>{copy.reasons[reason]}</option>)}
      </select>
    </label>
    <label className="fm-small">{copy.commitLabel}
      <input className="fm-input" name="commit" dir="ltr" pattern="[0-9a-fA-F]{7,40}" maxLength={40} autoComplete="off" />
    </label>
    <button className="fm-btn fm-btn--secondary fm-btn--sm" type="submit">{copy.submit}</button>
  </form>;
}
