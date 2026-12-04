import { Request, Response } from "express";
import crypto from "crypto";
import { Integration, type IntegrationDocument } from "../models/Integration";
import { AuditEvent } from "../models/AuditEvent";
import { generateToken, verifyToken } from "../services/token.service";
import {
  CreateIntegrationInput,
  UpdateIntegrationInput,
  ListIntegrationsQuerySchema,
  CreateIntegrationSchema,
  UpdateIntegrationSchema,
} from "../schemas/integration.schema";
import { asyncHandler } from "../utils/asyncHandler";

const generateIntegrationId = (): string => {
  return `int_${crypto.randomBytes(12).toString("hex")}`;
};

type PlainIntegration = Record<string, unknown>;

/**
 * Remove credential material from an integration before sending it to clients.
 * Accepts both hydrated Mongoose documents and plain objects returned by
 * `.lean()` (lean results have no `toObject`, which previously caused HTTP 500
 * on GET /integrations and GET /integrations/:id).
 */
export const sanitizeIntegration = (
  doc: IntegrationDocument | PlainIntegration
): PlainIntegration => {
  const candidate = doc as { toObject?: () => PlainIntegration };
  const obj: PlainIntegration =
    typeof candidate.toObject === "function"
      ? candidate.toObject()
      : { ...(doc as PlainIntegration) };
  delete obj.tokenHash;
  return obj;
};

const recordAudit = async ({
  eventType,
  integrationId,
  actorId,
  metadata,
}: {
  eventType: string;
  integrationId?: string;
  actorId?: string;
  metadata?: Record<string, unknown>;
}): Promise<boolean> => {
  try {
    await AuditEvent.create({
      eventType,
      integrationId,
      actorId,
      metadata,
    });
    return true;
  } catch (error) {
    // The business mutation has already succeeded. Surface the audit failure
    // without returning a misleading mutation failure or logging sensitive data.
    console.error("Audit event recording failed:", {
      eventType,
      integrationId,
      actorId,
      message: error instanceof Error ? error.message : "Unknown audit error",
    });
    return false;
  }
};

const auditWarning = (recorded: boolean): Record<string, string> => recorded
  ? {}
  : { auditWarning: "Operation completed, but its audit event could not be recorded" };

export const listIntegrations = asyncHandler(async (req: Request, res: Response) => {
  const query = ListIntegrationsQuerySchema.parse(req.query);

  const filter: Record<string, unknown> = {};

  if (query.search) {
    filter.$text = { $search: query.search };
  }

  if (query.status) {
    filter.status = query.status;
  }

  const page = Math.max(query.page, 1);
  const limit = Math.min(Math.max(query.limit, 1), 100);
  const skip = (page - 1) * limit;

  const sort: Record<string, 1 | -1> = {
    [query.sortBy]: (query.sortOrder as unknown) as 1 | -1,
  };

  const [items, total] = await Promise.all([
    Integration.find(filter)
      .select("-tokenHash")
      .sort(sort as Record<string, 1 | -1>)
      .skip(skip)
      .limit(limit)
      .lean(),
    Integration.countDocuments(filter),
  ]);

  res.json({
    code: "OK",
    message: "Integrations retrieved",
    data: {
      items: items.map(sanitizeIntegration),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
});

export const createIntegration = asyncHandler(async (req: Request, res: Response) => {
  const input: CreateIntegrationInput = CreateIntegrationSchema.parse(req.body);

  const rawIdempotencyKey = req.headers["idempotency-key"];
  const idempotencyKey =
    typeof rawIdempotencyKey === "string" && rawIdempotencyKey.trim().length > 0
      ? rawIdempotencyKey.trim().slice(0, 200)
      : undefined;

  if (idempotencyKey) {
    const existing = await Integration.findOne({
      "metadata.idempotencyKey": idempotencyKey,
    }).lean();
    if (existing) {
      res.status(409).json({
        code: "DUPLICATE_REQUEST",
        message: "An integration with this idempotency key already exists",
        data: { integrationId: (existing as { integrationId: string }).integrationId },
      });
      return;
    }
  }

  const integrationId = generateIntegrationId();
  const { plainToken, tokenHash } = generateToken();

  const integration = await Integration.create({
    integrationId,
    name: input.name,
    description: input.description ?? "",
    status: "draft",
    leadSource: input.leadSource,
    sheetName: input.sheetName,
    headerRow: input.headerRow,
    fieldMappings: input.fieldMappings,
    assignment: input.assignment,
    syncPolicy: input.syncPolicy,
    tokenHash,
    metadata: idempotencyKey ? { idempotencyKey } : {},
    cursor: {
      lastRowIndex: undefined,
      lastRowFingerprint: undefined,
      lastSyncedAt: undefined,
      externalRowIds: [],
    },
    lastSyncAt: undefined,
    lastSyncStatus: undefined,
  });

  const auditRecorded = await recordAudit({
    eventType: "integration.created",
    integrationId,
    actorId: res.locals.authUser?.id,
    metadata: { name: input.name, leadSource: input.leadSource },
  });

  res.status(201).json({
    code: "CREATED",
    message: "Integration created",
    data: {
      integration: sanitizeIntegration(integration),
      token: plainToken,
      tokenWarning:
        "Store this token securely. It is shown only once and cannot be retrieved again. " +
        "Only the token hash is stored server-side.",
      ...auditWarning(auditRecorded),
    },
  });
});

export const getIntegration = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  const integration = await Integration.findOne({ integrationId: id }).select("-tokenHash").lean();

  if (!integration) {
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Integration not found",
      data: {},
    });
    return;
  }

  res.json({
    code: "OK",
    message: "Integration retrieved",
    data: { integration: sanitizeIntegration(integration) },
  });
});

export const updateIntegration = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const input: UpdateIntegrationInput = UpdateIntegrationSchema.parse(req.body);

  const integration = await Integration.findOne({ integrationId: id });

  if (!integration) {
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Integration not found",
      data: {},
    });
    return;
  }

  if (integration.status === "archived") {
    res.status(400).json({
      code: "INVALID_ACTION",
      message: "Archived integrations cannot be updated",
      data: {},
    });
    return;
  }

  if (input.status === "archived") {
    res.status(400).json({
      code: "INVALID_ACTION",
      message: "Use the archive endpoint to archive an integration",
      data: {},
    });
    return;
  }

  const allowedFields: (keyof UpdateIntegrationInput)[] = [
    "name",
    "description",
    "sheetName",
  "spreadsheetId",
  "dataRange",
  "googleCredentialRef",
    "headerRow",
    "fieldMappings",
    "assignment",
    "syncPolicy",
    "status",
  ];

  for (const field of allowedFields) {
    if (input[field] !== undefined) {
      (integration as unknown as Record<string, unknown>)[field] = input[field];
    }
  }

  await integration.save();

  const auditRecorded = await recordAudit({
    eventType: "integration.updated",
    integrationId: id as string,
    actorId: res.locals.authUser?.id,
    metadata: { updatedFields: Object.keys(input) },
  });

  res.json({
    code: "OK",
    message: "Integration updated",
    data: { integration: sanitizeIntegration(integration), ...auditWarning(auditRecorded) },
  });
});

export const pauseIntegration = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  const integration = await Integration.findOne({ integrationId: id });

  if (!integration) {
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Integration not found",
      data: {},
    });
    return;
  }

  if (integration.status === "archived") {
    res.status(400).json({
      code: "INVALID_ACTION",
      message: "Cannot pause an archived integration",
      data: {},
    });
    return;
  }

  integration.status = "paused";
  await integration.save();

  const auditRecorded = await recordAudit({
    eventType: "integration.paused",
    integrationId: id as string,
    actorId: res.locals.authUser?.id,
  });

  res.json({
    code: "OK",
    message: "Integration paused",
    data: { integration: sanitizeIntegration(integration), ...auditWarning(auditRecorded) },
  });
});

export const resumeIntegration = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  const integration = await Integration.findOne({ integrationId: id });

  if (!integration) {
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Integration not found",
      data: {},
    });
    return;
  }

  if (integration.status === "archived") {
    res.status(400).json({
      code: "INVALID_ACTION",
      message: "Cannot resume an archived integration",
      data: {},
    });
    return;
  }

  integration.status = "active";
  await integration.save();

  const auditRecorded = await recordAudit({
    eventType: "integration.resumed",
    integrationId: id as string,
    actorId: res.locals.authUser?.id,
  });

  res.json({
    code: "OK",
    message: "Integration resumed",
    data: { integration: sanitizeIntegration(integration), ...auditWarning(auditRecorded) },
  });
});

export const archiveIntegration = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  const integration = await Integration.findOne({ integrationId: id });

  if (!integration) {
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Integration not found",
      data: {},
    });
    return;
  }

  if (integration.status === "archived") {
    res.status(400).json({
      code: "ALREADY_ARCHIVED",
      message: "Integration is already archived",
      data: {},
    });
    return;
  }

  integration.status = "archived";
  integration.archivedAt = new Date();
  integration.tokenHash = undefined;
  await integration.save();

  const auditRecorded = await recordAudit({
    eventType: "integration.archived",
    integrationId: id as string,
    actorId: res.locals.authUser?.id,
    metadata: { reason: "Credential revoked; sync history retained" },
  });

  res.json({
    code: "OK",
    message: "Integration archived and credentials revoked",
    data: { integration: sanitizeIntegration(integration), ...auditWarning(auditRecorded) },
  });
});

export const deleteIntegration = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const integration = await Integration.findOne({ integrationId: id });

  if (!integration) {
    res.status(404).json({ code: "NOT_FOUND", message: "Integration not found", data: {} });
    return;
  }

  if (integration.status === "active") {
    res.status(409).json({
      code: "INVALID_ACTION",
      message: "Pause or archive the integration before deletion",
      data: {},
    });
    return;
  }

  await Integration.deleteOne({ _id: integration._id });

  const auditRecorded = await recordAudit({
    eventType: "integration.deleted",
    integrationId: id as string,
    actorId: res.locals.authUser?.id,
    metadata: { retained: ["integration_rows", "sync_runs", "audit_events"] },
  });

  res.json({
    code: "OK",
    message: "Integration deleted; retained records were preserved",
    data: { integrationId: id as string, ...auditWarning(auditRecorded) },
  });
});

export const rotateToken = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  const integration = await Integration.findOne({ integrationId: id });

  if (!integration) {
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Integration not found",
      data: {},
    });
    return;
  }

  if (integration.status === "archived") {
    res.status(400).json({
      code: "INVALID_ACTION",
      message: "Cannot rotate token for an archived integration",
      data: {},
    });
    return;
  }

  const { plainToken, tokenHash } = generateToken();
  integration.tokenHash = tokenHash;
  await integration.save();

  const auditRecorded = await recordAudit({
    eventType: "integration.token_rotated",
    integrationId: id as string,
    actorId: res.locals.authUser?.id,
  });

  res.json({
    code: "TOKEN_ROTATED",
    message: "Token rotated. Store the new token; it is shown only once.",
    data: {
      token: plainToken,
      tokenWarning:
        "The previous token is now revoked. Store this token securely; it cannot be retrieved again.",
      ...auditWarning(auditRecorded),
    },
  });
});

export const verifyIntegrationToken = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({
      code: "UNAUTHORIZED",
      message: "Bearer token required",
      data: {},
    });
    return;
  }

  const plainToken = authHeader.slice(7);

  const integration = await Integration.findOne({ integrationId: id }).select("+tokenHash");

  if (!integration || !integration.tokenHash) {
    res.status(401).json({
      code: "UNAUTHORIZED",
      message: "Invalid or revoked token",
      data: {},
    });
    return;
  }

  const valid = verifyToken(plainToken, integration.tokenHash);

  if (!valid) {
    res.status(401).json({
      code: "UNAUTHORIZED",
      message: "Invalid or revoked token",
      data: {},
    });
    return;
  }

  res.json({
    code: "OK",
    message: "Token valid",
    data: {
      integrationId: integration.integrationId,
      name: integration.name,
      status: integration.status,
    },
  });
});
