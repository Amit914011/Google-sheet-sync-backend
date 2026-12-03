import { Router } from "express";
import { z } from "zod";
import { AuthSession } from "../../models/AuthSession";
import { AuthUser } from "../../models/AuthUser";
import { hashPassword, hashSecret, randomSecret, verifyPassword } from "../../services/auth.service";
import { readCookie, requireAdmin, requireCsrf } from "../../middleware/auth.middleware";
import { asyncHandler } from "../../utils/asyncHandler";
import type { JwtService } from "../../services/jwt.service";
import { authCookieOptions, csrfCookieOptions, isHttpsRequest } from "../../services/cookie.service";

const LoginSchema = z.object({ identity: z.string().trim().min(1).max(254), password: z.string().min(1).max(1024) });
const RegistrationSchema = z.object({
  username: z.string().trim().toLowerCase().min(3).max(64).regex(/^[a-z0-9._-]+$/),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(12).max(1024)
    .refine((value) => /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value), "Password must include upper-case, lower-case, and numeric characters"),
});
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
type AuthOptions = {
  jwt?: JwtService | null;
  requireAdmin?: import("express").RequestHandler;
  trustProxy?: boolean;
  authCookieSameSite?: "lax" | "strict" | "none";
  authCookieDomain?: string;
};
const cookieOptions = (secure: boolean, options: AuthOptions) => authCookieOptions(secure, {
  trustProxy: options.trustProxy,
  sameSite: options.authCookieSameSite,
  domain: options.authCookieDomain,
}, SESSION_TTL_MS);
const csrfCookieOpts = (secure: boolean, options: AuthOptions) => csrfCookieOptions(secure, {
  trustProxy: options.trustProxy,
  sameSite: options.authCookieSameSite,
  domain: options.authCookieDomain,
}, SESSION_TTL_MS);
const setCsrfCookie = (res: import("express").Response, token: string, secure: boolean, options: AuthOptions) => res.cookie("gsa_csrf", token, csrfCookieOpts(secure, options));

export const createAuthRouter = (frontendUrl: string, options: AuthOptions = {}) => {
  const router = Router();
  const csrf = requireCsrf(frontendUrl);
  const requireAdminForRegistration = options.requireAdmin;

  router.get("/csrf", asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    let token = randomSecret();
    const sessionCookie = readCookie(req, "gsa_session");
    if (sessionCookie) {
      const session = await AuthSession.findOne({ sessionHash: hashSecret(sessionCookie), expiresAt: { $gt: new Date() } });
      if (session) {
        session.csrfHash = hashSecret(token);
        await session.save();
      }
    }
    setCsrfCookie(res, token, isHttpsRequest(req, options.trustProxy), options);
    res.json({ code: "OK", message: "CSRF token issued", data: { csrfToken: token } });
  }));

  router.post("/login", csrf, asyncHandler(async (req, res) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "VALIDATION_ERROR", message: "Enter a valid username/email and password", data: {} });
      return;
    }
    const identity = parsed.data.identity.toLowerCase();
    const user = await AuthUser.findOne({ $or: [{ username: identity }, { email: identity }] }).select("+passwordHash").lean();
    const valid = Boolean(user && user.active && user.role === "admin" && await verifyPassword(parsed.data.password, user.passwordHash));
    if (!valid || !user) {
      res.status(401).json({ code: "INVALID_CREDENTIALS", message: "Invalid username/email or password", data: {} });
      return;
    }

    const rawSession = randomSecret();
    const csrfToken = randomSecret();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    const session = await AuthSession.create({ sessionHash: hashSecret(rawSession), userId: user._id, csrfHash: hashSecret(csrfToken), expiresAt });
    const jwtToken = options.jwt ? await options.jwt.signAccessToken({ userId: String(user._id), sessionId: String(session._id) }) : null;
    res.cookie("gsa_session", rawSession, cookieOptions(isHttpsRequest(req, options.trustProxy), options));
    if (jwtToken) res.cookie("gsa_access", jwtToken, cookieOptions(isHttpsRequest(req, options.trustProxy), options));
    setCsrfCookie(res, csrfToken, isHttpsRequest(req, options.trustProxy), options);
    res.setHeader("Cache-Control", "no-store");
    res.json({ code: "OK", message: "Signed in", data: { user: { username: user.username, email: user.email, role: user.role } } });
  }));

  router.post("/register", csrf, asyncHandler(async (req, res) => {
    const parsed = RegistrationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "VALIDATION_ERROR", message: "Enter a valid username, email, and strong password", data: {} });
      return;
    }
    const { username, email, password } = parsed.data;
    const existing = await AuthUser.findOne({ $or: [{ username }, { email }] }).select("_id").lean();
    if (existing) {
      res.status(409).json({ code: "ACCOUNT_EXISTS", message: "An account with that username or email already exists", data: {} });
      return;
    }
    try {
      const passwordHash = await hashPassword(password);
      const user = await AuthUser.create({ username, email, passwordHash, role: "pending", active: false });
      res.status(201).json({
        code: "CREATED",
        message: "Account created and pending approval",
        data: { user: { username: user.username, email: user.email, role: "pending", active: false } },
      });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === 11000) {
        res.status(409).json({ code: "ACCOUNT_EXISTS", message: "An account with that username or email already exists", data: {} });
        return;
      }
      throw error;
    }
  }));

  router.get("/session", requireAdmin, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ code: "OK", message: "Session is valid", data: { user: res.locals.authUser } });
  });

  router.post("/logout", requireAdmin, csrf, asyncHandler(async (req, res) => {
    await AuthSession.deleteOne({ _id: res.locals.authSessionId });
    const secure = isHttpsRequest(req, options.trustProxy);
    res.clearCookie("gsa_session", cookieOptions(secure, options));
    res.clearCookie("gsa_access", cookieOptions(secure, options));
    res.clearCookie("gsa_csrf", csrfCookieOpts(secure, options));
    res.setHeader("Cache-Control", "no-store");
    res.json({ code: "OK", message: "Signed out", data: {} });
  }));

  return router;
};

