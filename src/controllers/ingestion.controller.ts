import { Request, Response } from "express";
import { Integration } from "../models/Integration";
import { IntegrationRow } from "../models/IntegrationRow";
import { IngestRowSchema } from "../schemas/ingestion.schema";
import { verifyToken } from "../services/token.service";
import { asyncHandler } from "../utils/asyncHandler";
import { readMappedRecordValue } from "../utils/record";

const unauthorized = (res: Response) =>
  res.status(401).json({ code: "UNAUTHORIZED", message: "Valid integration Bearer token required", data: {} });

const validationError = (res: Response, message: string) =>
  res.status(400).json({ code: "VALIDATION_ERROR", message, data: {} });

const identityConflict = (res: Response) =>
  res.status(409).json({
    code: "DUPLICATE_SOURCE_ID",
    message: "The source row conflicts with another row using the same identity",
    data: {},
  });

const rowIdentityConflict = (res: Response) =>
  res.status(409).json({
    code: "DUPLICATE_ROW_IDENTITY",
    message: "The source row conflicts with another row using the same row identity",
    data: {},
  });

type DuplicateKeyKind = "external" | "row" | "unknown";

const duplicateKeyKind = (error: unknown): DuplicateKeyKind | undefined => {
  if ((error as { code?: number }).code !== 11000) return undefined;
  const candidate = error as { keyPattern?: Record<string, unknown>; keyValue?: Record<string, unknown> };
  const fields = new Set([
    ...Object.keys(candidate.keyPattern ?? {}),
    ...Object.keys(candidate.keyValue ?? {}),
  ]);
  if (fields.has("externalRecordId")) return "external";
  if (fields.has("rowNumber")) return "row";
  return "unknown";
};

const normalizeExternalRecordId = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    const normalized = value.trim();
    return normalized.length > 0 && normalized.length <= 200 ? normalized : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const normalized = String(value).trim();
    return normalized.length > 0 && normalized.length <= 200 ? normalized : undefined;
  }
  return undefined;
};

type StoredRow = { _id?: unknown; rowNumber?: number; externalRecordId?: string; record?: Record<string, unknown> };

export type IngestedRowOutcome = "created" | "updated" | "duplicate";

export const persistIngestedRow = async (
  integration: { integrationId: string; sheetName: string; headerRow: number; fieldMappings?: Array<{ leadField: string; sheetColumn: string }> },
  input: { integrationId: string; sheetName: string; rowNumber: number; record: Record<string, unknown> },
): Promise<IngestedRowOutcome> => {
  const scope = { integrationId: integration.integrationId, sheetName: input.sheetName };
  const externalMappings = (integration.fieldMappings ?? []).filter(
    (mapping) => mapping.leadField === "external_record_id",
  );
  if (externalMappings.length > 1) throw new Error("Integration has more than one external record ID mapping");

  const externalRecordId = externalMappings.length === 1
    ? normalizeExternalRecordId(readMappedRecordValue(input.record, externalMappings[0].sheetColumn))
    : undefined;
  if (externalMappings.length === 1 && !externalRecordId) throw new Error("A valid external record ID is required for this integration");

  const rowFilter = { ...scope, rowNumber: input.rowNumber };
  const externalFilter = externalRecordId ? { ...scope, externalRecordId } : undefined;
  let filter: typeof rowFilter | NonNullable<typeof externalFilter> = rowFilter;
  let existing: StoredRow | null = null;

  if (externalFilter) {
    const [byExternal, byRow] = await Promise.all([
      IntegrationRow.findOne(externalFilter).lean() as Promise<StoredRow | null>,
      IntegrationRow.findOne(rowFilter).lean() as Promise<StoredRow | null>,
    ]);
    if (byExternal && byRow && String(byExternal._id) !== String(byRow._id)) throw Object.assign(new Error("Duplicate source identity"), { code: "DUPLICATE_SOURCE_ID" });
    if (byExternal) {
      filter = externalFilter;
      existing = byExternal;
    } else if (byRow) {
      if (byRow.externalRecordId) throw Object.assign(new Error("Duplicate source identity"), { code: "DUPLICATE_SOURCE_ID" });
      throw Object.assign(new Error("Duplicate row identity"), { code: "DUPLICATE_ROW_IDENTITY" });
    } else {
      filter = externalFilter;
    }
  } else {
    existing = await IntegrationRow.findOne(rowFilter).lean() as StoredRow | null;
  }

  const update = {
    $set: {
      record: input.record,
      ...(externalRecordId ? { rowNumber: input.rowNumber, externalRecordId } : {}),
    },
    $setOnInsert: { ...filter, rowNumber: input.rowNumber, ...(externalRecordId ? { externalRecordId } : {}) },
  };
  try {
    await IntegrationRow.findOneAndUpdate(filter, update, { upsert: true, new: true, runValidators: true });
  } catch (error) {
    const kind = duplicateKeyKind(error);
    if (!kind) throw error;
    if (externalFilter) {
      const winner = await IntegrationRow.findOne(externalFilter).lean() as StoredRow | null;
      if (!winner || winner.rowNumber !== input.rowNumber) {
        if (kind === "row") throw Object.assign(new Error("Duplicate row identity"), { code: "DUPLICATE_ROW_IDENTITY" });
        throw Object.assign(new Error("Duplicate source identity"), { code: "DUPLICATE_SOURCE_ID" });
      }
    }
    try {
      await IntegrationRow.findOneAndUpdate(filter, { $set: update.$set }, { new: true, runValidators: true });
    } catch (retryError) {
      if (!duplicateKeyKind(retryError)) throw retryError;
      throw Object.assign(new Error(kind === "row" ? "Duplicate row identity" : "Duplicate source identity"), {
        code: kind === "row" ? "DUPLICATE_ROW_IDENTITY" : "DUPLICATE_SOURCE_ID",
      });
    }
  }
  if (!existing) return "created";
  const unchanged = JSON.stringify(existing.record ?? {}) === JSON.stringify(input.record)
    && existing.rowNumber === input.rowNumber
    && existing.externalRecordId === externalRecordId;
  return unchanged ? "duplicate" : "updated";
};

export const ingestRow = asyncHandler(async (req: Request, res: Response) => {
  const parsed = IngestRowSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      code: "VALIDATION_ERROR",
      message: "Request validation failed",
      data: { issues: parsed.error.issues.map(({ path, message }) => ({ path: path.join("."), message })) },
    });
    return;
  }

  const input = parsed.data;
  const authHeader = req.get("authorization");
  const bearer = authHeader?.match(/^Bearer ([^\s]+)$/i);
  if (!bearer) {
    unauthorized(res);
    return;
  }

  const integration = await Integration.findOne({ integrationId: input.integrationId }).select("+tokenHash");
  if (!integration || !integration.tokenHash || !verifyToken(bearer[1], integration.tokenHash)) {
    unauthorized(res);
    return;
  }
  if (integration.status !== "active") {
    res.status(403).json({ code: "FORBIDDEN", message: "Integration is not active", data: {} });
    return;
  }
  if (integration.sheetName !== input.sheetName || input.rowNumber <= integration.headerRow) {
    validationError(res, "Sheet or row does not match the integration configuration");
    return;
  }

  try {
    await persistIngestedRow(integration, input);
  } catch (error) {
    if (error instanceof Error && error.message === "A valid external record ID is required for this integration") {
      validationError(res, error.message);
      return;
    }
    if (error instanceof Error && error.message === "Integration has more than one external record ID mapping") {
      validationError(res, error.message);
      return;
    }
    if (error instanceof Error && error.message === "Duplicate row identity") { rowIdentityConflict(res); return; }
    if (error instanceof Error && error.message === "Duplicate source identity") { identityConflict(res); return; }
    throw error;
  }

  res.status(200).json({
    code: "OK",
    message: "Row ingested",
    data: { integrationId: integration.integrationId, sheetName: input.sheetName, rowNumber: input.rowNumber },
  });
});
