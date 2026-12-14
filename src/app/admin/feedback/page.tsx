import Link from "next/link";
import { feedbackChoices } from "@/domain/feedback";
import { feedbackCopy } from "@/i18n/feedback";
import { getI18n } from "@/i18n/server";
import { requireAdmin } from "@/lib/server/require-admin";
import { getContainer } from "@/services/container";

export default async function FeedbackDashboard() {
  await requireAdmin();
  const { locale } = await getI18n();
  const copy = feedbackCopy[locale];
  const db = getContainer().db.feedbackResponse;
  const active = { game: { deletedAt: null } };
  const [sent, answered, completed, unknown, responses, likeness, creation, difficulty, extras, more] = await Promise.all([
    db.count({ where: { ...active, sentAt: { not: null } } }),
    db.count({ where: { ...active, answeredAt: { not: null } } }),
    db.count({ where: { ...active, completedAt: { not: null } } }),
    db.count({ where: { ...active, sentAt: null } }),
    db.findMany({
      where: { ...active, OR: [{ change: { not: null } }, { contact: true }] },
      select: { gameId: true, change: true, contact: true }, orderBy: { updatedAt: "desc" }, take: 100,
    }),
    db.groupBy({ by: ["likeness"], where: active, _count: { _all: true } }),
    db.groupBy({ by: ["creation"], where: active, _count: { _all: true } }),
    db.groupBy({ by: ["difficulty"], where: active, _count: { _all: true } }),
    db.groupBy({ by: ["extras"], where: active, _count: { _all: true } }),
    db.groupBy({ by: ["more"], where: active, _count: { _all: true } }),
  ]);
  const distributions = {
    likeness: likeness.map(row => [row.likeness, row._count._all] as const),
    creation: creation.map(row => [row.creation, row._count._all] as const),
    difficulty: difficulty.map(row => [row.difficulty, row._count._all] as const),
    extras: extras.map(row => [row.extras, row._count._all] as const),
    more: more.map(row => [row.more, row._count._all] as const),
  };
  return <div className="fm-stack fm-stack--4">
    <h1>{copy.admin}</h1>
    <dl>
      <div><dt>{copy.sent}</dt><dd>{sent}</dd></div>
      <div><dt>{copy.answered}</dt><dd>{answered}</dd></div>
      <div><dt>{copy.completed}</dt><dd>{completed}</dd></div>
      <div><dt>{copy.unknown}</dt><dd>{unknown}</dd></div>
    </dl>
    {(Object.keys(feedbackChoices) as (keyof typeof feedbackChoices)[]).map(key => {
      const counts = new Map<string | null, number>(distributions[key]);
      const labels: Record<string, string> = key === "likeness" ? copy.likenessSummary : copy[`${key}Choices`];
      return <section className="fm-card fm-card--pad-3" key={key}>
        <h2>{copy.topics[key]}</h2>
        <dl>{feedbackChoices[key].map(choice => (
          <div key={choice}><dt>{labels[choice]}</dt><dd>{counts.get(choice) ?? 0}</dd></div>
        ))}</dl>
      </section>;
    })}
    <section className="fm-stack fm-stack--3">
      <h2>{copy.change}</h2>
      {responses.map(row => <article className="fm-card fm-card--pad-3" key={row.gameId}>
        {row.change ? <p>{row.change}</p> : null}
        {row.contact ? <p>{copy.contact}</p> : null}
        <Link href={`/admin/orders/${encodeURIComponent(row.gameId)}`}>{copy.game} {row.gameId}</Link>
      </article>)}
    </section>
  </div>;
}
