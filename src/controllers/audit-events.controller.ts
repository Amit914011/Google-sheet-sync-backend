import { Request, Response } from "express";
import { AuditEvent } from "../models/AuditEvent";
import { ListAuditEventsQuery, ListAuditEventsQuerySchema } from "../schemas/integration.schema";
import { asyncHandler } from "../utils/asyncHandler";

/**
 * GET /api/v1/audit-events
 * List audit events with pagination and optional filtering.
 */
export const listAuditEvents = asyncHandler(async (req: Request, res: Response) => {
  const query = ListAuditEventsQuerySchema.parse(req.query);

  const filter: Record<string, unknown> = {};

  if (query.integrationId) {
    filter.integrationId = query.integrationId;
  }

  if (query.eventType) {
    filter.eventType = query.eventType;
  }

  const page = Math.max(query.page, 1);
  const limit = Math.min(Math.max(query.limit, 1), 100);
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    AuditEvent.find(filter)
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditEvent.countDocuments(filter),
  ]);

  res.json({
    code: "OK",
    message: "Audit events retrieved",
    data: {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});