import { notFound } from "next/navigation";
import { env } from "@/lib/env";
import { requireQaAccess } from "@/lib/server/qa-access";
import { getI18n } from "@/i18n/server";
import { afterCopy } from "@/i18n/dictionaries/afterplay";
import { publicBeachDemo } from "../../../../content/demo/beach-v1";
import { emptyProgress } from "@/domain/game/progress";
import { picture } from "@/domain/game/afterplay";
import { SavedBoardCheck } from "./SavedBoardCheck";
import { qaAfterplay } from "@/services/qa-afterplay";
import { summarizeWorlds } from "@/domain/adventure/summary";
import { guestWorldConfig } from "@/domain/guest-sharing";
import { GameShell } from "@/game/components/GameShell";
import { LinkButton } from "@/ui/Button";
import { AdventureCard } from "@/app/family/FamilyCards";
import "@/app/family/family.css";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default async function AfterplayReview({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; games?: string }>;
}) {
  if (env().APP_ENV !== "qa") notFound();
  await requireQaAccess();
  const { locale, t } = await getI18n();
  const copy = afterCopy[locale];
  const { view, games } = await searchParams;
  if (view === "board") {
    // Standalone QA check. Keep this board out of every family game and shared world.
    const saved = publicBeachDemo(locale);
    const board = picture(saved.scenes[0]!, emptyProgress(saved.gameId));
    if (!board) notFound();
    return <SavedBoardCheck board={board} locale={locale} />;
  }
  const { config, finds, world } = qaAfterplay(locale, view === "before");
  const base = "/qa/afterplay";
  if (view === "map" || view === "before" || view === "friend") {
    const friend = view === "friend";
    return (
      <GameShell
        key={view + games}
        readOnlyPreview
        skipGift
        sampleRole={friend ? "friend" : "parent"}
        config={friend ? guestWorldConfig(config, world.slug) : config}
        initialAlbum={{ finds, discoveries: [] }}
        initialGames={view === "map" && games === "1"}
        parentZoneHref={friend ? undefined : base}
      />
    );
  }
  const book = {
    boards: config.scenes.map((s) => ({
      boardSlug: s.slug,
      targetIds: s.targets.map((t) => t.id),
    })),
  };
  const worlds = summarizeWorlds(config, { book, finds });
  const adventure = {
    gameId: config.gameId,
    title: world.name,
    ready: true,
    tracked: true,
    worlds,
    shareableWorldSlugs: [],
    afterplayWorlds: [world.slug],
  };
  return (
    <main
      className="fm-container family"
      style={{ maxWidth: "var(--container-mid)" }}
    >
      <header className="family-hero">
        <img width={64} height={64} alt="" src="/og/logo.png" />
        <div className="family-hero__copy">
          <h1>{copy.sampleTitle}</h1>
          <p>{copy.sampleSubtitle}</p>
        </div>
      </header>
      <AdventureCard
        sample
        adventure={adventure}
        locale={locale}
        child={{ ...config.child, id: "sample", adventures: [adventure] }}
        t={t}
        eager
      />
      <nav
        style={{
          display: "flex",
          gap: "var(--space-2)",
          flexWrap: "wrap",
          justifyContent: "center",
        }}
      >
        <LinkButton href={base + "?view=before"} variant="secondary">
          {copy.sampleBefore}
        </LinkButton>
        <LinkButton href={base + "?view=friend"} variant="secondary">
          {copy.sampleFriend}
        </LinkButton>
        <LinkButton href={"/" + locale + "#extra-games"} variant="sea">
          {copy.sampleSite}
        </LinkButton>
        <LinkButton href="/family" variant="ghost" prefetch={false}>
          {copy.sampleFamily}
        </LinkButton>
      </nav>
    </main>
  );
}
