
import { checkoutCloseHref, creationDraftHref, freshCreationDraftHref } from "@/domain/creation-draft";
import { redirect } from "next/navigation";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import { getI18n } from "@/i18n/server";
import { tf } from "@/i18n";
import { CreateFrame } from "../CreateLayout";
import { currentDraft } from "@/lib/server/current-draft";
import { PhotoUploader } from "./PhotoUploader";
import { getContainer } from "@/services/container";
import { wizardDraftNeedsRestart, wizardRequiresFaceCrop } from "@/services/generation/image26-enrollment";
import { hasOutstandingCheckout } from "@/services/draft-checkout-lock";
import { worldPurchaseDraftHref, worldPurchaseHref, worldPurchaseReturnHref, worldPurchaseSignInHref } from "@/domain/world-purchase";
import { worldBySlug } from "@/services/world-catalog.service";
import { pick } from "@/i18n";
import { LinkButton } from "@/ui/Button";
import { parsePhotoCrop } from "@/domain/photo-frame";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.create.steps[1] };
}

export default async function CreatePhotoPage({ searchParams }: { searchParams: Promise<{ game?: string; draft?: string }> }) {
  const params = await searchParams;
  if (params.game && params.draft) redirect("/create");
  const [user, draft, { t, locale }] = await Promise.all([currentUser(), currentDraft(params.game ?? params.draft, params.draft ? "creation" : "world-purchase"), getI18n()]);
  if (params.game && !user) redirect(worldPurchaseSignInHref(worldPurchaseDraftHref(params.game, "photo")));
  if (!draft?.childProfile) redirect("/create");
  const { db } = getContainer();
  const name = draft.childProfile.displayName;
  const requireFaceCrop = await wizardRequiresFaceCrop(db, draft);
  const rejectedCode = draft.status === "PHOTO_REJECTED" ? (draft.lastError?.split(":")[0] ?? null) : null;
  // After a refusal the step asks for a new photo: an earlier saved one is not offered as a way past it.
  const hasPhoto = Boolean(draft.childProfile.originalPhotoAssetId) && draft.status !== "PHOTO_REJECTED";
  const intent = user && draft.ownerId === user.id ? await db.childWorldPurchase.findUnique({ where: { activeGameId: draft.id } }) : null;
  const purchase = intent && user && intent.ownerId === user.id && intent.familyChildId === draft.familyChildId ? intent : null;
  const restartHref = purchase ? worldPurchaseHref(purchase.familyChildId, purchase.worldSlug, purchase.returnGameId) : freshCreationDraftHref(draft.id);
  if (!requireFaceCrop && await wizardDraftNeedsRestart(db, draft)) {
    redirect(await hasOutstandingCheckout(db, draft.id) ? checkoutCloseHref(draft.id) : restartHref);
  }
  const suffix = `?game=${encodeURIComponent(draft.id)}`;
  const backHref = purchase ? worldPurchaseHref(purchase.familyChildId, purchase.worldSlug, purchase.returnGameId) : null;
  return (
    <CreateFrame step={1} title={tf(t.create.photo.title, { name })} user={user} isAdmin={isAdminEmail(user?.email)}>
      {purchase ? <div className="fm-stack fm-stack--2"><p className="fm-lead fm-center">{tf(t.worldPurchase.photoContext, { name, world: pick(worldBySlug(purchase.worldSlug).name, locale) })}</p><p className="fm-hint fm-center">{t.worldPurchase.photoNeeded}</p></div> : null}
      <PhotoUploader childName={name} hasPhoto={hasPhoto} rejectedCode={rejectedCode} requireFaceCrop={requireFaceCrop} restartHref={restartHref}
        saved={hasPhoto ? { src: purchase ? `/api/drafts/photo${suffix}` : `/api/drafts/photo?draft=${encodeURIComponent(draft.id)}`, crop: parsePhotoCrop(draft.childProfile.photoCropJson) } : undefined}
        {...(purchase ? { endpoint: `/api/drafts/photo${suffix}`, nextHref: `/checkout${suffix}` } : { endpoint: `/api/drafts/photo?draft=${encodeURIComponent(draft.id)}`, nextHref: creationDraftHref("scenes", draft.id) })} />
      {backHref ? <div className="fm-center"><LinkButton href={worldPurchaseReturnHref(purchase!.familyChildId, purchase!.returnGameId)} variant="ghost">{t.worldPurchase.back}</LinkButton></div> : null}
    </CreateFrame>
  );
}
