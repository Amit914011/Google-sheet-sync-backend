import { Request, Response } from "express";
import { SyncRun } from "../models/SyncRun";
import { ListSyncRunsQuery, ListSyncRunsQuerySchema } from "../schemas/integration.schema";
import { asyncHandler } from "../utils/asyncHandler";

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
    rowsSkipped: data.rowsSkipped ?? 0,
    duplicateCount: data.duplicateCount ?? 0,
    errorCount: data.errorCount ?? 0,
    errorSummary: data.errorSummary,
    cursorBefore: data.cursorBefore,
    cursorAfter: data.cursorAfter,
  });
};