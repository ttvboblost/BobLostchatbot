import { timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import { hasValidAdminSession } from "./admin-session.js";
import { isOwnerDeviceTokenValid, ownerAppOnly } from "../lib/owner-device.js";

const requestCounts = new Map<string, { count: number; resetsAt: number }>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS = 900; // allows authenticated status polling
const LOGIN_WINDOW_MS = 60 * 1000;
const MAX_LOGIN_REQUESTS = 10;
const loginRequestCounts = new Map<string, { count: number; resetsAt: number }>();

export function isAdminTokenValid(candidate: string): boolean {
  const expected = process.env["ADMIN_TOKEN"];
  if (!expected || expected.length < 32 || !candidate) return false;

  const candidateBytes = Buffer.from(candidate);
  const expectedBytes = Buffer.from(expected);
  return (
    candidateBytes.length === expectedBytes.length &&
    timingSafeEqual(candidateBytes, expectedBytes)
  );
}

export const adminRateLimit: RequestHandler = (req, res, next) => {
  const now = Date.now();
  const key = req.ip ?? "unknown";
  const current = requestCounts.get(key);

  if (!current || current.resetsAt <= now) {
    requestCounts.set(key, { count: 1, resetsAt: now + WINDOW_MS });
    next();
    return;
  }

  current.count += 1;
  if (current.count > MAX_REQUESTS) {
    res.status(429).json({
      success: false,
      error: { code: "RATE_LIMITED", message: "Limite de requisições excedido." },
    });
    return;
  }

  if (requestCounts.size > 5000) {
    for (const [clientIp, entry] of requestCounts) {
      if (entry.resetsAt <= now) requestCounts.delete(clientIp);
    }
  }
  next();
};

export const adminLoginRateLimit: RequestHandler = (req, res, next) => {
  const now = Date.now();
  const key = req.ip ?? "unknown";
  for (const [ip, entry] of loginRequestCounts) if (entry.resetsAt <= now) loginRequestCounts.delete(ip);
  const current = loginRequestCounts.get(key);
  if (!current || current.resetsAt <= now) {
    loginRequestCounts.set(key, { count: 1, resetsAt: now + LOGIN_WINDOW_MS });
    next();
    return;
  }
  current.count += 1;
  if (current.count > MAX_LOGIN_REQUESTS) {
    res.status(429).json({
      success: false,
      error: { code: "RATE_LIMITED", message: "Limite de tentativas excedido." },
    });
    return;
  }
  next();
};

export const requireAdmin: RequestHandler = async (req, res, next) => {
  if (ownerAppOnly() && process.env.NODE_ENV === "production" && !req.secure) {
    res.status(403).json({ success: false, error: { code: "HTTPS_REQUIRED", message: "Use HTTPS." } });
    return;
  }
  const authorization = req.header("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);

  if (
    !(match && (isAdminTokenValid(match[1] ?? "") || await isOwnerDeviceTokenValid(match[1] ?? ""))) &&
    (ownerAppOnly() || !(await hasValidAdminSession(req)))
  ) {
    res.status(401).json({
      success: false,
      error: { code: "UNAUTHORIZED", message: "Autenticação administrativa necessária." },
    });
    return;
  }

  next();
};
