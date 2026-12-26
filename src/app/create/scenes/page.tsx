
import { creationDraftHref, freshCreationDraftHref } from "@/domain/creation-draft";
import { redirect } from "next/navigation";
import { getContainer } from "@/services/container";
import { sceneVersionForLevel, searchLevelTerms, worldsForDraft } from "@/services/create-flow.service";
import { storedSearchLevel } from "@/domain/search-level";
import { currentUser, isAdminEmail } from "@/lib/server/session";
import { PACKAGES, isPackageTier } from "@/domain/package";
import { boardSlugs } from "@/domain/world";
import { getI18n } from "@/i18n/server";
import { pick, tf } from "@/i18n";
import { CreateFrame } from "../CreateLayout";
import { currentDraft } from "@/lib/server/current-draft";
import { wizardDraftNeedsRestart } from "@/services/generation/image26-enrollment";
import { ScenePicker } from "./ScenePicker";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t.create.scenes.title };
}

/** Which worlds. Each one brings its nine boards, so this step counts journeys, not boards. */
export default async function CreateScenesPage({ searchParams }: { searchParams: Promise<{ draft?: string }> }) {
  const params = await searchParams;
  const c = getContainer();
  const [user, draft, { t, locale }] = await Promise.all([currentUser(), currentDraft(params?.draft, "creation"), getI18n()]);
  if (!draft?.childProfile) redirect(creationDraftHref("name", params?.draft));
  if (await wizardDraftNeedsRestart(c.db, draft)) redirect(freshCreationDraftHref(draft.id));
  // A refused upload is never stored, but the draft waits for a fitting photo: an earlier one does not carry it on.
  if (!draft.childProfile.originalPhotoAssetId || draft.status === "PHOTO_REJECTED") redirect(creationDraftHref("photo", draft.id));
  // There is no package step: a new adventure starts with one world, which this
  // step settles when the parent picks it. A draft that has a package keeps it.
  const want = PACKAGES[draft.packageTier && isPackageTier(draft.packageTier) ? draft.packageTier : "ONE_WORLD"].worldCount;
  const level = storedSearchLevel(draft.searchLevel);
  const version = sceneVersionForLevel(draft.styleVersion, level);
  const terms = await searchLevelTerms(c, draft);
  if (version === null || terms.stale && !terms.openPayment) redirect(creationDraftHref("name", params?.draft));
  const worlds = await worldsForDraft(c, draft.styleVersion, level, draft.id);
  // The note compares the public catalogues. Only the selectable cards above
  // use the draft's authority, which is valid for exactly one level.
  const explorersOnly: string[] = [];
  if (level === "detectives") {
    const [explorers, detectives] = await Promise.all([
      worldsForDraft(c, draft.styleVersion, "explorers"),
      worldsForDraft(c, draft.styleVersion, "detectives"),
    ]);
    for (const world of explorers) {
      if (!detectives.some(d => d.slug === world.slug)) explorersOnly.push(pick(world.name, locale));
    }
  }
  const heldBoards = new Set(draft.scenes.map((s) => s.sceneSlug));
  const chosen = worlds.filter((w) => boardSlugs(w).every((slug) => heldBoards.has(slug)));

  // Nothing to choose: the draft already holds every world there is. Rendering a
  // page must never write, so we only skip ahead when the draft is already
  // complete; otherwise the picker posts it.
  if (worlds.length === want && chosen.length === want) redirect(creationDraftHref("checkout", draft.id));

  // The emblem stands for the world on the card; its boards stay hidden until the child plays.
  const options = worlds.map((w) => ({ slug: w.slug, name: pick(w.name, locale), tagline: pick(w.tagline, locale) }));
  return (
    <CreateFrame width="mid" step={2} title={t.create.scenes.title} user={user} isAdmin={isAdminEmail(user?.email)}>
      <ScenePicker draftGameId={draft.id} note={explorersOnly.length ? tf(t.create.scenes.explorersOnly, { worlds: explorersOnly.join(", ") }) : undefined} key={`${want}:${chosen.map(w => w.slug).join(",")}`} scenes={options} want={want} preselected={chosen.map((w) => w.slug)} />
    </CreateFrame>
  );
}
