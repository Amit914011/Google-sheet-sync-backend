import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import mongoose from "mongoose";
import { createV1Router } from "./routes/v1";
import { errorMiddleware, notFoundMiddleware } from "./middleware/error.middleware";

export interface AppOptions {
  frontendUrl?: string;
  rateLimitMax?: number;
}

/**
 * Build the Express application without starting a server or connecting to a
 * database, so it can be exercised by tests.
 */
export const createApp = (options: AppOptions = {}) => {
  const app = express();

  app.use(helmet());

  app.use(
    cors({
      origin: options.frontendUrl || process.env.FRONTEND_URL || "http://localhost:5173",
      credentials: true,
    }),
  );

  app.use(express.json({ limit: "1mb" }));

  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: options.rateLimitMax ?? (Number(process.env.RATE_LIMIT_MAX) || 100),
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
  const frontendUrl = options.frontendUrl || process.env.FRONTEND_URL || "http://localhost:5173";
  app.use("/api/v1", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use("/api/v1", createV1Router(frontendUrl));

  // Unknown routes -> JSON 404, then the centralized error handler (must be last).
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
};
