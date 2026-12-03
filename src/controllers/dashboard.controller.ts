import { Request, Response } from "express";
import { Integration } from "../models/Integration";
import { SyncRun } from "../models/SyncRun";
import { asyncHandler } from "../utils/asyncHandler";

const RECENT_ERROR_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * GET /api/v1/dashboard/summary
 *
 * Shape matches the frontend `DashboardSummary` type plus `lastSyncAt`
 * (used by the Settings page):
 * - totalIntegrations: all integrations that are not archived
 * - activeIntegrations / pausedIntegrations: by status
 * - recentSyncErrors: failed or partial sync runs started in the last 24 hours
 * - lastSyncAt: most recent integration sync time, or null
 */
export const getDashboardSummary = asyncHandler(async (_req: Request, res: Response) => {
  const since = new Date(Date.now() - RECENT_ERROR_WINDOW_MS);

  const [totalIntegrations, activeIntegrations, pausedIntegrations, recentSyncErrors, latest] =
    await Promise.all([
      Integration.countDocuments({ status: { $ne: "archived" } }),
      Integration.countDocuments({ status: "active" }),
      Integration.countDocuments({ status: "paused" }),
      SyncRun.countDocuments({
        status: { $in: ["failed", "partial"] },
        startedAt: { $gte: since },
      }),
      Integration.findOne({ lastSyncAt: { $ne: null } })
        .sort({ lastSyncAt: -1 })
        .select("lastSyncAt")
        .lean(),
    ]);

  res.json({
    code: "OK",
    message: "Dashboard summary retrieved",
    data: {
      totalIntegrations,
      activeIntegrations,
      pausedIntegrations,
      recentSyncErrors,
      lastSyncAt: (latest as { lastSyncAt?: Date } | null)?.lastSyncAt ?? null,
    },
  });
});
