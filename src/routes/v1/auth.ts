import { Router } from "express";
import { z } from "zod";
import { AuthSession } from "../../models/AuthSession";
import { AuthUser } from "../../models/AuthUser";
import { hashSecret, randomSecret, verifyPassword } from "../../services/auth.service";
import { readCookie, requireAdmin, requireCsrf } from "../../middleware/auth.middleware";
import { asyncHandler } from "../../utils/asyncHandler";

const LoginSchema = z.object({ identity: z.string().trim().min(1).max(254), password: z.string().min(1).max(1024) });
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const isHttpsRequest = (req: import("express").Request): boolean =>
  req.secure || req.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase() === "https";

const cookieOptions = (secure: boolean) => ({ httpOnly: true, secure, sameSite: "lax" as const, path: "/api/v1", maxAge: SESSION_TTL_MS });
const csrfCookieOptions = (secure: boolean) => ({ httpOnly: false, secure, sameSite: "lax" as const, path: "/api/v1", maxAge: SESSION_TTL_MS });
const setCsrfCookie = (res: import("express").Response, token: string, secure: boolean) => res.cookie("gsa_csrf", token, csrfCookieOptions(secure));

export const createAuthRouter = (frontendUrl: string) => {
  const router = Router();
  const csrf = requireCsrf(frontendUrl);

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
    setCsrfCookie(res, token, isHttpsRequest(req));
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
    await AuthSession.create({ sessionHash: hashSecret(rawSession), userId: user._id, csrfHash: hashSecret(csrfToken), expiresAt });
    res.cookie("gsa_session", rawSession, cookieOptions(isHttpsRequest(req)));
    setCsrfCookie(res, csrfToken, isHttpsRequest(req));
    res.setHeader("Cache-Control", "no-store");
    res.json({ code: "OK", message: "Signed in", data: { user: { username: user.username, email: user.email, role: user.role } } });
  }));

  router.get("/session", requireAdmin, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ code: "OK", message: "Session is valid", data: { user: res.locals.authUser } });
  });

  router.post("/logout", requireAdmin, csrf, asyncHandler(async (req, res) => {
    await AuthSession.deleteOne({ _id: res.locals.authSessionId });
    res.clearCookie("gsa_session", { httpOnly: true, secure: isHttpsRequest(req), sameSite: "lax", path: "/api/v1" });
    res.clearCookie("gsa_csrf", { httpOnly: false, secure: isHttpsRequest(req), sameSite: "lax", path: "/api/v1" });
    res.setHeader("Cache-Control", "no-store");
    res.json({ code: "OK", message: "Signed out", data: {} });
  }));

  return router;
};

