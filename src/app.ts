import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { createV1Router } from "./routes/v1";
import { errorMiddleware, notFoundMiddleware } from "./middleware/error.middleware";
import type { JwtConfig } from "./services/jwt.service";

export interface AppOptions {
  frontendUrl: string;
  rateLimitMax: number;
  jwt?: JwtConfig;
  trustProxy?: boolean;
  authCookieSameSite?: "lax" | "strict" | "none";
  authCookieDomain?: string;
}

/**
 * Build the Express application without starting a server or connecting to a
 * database, so it can be exercised by tests.
 */
export const createApp = (options: AppOptions) => {
  const app = express();
  app.set("trust proxy", options.trustProxy === true ? 1 : false);

  app.use(helmet());

  app.use(
    cors({
      origin: options.frontendUrl,
      credentials: true,
    }),
  );

  app.use(express.json({ limit: "1mb" }));

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: options.rateLimitMax,
      standardHeaders: true,
      legacyHeaders: false,
      // JSON body so the frontend API client can parse rate-limit responses.
      message: {
        code: "RATE_LIMITED",
        message: "Too many requests, please try again later",
        data: {},
      },
    }),
  );

  app.get("/api/health", (_req, res) => {
    res.json({
      success: true,
      message: "Google Sheets Automation API is running",
      database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
    });
  });

  // Versioned API
  const frontendUrl = options.frontendUrl;
  app.use("/api/v1", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1", createV1Router(frontendUrl, {
    jwt: options.jwt,
    trustProxy: options.trustProxy,
    authCookieSameSite: options.authCookieSameSite,
    authCookieDomain: options.authCookieDomain,
  }));

  // Unknown routes -> JSON 404, then the centralized error handler (must be last).
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
};
