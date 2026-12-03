import type { NextFunction, Request, Response } from "express";
import { AuthSession } from "../models/AuthSession";
import { AuthUser } from "../models/AuthUser";
import { hashSecret } from "../services/auth.service";
import { timingSafeEqual } from "node:crypto";
import type { JwtService } from "../services/jwt.service";

export const readCookie = (req: Request, name: string): string | undefined => {
  const cookies = req.headers.cookie?.split(";") ?? [];
  for (const entry of cookies) {
    const separator = entry.indexOf("=");
    if (separator < 0 || entry.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(entry.slice(separator + 1).trim()); } catch { return undefined; }
  }
  return undefined;
};

export const requireAdmin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const raw = readCookie(req, "gsa_session");
    if (!raw) {
      res.status(401).json({ code: "UNAUTHENTICATED", message: "Sign in required", data: {} });
      return;
    }
    const session = await AuthSession.findOne({ sessionHash: hashSecret(raw), expiresAt: { $gt: new Date() } }).select("+sessionHash +csrfHash").lean();
    if (!session) {
      res.status(401).json({ code: "UNAUTHENTICATED", message: "Session is invalid or expired", data: {} });
      return;
    }
    const user = await AuthUser.findById(session.userId).select("username email role active").lean();
    if (!user || user.active !== true || user.role !== "admin") {
      res.status(401).json({ code: "UNAUTHENTICATED", message: "Session is invalid or expired", data: {} });
      return;
    }
    res.locals.authUser = { id: String(user._id), username: user.username, email: user.email, role: user.role };
    res.locals.authSessionId = String(session._id);
    res.locals.authCsrfHash = session.csrfHash;
    next();
  } catch (error) {
    next(error);
  }
};

export const createRequireAdmin = (jwt: JwtService | null) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const access = readCookie(req, "gsa_access");
    if (access && jwt) {
      const claims = await jwt.verifyAccessToken(access);
      if (claims) {
        const session = await AuthSession.findOne({ _id: claims.sessionId, userId: claims.userId, expiresAt: { $gt: new Date() } }).select("+csrfHash").lean();
        const user = session ? await AuthUser.findById(claims.userId).select("username email role active").lean() : null;
        if (session && user && user.active === true && user.role === "admin") {
          res.locals.authUser = { id: String(user._id), username: user.username, email: user.email, role: user.role };
          res.locals.authSessionId = String(session._id);
          res.locals.authCsrfHash = session.csrfHash;
          next();
          return;
        }
      }
    }
    await requireAdmin(req, res, next);
  } catch (error) {
    next(error);
  }
};

const safeEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const requireCsrf = (frontendUrl: string) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const origin = req.get("origin");
  const expectedOrigin = new URL(frontendUrl).origin;
  const cookieToken = readCookie(req, "gsa_csrf");
  const headerToken = req.get("x-csrf-token");
  if (origin !== expectedOrigin || !cookieToken || !headerToken || !safeEqual(cookieToken, headerToken)) {
    res.status(403).json({ code: "CSRF_REJECTED", message: "Request origin or CSRF token is invalid", data: {} });
    return;
  }
  if (res.locals.authUser) {
    const expectedHash = res.locals.authCsrfHash as string | undefined;
    if (!expectedHash || !safeEqual(hashSecret(headerToken), expectedHash)) {
      res.status(403).json({ code: "CSRF_REJECTED", message: "Request origin or CSRF token is invalid", data: {} });
      return;
    }
  }
  next();
};
