import { Router } from "express";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { adminLoginRateLimit } from "../middlewares/admin-auth.js";
import { setAdminSessionCookie } from "../middlewares/admin-session.js";

export const googleAuthRouter = Router();
const cookie = "boblost_google_state";
const path = "/api/admin/session/google";
function config() {
  const clientId = process.env.GOOGLE_CLIENT_ID, clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirect = process.env.GOOGLE_REDIRECT_URI;
  const allowed = (process.env.GOOGLE_ALLOWED_EMAILS ?? "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  const key = process.env.SESSION_SECRET;
  if (!clientId || !clientSecret || !redirect || !allowed.length || !key || key.length < 32) return null;
  let url: URL;
  try { url = new URL(redirect); } catch { return null; }
  if (url.protocol !== "https:" || url.pathname !== path + "/callback" || url.search || url.hash) return null;
  return { clientId, clientSecret, redirect, allowed, key };
}
function sign(payload: string, key: string) { return createHmac("sha256", key).update("google-oauth:" + payload).digest("base64url"); }
const opts = { path, httpOnly: true, secure: true, sameSite: "lax" as const };
googleAuthRouter.get("/available", (_req, res) => { res.setHeader("Cache-Control", "no-store"); res.json({ enabled: Boolean(config()) }); });
googleAuthRouter.get("/start", adminLoginRateLimit, (_req, res) => {
  const cfg = config();
  if (!cfg) { res.status(503).json({ error: "Login Google não configurado." }); return; }
  const state = randomBytes(32).toString("base64url"), verifier = randomBytes(32).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ state, verifier, exp: Date.now() + 300_000 })).toString("base64url");
  res.cookie(cookie, payload + "." + sign(payload, cfg.key), { ...opts, maxAge: 300_000 });
  res.setHeader("Cache-Control", "no-store");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: cfg.redirect, response_type: "code",
    scope: "openid email", state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", prompt: "select_account" }).toString();
  res.redirect(url.href);
});
googleAuthRouter.get("/callback", adminLoginRateLimit, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.clearCookie(cookie, opts);
  const cfg = config();
  try {
    const value = req.headers.cookie?.split(";").map(s => s.trim()).find(s => s.startsWith(cookie + "="))?.slice(cookie.length + 1);
    if (!cfg || !value || typeof req.query.code !== "string" || typeof req.query.state !== "string") throw new Error("Invalid callback");
    const [payload, sig] = value.split(".");
    if (!payload || !sig) throw new Error("Invalid state");
    const expected = Buffer.from(sign(payload, cfg.key)), actual = Buffer.from(sig);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new Error("Invalid state");
    const data = z.object({ state: z.string(), verifier: z.string(), exp: z.number() }).parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
    if (data.exp < Date.now() || data.state !== req.query.state) throw new Error("Invalid state");
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: req.query.code, client_id: cfg.clientId, client_secret: cfg.clientSecret,
        redirect_uri: cfg.redirect, grant_type: "authorization_code", code_verifier: data.verifier }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!tokenResponse.ok) throw new Error("Token exchange failed");
    const { access_token } = z.object({ access_token: z.string().min(1) }).parse(await tokenResponse.json());
    const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: "Bearer " + access_token }, signal: AbortSignal.timeout(15_000),
    });
    if (!profileResponse.ok) throw new Error("UserInfo failed");
    const profile = z.object({ sub: z.string().min(1), email: z.string().email(), email_verified: z.literal(true) }).parse(await profileResponse.json());
    if (!cfg.allowed.includes(profile.email.toLowerCase())) throw new Error("Account not authorized");
    await setAdminSessionCookie(res);
    res.redirect("/");
  } catch {
    // No credentials, OAuth codes, profile or access tokens in logs.
    res.redirect("/?login=denied");
  }
});
