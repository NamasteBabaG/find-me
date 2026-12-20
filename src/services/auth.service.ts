import { withTransactionRetry } from "@/infra/db/retry-write-conflict";
import type { Prisma } from "@prisma/client";
import { hashToken, newId, newSecretToken } from "@/lib/ids";
import type { Container } from "./container";
import { magicLinkEmail } from "./email/templates";
import { audit } from "./audit.service";
import type { Locale } from "@/i18n/config";

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

/** Soft account: the purchase email creates the user silently. */
export async function ensureUser(c: Container, rawEmail: string) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new Error("invalid email");
  try {
    return await c.db.user.upsert({ where: { email }, create: { id: newId("usr"), email }, update: {} });
  } catch (error) {
    // Concurrent first checkouts can race on the same normalized address.
    // Only an actual matching account resolves that unique-key conflict.
    if (!(error instanceof Error && "code" in error && error.code === "P2002")) throw error;
    const existing = await c.db.user.findUnique({ where: { email } });
    if (!existing || existing.email !== email) throw error;
    return existing;
  }
}

export async function createMagicLink(c: Container, userId: string, next = "/library"): Promise<string> {
  const token = newSecretToken();
  await c.db.magicLinkToken.create({
    data: { id: newId("mlt"), userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + MAGIC_LINK_TTL_MS) },
  });
  const url = new URL("/auth/magic-link", c.appUrl);
  url.searchParams.set("token", token);
  url.searchParams.set("next", next);
  return url.toString();
}

export async function requestMagicLink(c: Container, rawEmail: string, next = "/library", locale: Locale = "en"): Promise<{ ok: true } | { ok: false; reason: string }> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) return { ok: false, reason: locale === "he" ? "כתובת המייל לא נראית תקינה." : "That email address doesn't look right." };
  const user = await ensureUser(c, email);
  await c.db.user.update({ where: { id: user.id }, data: { locale } });
  const link = await createMagicLink(c, user.id, next);
  await c.email.send(magicLinkEmail({ to: email, link, locale }));
  return { ok: true };
}

/** Read-only account disclosure to the holder of an unexpired sign-in capability.
 * Opening a link (including an email scanner) must never spend it or sign in. */
export async function inspectMagicLink(c: Container, token: string): Promise<{ email: string } | null> {
  if (!token || token.length > 256) return null;
  const record = await c.db.magicLinkToken.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { usedAt: true, expiresAt: true, user: { select: { email: true } } },
  });
  if (!record || record.usedAt || record.expiresAt.getTime() <= Date.now()) return null;
  return { email: record.user.email };
}

/**
 * Spend a sign-in link, once.
 *
 * "Read it, check `usedAt`, then write `usedAt`" is not once: two deliveries of
 * the same link — a mail client prefetching while the parent taps, a double
 * tap — both read `usedAt: null`, both passed, and both got a session. The
 * claim is now the write itself: only the request whose conditional update
 * changes exactly one row may continue, and the session it creates commits
 * with that claim, so a failure halfway cannot burn the link without signing
 * anybody in.
 */
export async function consumeMagicLink(c: Container, token: string): Promise<{ sessionToken: string; userId: string; expiresAt: Date } | null> {
  const record = await c.db.magicLinkToken.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) return null;
  return withTransactionRetry(c.db, async (tx) => {
    const now = new Date();
    const claimed = await tx.magicLinkToken.updateMany({ where: { id: record.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (claimed.count !== 1) return null;
    const session = await createSession(c, record.userId, tx);
    await tx.user.update({ where: { id: record.userId }, data: { lastLoginAt: now } });
    await audit(c, { type: "USER", id: record.userId }, "login:magic-link", "User", record.userId, undefined, tx);
    return { ...session, userId: record.userId };
  });
}

/** Enough of a client to open a session, so a sign-in can commit with the claim that allowed it. */
type SessionDb = Pick<Prisma.TransactionClient, "session">;

export async function createSession(c: Container, userId: string, db: SessionDb = c.db): Promise<{ sessionToken: string; expiresAt: Date }> {
  const sessionToken = newSecretToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.session.create({ data: { id: newId("ses"), userId, tokenHash: hashToken(sessionToken), expiresAt } });
  return { sessionToken, expiresAt };
}

export async function userFromSession(c: Pick<Container, "db">, sessionToken: string | undefined | null) {
  if (!sessionToken) return null;
  const session = await c.db.session.findUnique({ where: { tokenHash: hashToken(sessionToken) }, include: { user: true } });
  if (!session || session.expiresAt.getTime() < Date.now()) return null;
  return session.user;
}

export async function destroySession(c: Container, sessionToken: string | undefined | null): Promise<void> {
  if (!sessionToken) return;
  await c.db.session.deleteMany({ where: { tokenHash: hashToken(sessionToken) } });
}
