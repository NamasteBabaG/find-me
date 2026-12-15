import { cookies, headers } from "next/headers";
import { cache } from "react";
import { adminEmails } from "@/lib/env";
import { getContainer, type Container } from "@/services/container";
import { userFromSession } from "@/services/auth.service";

/** Next.js glue for cookies. Everything else lives in services. */
export const SESSION_COOKIE = "findme_session";
export const DRAFT_COOKIE = "findme_draft";
// Deduplicate authentication within one server render, keyed by the actual
// cookie so setting/clearing a session in an action never returns an old user.
const sessionUser = cache((token: string) => userFromSession(getContainer(), token));

export async function currentUser(readContext?: Pick<Container, "db">) {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  // Asset diagnostics revalidate after storage I/O, including session revocation.
  if (readContext) return userFromSession(readContext, token);
  try {
    return await sessionUser(token);
  } catch (err) {
    // No database (or a broken one) must not take the public pages down: treat the visitor as signed out.
    console.warn("[session] lookup failed:", err instanceof Error ? err.message.split("\n")[0] : err);
    return null;
  }
}

export function isAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email) && adminEmails().includes((email as string).toLowerCase());
}

export async function currentAdmin() {
  const user = await currentUser();
  return user && isAdminEmail(user.email) ? user : null;
}

export async function draftTokenFromCookie(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(DRAFT_COOKIE)?.value ?? null;
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires: expiresAt });
}

export async function clearSessionCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

export async function setDraftCookie(token: string): Promise<void> {
  const jar = await cookies();
  jar.set(DRAFT_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 7 });
}

export async function clearDraftCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(DRAFT_COOKIE);
}

export async function requestHeaders(): Promise<Record<string, string | undefined>> {
  const h = await headers();
  const out: Record<string, string | undefined> = {};
  h.forEach((v, k) => (out[k] = v));
  return out;
}
