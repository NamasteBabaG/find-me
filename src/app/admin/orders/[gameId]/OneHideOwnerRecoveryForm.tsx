import { getI18n } from "@/i18n/server";
import { getContainer } from "@/services/container";
import { oneHideOwnerOptions } from "@/services/generation/one-hide-owner-recovery";
import { OwnerRecoveryChoices } from "./OwnerRecoveryChoices";

export async function OneHideOwnerRecoveryForm({ gameId, operatorId }: { gameId: string; operatorId: string }) {
  const options = await oneHideOwnerOptions(getContainer(), gameId, operatorId);
  if (!options || options.hides.some(hide => !hide.candidates.length && !hide.canRepair)) return null;
  const { t } = await getI18n();
  return <OwnerRecoveryChoices gameId={gameId} hides={options.hides} budget={options.budget} copy={t.adminOneHideRecovery} />;
}
