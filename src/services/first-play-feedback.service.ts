import { withTransactionRetry } from "../infra/db/retry-write-conflict";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { feedbackChoices, firstPlayFeedbackWindow, likenessInput, type FeedbackAnswers, type Likeness } from "@/domain/feedback";
import { hmacSign, hmacVerify } from "@/lib/ids";
import type { env } from "@/lib/env";
import { isLocale } from "@/i18n/config";
import type { Container } from "./container";
import { firstPlayFeedbackEmail } from "./email/templates";

const minute = 60_000;
const linkLifetime = 30 * 24 * 60 * minute;
/** The feedback mail, and the gift-opened mail to the buyer, go out no sooner than this after the first play. */
export const FIRST_PLAY_DELAY_MS = 24 * 60 * minute;
const capabilityInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reply"), gameId: z.string().max(128), expires: z.number().int(), choice: likenessInput.optional() }),
  z.object({ kind: z.literal("optout"), ownerId: z.string().max(128), expires: z.number().int() }),
]);
type Capability = z.infer<typeof capabilityInput>;
const purpose = "first-play-feedback-v1:";

export const feedbackActivation = (settings: ReturnType<typeof env>, mailProvider: string) =>
  parentMailActivation(settings.FIRST_PLAY_FEEDBACK_FROM, settings, mailProvider);

/** Mail that is not about an order goes out only from the real shop, and only from the time set for it. */
export function parentMailActivation(from: string | undefined, settings: ReturnType<typeof env>, mailProvider: string): Date | null {
  if (!from || settings.APP_ENV !== "production" || settings.PAYPLUS_ENVIRONMENT !== "live"
    || settings.PAYMENT_PROVIDER !== "payplus" || mailProvider !== "resend") return null;
  const db = URL.canParse(settings.DATABASE_URL) ? new URL(settings.DATABASE_URL) : null;
  if (!db || !["postgresql:", "postgres:"].includes(db.protocol)) return null;
  // The production qualification gate pins the schema to app.
  const schemas = db.searchParams.getAll("schema");
  return schemas.length === 1 && schemas[0] === "app" ? new Date(from) : null;
}

export function feedbackToken(secret: string, value: Capability): string {
  const data = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${data}.${hmacSign(purpose + data, secret)}`;
}

/** One opt-out covers every mail that is not about an order or a finished game. */
export const optOutLink = (c: Container, ownerId: string, now: number) =>
  new URL(`/feedback/${feedbackToken(c.secret, { kind: "optout", ownerId, expires: now + linkLifetime })}`, c.appUrl).href;

export function readFeedbackToken(secret: string, token: string, now = Date.now()): Capability | null {
  const [data, signature, trailing] = token.split(".");
  if (!data || !signature || trailing !== undefined || token.length > 1024 || !hmacVerify(purpose + data, signature, secret)) return null;
  try {
    const parsed = capabilityInput.safeParse(JSON.parse(Buffer.from(data, "base64url").toString("utf8")));
    return parsed.success && parsed.data.expires > now ? parsed.data : null;
  } catch {
    return null;
  }
}

function playableGame(gameId: string): Prisma.GameWhereInput {
  return { id: gameId, deletedAt: null, status: { in: ["READY", "DELIVERED"] }, ownerId: { not: null } };
}

export async function feedbackForToken(c: Container, token: string) {
  const capability = readFeedbackToken(c.secret, token);
  if (capability?.kind !== "reply") return null;
  const game = await c.db.game.findFirst({
    where: { ...playableGame(capability.gameId), feedback: { isNot: null } },
    select: { locale: true, childProfile: { select: { displayName: true } },
      feedback: { select: { likeness: true, completedAt: true } } },
  });
  return game?.feedback && game.childProfile ?
    { capability, game, response: game.feedback, childName: game.childProfile.displayName } : null;
}

export async function saveFeedback(c: Container, token: string, values?: FeedbackAnswers): Promise<boolean> {
  const capability = readFeedbackToken(c.secret, token);
  if (capability?.kind !== "reply") return false;
  const likeness = values?.likeness ?? capability.choice;
  if (!likeness) return false;
  const now = new Date();
  const changed = await withTransactionRetry(c.db, async tx => {
    // Use the same parent row as the soft-delete fence before storing a response.
    const game = await tx.game.updateMany({ where: playableGame(capability.gameId), data: { deletedAt: null } });
    if (!game.count) return null;
    const first = await tx.feedbackResponse.updateMany({
      where: { gameId: capability.gameId, answeredAt: null }, data: { answeredAt: now },
    });
    const completion = values ? await tx.feedbackResponse.updateMany({
      where: { gameId: capability.gameId, completedAt: null }, data: { completedAt: now },
    }) : null;
    const row = await tx.feedbackResponse.updateMany({
      where: { gameId: capability.gameId },
      data: {
        likeness,
        ...(values && {
          creation: values.creation ?? null, difficulty: values.difficulty ?? null, extras: values.extras ?? null,
          more: values.more ?? null, change: values.change || null, contact: values.contact,
        }),
      },
    });
    return row.count ? { first: first.count === 1, completed: completion?.count === 1 } : null;
  });
  if (changed?.first) c.analytics.track("feedback_answered", { likeness });
  if (changed?.completed && values) {
    c.analytics.track("feedback_completed", { likeness, creation: values.creation, difficulty: values.difficulty,
      extras: values.extras, more: values.more });
  }
  return !!changed;
}

export async function unsubscribeFeedback(c: Container, token: string): Promise<boolean> {
  const capability = readFeedbackToken(c.secret, token);
  if (capability?.kind !== "optout") return false;
  const changed = await c.db.user.updateMany({ where: { id: capability.ownerId, feedbackOptOutAt: null }, data: { feedbackOptOutAt: new Date() } });
  return changed.count > 0 || !!await c.db.user.findUnique({ where: { id: capability.ownerId }, select: { id: true } });
}

function eligibleFeedback(earliestPlay: Date, now: Date, excludedEmails: string[]): Prisma.GameWhereInput {
  const firstScene = { eventType: "scene_started" };
  // Guy, 14.12: a day after the first real play (the first scene_started), never before. A mark that falls
  // outside the Israel daytime window waits for the next 09:00 (the sweep only runs inside it).
  const until = new Date(+now - FIRST_PLAY_DELAY_MS);
  const quietSince = new Date(+now - 30 * minute);
  return {
    status: { in: ["READY", "DELIVERED"] }, deletedAt: null, paidAt: { not: null }, feedback: { is: null },
    owner: { is: { feedbackOptOutAt: null, email: { notIn: excludedEmails } } },
    childProfile: { is: { deletedAt: null } },
    orders: { some: { provider: "payplus", paymentStatus: "PAID", paidAt: { not: null }, refundedAt: null } },
    playSessions: {
      some: { events: { some: { ...firstScene, createdAt: { gte: earliestPlay, lte: until } } } },
      none: { events: { some: { OR: [{ ...firstScene, createdAt: { lt: earliestPlay } }, { createdAt: { gt: quietSince } }] } } },
    },
  };
}

export async function sweepFirstPlayFeedback(c: Container, options: {
  earliestPlay: Date; deadlineAt: number; excludedEmails: string[]; now?: () => Date;
}): Promise<void> {
  const clock = options.now ?? (() => new Date());
  const now = clock();
  if (+now + 7000 > options.deadlineAt || !firstPlayFeedbackWindow(now)) return;

  const games = await c.db.game.findMany({
    where: eligibleFeedback(options.earliestPlay, now, options.excludedEmails),
    select: { id: true }, orderBy: [{ paidAt: "asc" }, { id: "asc" }], take: 4,
  });
  for (const { id } of games) {
    const at = clock();
    if (+at + 7000 > options.deadlineAt || !firstPlayFeedbackWindow(at)) break;
    const game = await withTransactionRetry(c.db, async tx => {
      // Claim the current eligibility, including recent activity and opt-out.
      const where = { ...eligibleFeedback(options.earliestPlay, at, options.excludedEmails), id };
      const locked = await tx.game.updateMany({ where, data: { deletedAt: null } });
      if (!locked.count) return null;
      const candidate = await tx.game.findUnique({
        where: { id }, select: { locale: true, giftJson: true,
          owner: { select: { id: true, email: true } }, childProfile: { select: { displayName: true } } },
      });
      if (!candidate?.owner || !candidate.childProfile) return null;
      await tx.feedbackResponse.create({ data: { gameId: id, claimedAt: at } });
      return { ...candidate, owner: candidate.owner, childProfile: candidate.childProfile };
    }).catch(error => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
      throw error;
    });
    if (!game) continue;

    const base = { gameId: id, expires: +at + linkLifetime };
    const link = (capability: Capability) => new URL(`/feedback/${feedbackToken(c.secret, capability)}`, c.appUrl).href;
    const choices = Object.fromEntries(feedbackChoices.likeness.map(choice => [
      choice, link({ ...base, kind: "reply", choice }),
    ])) as Record<Likeness, string>;
    const message = firstPlayFeedbackEmail({
      to: game.owner.email, childName: game.childProfile.displayName,
      locale: isLocale(game.locale) ? game.locale : "en",
      links: game.giftJson ? { gift: link({ ...base, kind: "reply" }) } : { choices },
      unsubscribe: optOutLink(c, game.owner.id, +at),
    });
    const stillEligible = await c.db.game.count({
      where: { ...eligibleFeedback(options.earliestPlay, clock(), options.excludedEmails),
        id, feedback: { is: { claimedAt: at, sentAt: null, failedAt: null } },
      },
    });
    if (!stillEligible || !firstPlayFeedbackWindow(clock())) {
      await c.db.feedbackResponse.deleteMany({ where: { gameId: id, claimedAt: at, answeredAt: null } });
      continue;
    }
    // A timeout can mean that the transport accepted the email. Keep the
    // durable claim in that case, so a later cron never sends a second mail.
    try {
      await c.email.send({ ...message, idempotencyKey: `first-play-feedback/${id}` }, { deadlineAt: options.deadlineAt });
    } catch {
      await c.db.feedbackResponse.updateMany({ where: { gameId: id }, data: { failedAt: clock() } });
      continue;
    }
    const recorded = await c.db.feedbackResponse.updateMany({ where: { gameId: id }, data: { sentAt: clock() } });
    if (recorded.count) c.analytics.track("feedback_email_sent", {});
  }
}
