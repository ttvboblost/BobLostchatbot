import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { and, eq, gt, lt } from "drizzle-orm";
import { adminSessionsTable, db } from "@workspace/db";

export const ADMIN_SESSION_COOKIE_NAME = "boblost_admin_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function readCookieValue(cookieHeader: string | undefined): string | null {
  for (const part of cookieHeader?.split(";") ?? []) {
    const [name, value] = part.trim().split("=");
    if (name === ADMIN_SESSION_COOKIE_NAME && value && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
  }
  return null;
}
function cookieOptions() {
  return { path: "/api", httpOnly: true, sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production" || Boolean(process.env.REPLIT_DEV_DOMAIN) };
}
export async function getAdminSessionExpiry(req: { headers: { cookie?: string } }): Promise<string | null> {
  const value = readCookieValue(req.headers.cookie);
  if (!value) return null;
  const [session] = await db.select().from(adminSessionsTable)
    .where(and(eq(adminSessionsTable.idHash, hash(value)), gt(adminSessionsTable.expiresAt, new Date()))).limit(1);
  return session?.expiresAt.toISOString() ?? null;
}
export async function hasValidAdminSession(req: Request): Promise<boolean> {
  return Boolean(await getAdminSessionExpiry(req));
}
export async function setAdminSessionCookie(res: Response): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expiry = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
  await db.delete(adminSessionsTable).where(lt(adminSessionsTable.expiresAt, new Date()));
  await db.insert(adminSessionsTable).values({ idHash: hash(token), expiresAt: expiry });
  res.cookie(ADMIN_SESSION_COOKIE_NAME, token, { ...cookieOptions(), maxAge: SESSION_TTL_SECONDS * 1000 });
  return expiry.toISOString();
}
export async function revokeAdminSession(req: Request): Promise<void> {
  const value = readCookieValue(req.headers.cookie);
  if (value) await db.delete(adminSessionsTable).where(eq(adminSessionsTable.idHash, hash(value)));
}
export async function clearAdminSessionCookie(req: Request, res: Response): Promise<void> {
  await revokeAdminSession(req);
  res.clearCookie(ADMIN_SESSION_COOKIE_NAME, cookieOptions());
}
