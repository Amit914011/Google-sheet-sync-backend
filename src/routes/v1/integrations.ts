import { Router } from "express";
import {
  listIntegrations,
  createIntegration,
  getIntegration,
  updateIntegration,
  pauseIntegration,
  resumeIntegration,
  archiveIntegration,
  deleteIntegration,
  rotateToken,
  verifyIntegrationToken,
} from "../../controllers/integrations.controller";
import { validate } from "../../middleware/validate.middleware";
import {
  CreateIntegrationSchema,
  UpdateIntegrationSchema,
  ListIntegrationsQuerySchema,
  ListSyncRunsQuerySchema,
} from "../../schemas/integration.schema";
import { listSyncRunsForIntegration, triggerIntegrationSync, getIntegrationSyncStatus, testIntegrationConnection, getIntegrationSyncReadiness } from "../../controllers/sync-runs.controller";

const router = Router();

// List integrations (with search, filter, pagination)
router.get("/", validate(ListIntegrationsQuerySchema, "query"), listIntegrations);

// Create integration
router.post("/", validate(CreateIntegrationSchema), createIntegration);

// Get single integration
router.get("/:id", getIntegration);

// Update integration
router.patch("/:id", validate(UpdateIntegrationSchema), updateIntegration);

// Pause / resume / archive
router.post("/:id/pause", pauseIntegration);
router.post("/:id/resume", resumeIntegration);
router.post("/:id/archive", archiveIntegration);
router.delete("/:id", deleteIntegration);

// Token rotation and verification
router.post("/:id/rotate-token", rotateToken);
router.get("/:id/verify-token", verifyIntegrationToken);

// Sync runs for an integration
router.get(
  "/:id/sync-runs",
  validate(ListSyncRunsQuerySchema, "query"),
  listSyncRunsForIntegration
);

router.post("/:id/sync", triggerIntegrationSync);
router.get("/:id/sync-status", getIntegrationSyncStatus);
router.post("/:id/test-connection", testIntegrationConnection);
router.get("/:id/sync-readiness", getIntegrationSyncReadiness);

export default router;
