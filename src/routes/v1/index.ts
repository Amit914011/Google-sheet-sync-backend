import { Router } from "express";
import integrationsRouter from "./integrations";
import syncRunsRouter from "./sync-runs";
import auditEventsRouter from "./audit-events";
import dashboardRouter from "./dashboard";
import ingestionRouter from "./ingestion";
import integrationRowsRouter from "./integration-rows";
import { createAuthRouter } from "./auth";
import { requireCsrf, createRequireAdmin } from "../../middleware/auth.middleware";
import { createJwtService, type JwtConfig, type JwtService } from "../../services/jwt.service";

export type AuthRouterOptions = {
  jwt?: JwtConfig;
  trustProxy?: boolean;
  authCookieSameSite?: "lax" | "strict" | "none";
  authCookieDomain?: string;
  jwtService?: JwtService | null;
};

export const createV1Router = (frontendUrl: string, options: AuthRouterOptions = {}) => {
  const router = Router();
  const protectedRoutes = Router();
  const csrf = requireCsrf(frontendUrl);
  const admin = createRequireAdmin(options.jwtService ?? createJwtService(options.jwt));
  protectedRoutes.use(admin);
  protectedRoutes.use((req, res, next) => ["GET", "HEAD", "OPTIONS"].includes(req.method) ? next() : csrf(req, res, next));
  protectedRoutes.use("/integrations", integrationsRouter);
  protectedRoutes.use("/integration-rows", integrationRowsRouter);
  protectedRoutes.use("/sync-runs", syncRunsRouter);
  protectedRoutes.use("/audit-events", auditEventsRouter);
  protectedRoutes.use("/dashboard", dashboardRouter);

  router.use("/auth", createAuthRouter(frontendUrl, {
    jwt: options.jwtService ?? createJwtService(options.jwt),
    trustProxy: options.trustProxy,
    authCookieSameSite: options.authCookieSameSite,
    authCookieDomain: options.authCookieDomain,
    requireAdmin: admin,
  }));
  router.use("/ingestion", ingestionRouter); // Integration Bearer auth remains independent from dashboard sessions.
  router.use("/", protectedRoutes);
  return router;
};

export default createV1Router;
