import { Request, Response } from "express";
import { SyncRun } from "../models/SyncRun";
import { ListSyncRunsQuery, ListSyncRunsQuerySchema } from "../schemas/integration.schema";
import { asyncHandler } from "../utils/asyncHandler";
import { Integration, IntegrationDocument } from "../models/Integration";
import { syncService } from "../services/sync.service";
import { defaultGoogleSheetsClient } from "../services/google-sheets.service";
import { assessSyncReadiness } from "../services/sync-readiness.service";
import { AuditEvent } from "../models/AuditEvent";

const integrationForRequest = async (id: string) => Integration.findOne({ integrationId: id }).lean() as Promise<IntegrationDocument | null>;

const recordDiagnosticAudit = async (eventType: string, integrationId: string, actorId: string | undefined, metadata: Record<string, unknown>) => {
  try {
    await AuditEvent.create({ eventType, integrationId, actorId, timestamp: new Date(), metadata });
    return true;
  } catch {
    return false;
  }
};

export const testIntegrationConnection = asyncHandler(async (req: Request, res: Response) => {
  const integrationId = String(req.params.id);
  const integration = await integrationForRequest(integrationId);
  if (!integration) { res.status(404).json({ code: "NOT_FOUND", message: "Integration not found", data: {} }); return; }
  const readiness = await assessSyncReadiness(integration, defaultGoogleSheetsClient);
  const recorded = await recordDiagnosticAudit("connection.tested", integrationId, res.locals.authUser?.id, { status: readiness.status, canSync: readiness.canSync });
  res.json({ code: "OK", message: "Connection test completed", data: { ...readiness, ...(recorded ? {} : { auditWarning: "Connection test completed, but its audit event could not be recorded" }) } });
});

export const getIntegrationSyncReadiness = asyncHandler(async (req: Request, res: Response) => {
  const integrationId = String(req.params.id);
  const integration = await integrationForRequest(integrationId);
  if (!integration) { res.status(404).json({ code: "NOT_FOUND", message: "Integration not found", data: {} }); return; }
  const readiness = await assessSyncReadiness(integration, defaultGoogleSheetsClient);
  const recorded = await recordDiagnosticAudit("sync.readiness_assessed", integrationId, res.locals.authUser?.id, { status: readiness.status, canSync: readiness.canSync });
  res.json({ code: "OK", message: "Sync readiness assessed", data: { ...readiness, ...(recorded ? {} : { auditWarning: "Readiness was assessed, but its audit event could not be recorded" }) } });
});

export const triggerIntegrationSync = asyncHandler(async (req: Request, res: Response) => {
  try {
    const integrationId = String(req.params.id);
    const result = await syncService.syncIntegration(integrationId, res.locals.authUser?.id);
    if (result.status === "skipped" && !result.baselineInitialized) {
      res.status(409).json({ code: "SYNC_NOT_READY", message: "Integration is not ready for synchronization", data: { sync: result } });
      return;
    }
    const status = result.status === "failed" ? 502 : 200;
    const message = result.baselineInitialized ? "Initial baseline established; historical rows were skipped" : status === 200 ? "Integration sync completed" : "Integration sync failed";
    res.status(status).json({ code: status === 200 ? "OK" : "SYNC_FAILED", message, data: { sync: result } });
  } catch (error) {
    if (error instanceof Error && error.message === "A sync is already running for this integration") { res.status(409).json({ code: "SYNC_IN_PROGRESS", message: error.message, data: {} }); return; }
    if (error instanceof Error && error.message === "Integration not found") { res.status(404).json({ code: "NOT_FOUND", message: error.message, data: {} }); return; }
    if (error instanceof Error && error.message === "Integration is not an active Google Sheets integration") { res.status(409).json({ code: "SYNC_NOT_ENABLED", message: error.message, data: {} }); return; }
    throw error;
  }
});

export const getIntegrationSyncStatus = asyncHandler(async (req: Request, res: Response) => {
  const integrationId = String(req.params.id);
  const integration = await Integration.findOne({ integrationId }).lean();
  if (!integration) { res.status(404).json({ code: "NOT_FOUND", message: "Integration not found", data: {} }); return; }
  const latest = await SyncRun.findOne({ integrationId }).sort({ startedAt: -1 }).lean();
  res.json({ code: "OK", message: "Integration sync status retrieved", data: { integrationId, status: integration.lastSyncStatus ?? "never", lastAttemptAt: integration.lastSyncAttemptAt, lastSuccessAt: integration.lastSyncAt, latestRun: latest } });
});

/**
 * GET /api/v1/sync-runs
 * List sync runs across all integrations (or filtered by integrationId).
 */
export const listSyncRuns = asyncHandler(async (req: Request, res: Response) => {
  const query = ListSyncRunsQuerySchema.parse(req.query);

  const filter: Record<string, unknown> = {};

  if (query.integrationId) {
    filter.integrationId = query.integrationId;
  }

  if (query.status) {
    filter.status = query.status;
  }

  const page = Math.max(query.page, 1);
  const limit = Math.min(Math.max(query.limit, 1), 100);
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    SyncRun.find(filter)
      .sort({ startedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SyncRun.countDocuments(filter),
  ]);

  res.json({
    code: "OK",
    message: "Sync runs retrieved",
    data: {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});

/**
 * GET /api/v1/integrations/:id/sync-runs
 * List sync runs for a specific integration.
 */
export const listSyncRunsForIntegration = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const query = ListSyncRunsQuerySchema.parse(req.query);

  const filter: Record<string, unknown> = { integrationId: id };

  if (query.status) {
    filter.status = query.status;
  }

  const page = Math.max(query.page, 1);
  const limit = Math.min(Math.max(query.limit, 1), 100);
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    SyncRun.find(filter)
      .sort({ startedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    SyncRun.countDocuments(filter),
  ]);

  res.json({
    code: "OK",
    message: "Sync runs retrieved",
    data: {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});

/**
 * Internal helper: record a sync run. Called by the (not-yet-implemented) sync worker.
 */
export const recordSyncRun = async (data: {
  integrationId: string;
  status: "success" | "partial" | "failed" | "skipped";
  startedAt: Date;
  finishedAt?: Date;
  rowsRead?: number;
  rowsImported?: number;
  rowsCreated?: number;
  rowsUpdated?: number;
  rowsSkipped?: number;
  duplicateCount?: number;
  errorCount?: number;
  errorSummary?: string;
  cursorBefore?: Record<string, unknown>;
  cursorAfter?: Record<string, unknown>;
}) => {
  return SyncRun.create({
    integrationId: data.integrationId,
    status: data.status,
    startedAt: data.startedAt,
    finishedAt: data.finishedAt,
    rowsRead: data.rowsRead ?? 0,
    rowsImported: data.rowsImported ?? 0,
    rowsCreated: data.rowsCreated ?? 0,
    rowsUpdated: data.rowsUpdated ?? 0,
    rowsSkipped: data.rowsSkipped ?? 0,
    duplicateCount: data.duplicateCount ?? 0,
    errorCount: data.errorCount ?? 0,
    errorSummary: data.errorSummary,
    cursorBefore: data.cursorBefore,
    cursorAfter: data.cursorAfter,
  });
};
