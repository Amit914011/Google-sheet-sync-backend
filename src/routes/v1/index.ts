import { Router } from "express";
import integrationsRouter from "./integrations";
import syncRunsRouter from "./sync-runs";
import auditEventsRouter from "./audit-events";
import dashboardRouter from "./dashboard";
import ingestionRouter from "./ingestion";
import { createAuthRouter } from "./auth";
import { requireAdmin, requireCsrf } from "../../middleware/auth.middleware";

export const createV1Router = (frontendUrl: string) => {
  const router = Router();
  const protectedRoutes = Router();
  const csrf = requireCsrf(frontendUrl);
  protectedRoutes.use(requireAdmin);
  protectedRoutes.use((req, res, next) => ["GET", "HEAD", "OPTIONS"].includes(req.method) ? next() : csrf(req, res, next));
  protectedRoutes.use("/integrations", integrationsRouter);
  protectedRoutes.use("/sync-runs", syncRunsRouter);
  protectedRoutes.use("/audit-events", auditEventsRouter);
  protectedRoutes.use("/dashboard", dashboardRouter);

  router.use("/auth", createAuthRouter(frontendUrl));
  router.use("/ingestion", ingestionRouter); // Integration Bearer auth remains independent from dashboard sessions.
  router.use("/", protectedRoutes);
  return router;
};

export default createV1Router;
