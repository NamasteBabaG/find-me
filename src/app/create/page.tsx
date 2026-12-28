import { currentUser, isAdminEmail } from "@/lib/server/session";
import { getCurrency, getI18n } from "@/i18n/server";
import { tf } from "@/i18n";
import { CreateFrame, CreationPrelaunch } from "./CreateLayout";
import { NameForm } from "./NameForm";
import { currentDraft } from "@/lib/server/current-draft";
import { getContainer } from "@/services/container";
import { listFamilyChildren } from "@/services/family.service";
import { gamePriceLabel } from "@/lib/pricing";
import { purchaseAllowedFor, purchasingEnabled } from "@/lib/purchasing";
import { searchLevelTerms } from "@/services/create-flow.service";
import { isSearchLevel } from "@/domain/search-level";
import { hasOutstandingCheckout } from "@/services/draft-checkout-lock";
import { wizardDraftNeedsRestart } from "@/services/generation/image26-enrollment";
import { checkoutCloseHref } from "@/domain/creation-draft";
import { Notice } from "@/ui/primitives";
import { LinkButton } from "@/ui/Button";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.create.name.title };
}

export default async function CreateNamePage({ searchParams }: { searchParams: Promise<{ name?: string; child?: string; fresh?: string; draft?: string }> }) {
  if (!purchasingEnabled()) return <CreationPrelaunch />;
  const params = await searchParams;
  const freshRequested = params.fresh === "1";
  const [user, draft, { t, locale }, currency] = await Promise.all([
    currentUser(),
    params.child || freshRequested && !params.draft ? null : currentDraft(params.draft, "creation"),
    getI18n(),
    getCurrency(),
  ]);
  if (!purchaseAllowedFor(user?.email)) return <CreationPrelaunch user={user} isAdmin={isAdminEmail(user?.email)} />;
  const initialName = draft?.childProfile?.displayName ?? (params.name ?? "").slice(0, 24);
  const c = getContainer();
  const children = user ? await listFamilyChildren(c.db, user.id) : [];
  const preferred = params.child === "new" ? "" : params.child ?? draft?.familyChildId ?? "";
  const initialChildId = children.some(child => child.id === preferred) ? preferred : "";
  // A draft with a payment page already issued cannot change until that payment settles or is
  // closed, and a PayPlus page cannot be closed from here. Saving the name step would only show
  // CHECKOUT_IN_PROGRESS on every visit (Guy, 2026-12-13), so start a fresh adventure instead.
  // The open order keeps its own draft: a late payment still settles that draft.
  const paymentOpen = draft ? await hasOutstandingCheckout(c.db, draft.id) : false;
  const needsRestart = !!draft && await wizardDraftNeedsRestart(c.db, draft);
  const startsFresh = Boolean(params.child) || freshRequested || paymentOpen || needsRestart;
  // The same terms the save will apply: this draft's, or a new one for a fresh adventure.
  const continuing = startsFresh ? null : draft;
  const levels = await searchLevelTerms(c, continuing);
  // Choosing another child in the form starts a new draft on save (the action drops a draft
  // that already has a different child), so the form also needs a new draft's terms.
  const fresh = continuing?.childProfileId ? await searchLevelTerms(c, null) : levels;
  const savedLevel = (needsRestart ? draft : continuing)?.searchLevel;
  const initialLevel = isSearchLevel(savedLevel) && (!needsRestart || levels.allowedLevels.includes(savedLevel)) ? savedLevel : null;
  const form = <NameForm draftGameId={continuing?.id} initialName={params.child === "new" ? "" : initialName} initialAge={params.child ? null : draft?.childProfile?.ageYears} children={children} initialChildId={initialChildId} fresh={startsFresh}
    levelChoice={levels.asked} freshLevelChoice={fresh.asked} allowedLevels={levels.allowedLevels} freshAllowedLevels={fresh.allowedLevels} initialLevel={initialLevel}
    draftChild={continuing?.childProfileId ? { familyChildId: continuing.familyChildId ?? "" } : null} />;
  // The price and the refund are known before a name or a photo is given.
  const offer = <>{tf(t.common.offerPrice, { price: gamePriceLabel(currency, locale) })}<br />{t.common.offerRefund}</>;
  return (
    <CreateFrame step={0} title={t.create.name.title} lead={offer} user={user} isAdmin={isAdminEmail(user?.email)}>
      {needsRestart && draft?.childProfile ? <><Notice kind="info">
        <p>{t.create.name.resumeUpdatedDraft}</p>
        {paymentOpen ? <LinkButton href={checkoutCloseHref(draft.id)} variant="ghost">{t.worldPurchase.managePayment}</LinkButton> : null}
      </Notice>{form}</> : form}
    </CreateFrame>
  );
}
