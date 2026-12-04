import { Request, Response } from "express";
import { Integration } from "../models/Integration";
import { IntegrationRow } from "../models/IntegrationRow";
import { ListIntegrationRowsQuerySchema } from "../schemas/integration.schema";
import { asyncHandler } from "../utils/asyncHandler";
import { readMappedRecordValue } from "../utils/record";

const SEARCH_FIELDS = new Set(["name", "email", "phone", "company"]);
const DISPLAY_FIELDS = new Set(["name", "email", "phone", "company", "address", "message"]);

const isSafeRecordKey = (key: string): boolean =>
  key.trim().length > 0
  && key.length <= 200
  && !key.includes(".")
  && !key.startsWith("$")
  && !["__proto__", "prototype", "constructor"].includes(key);

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const listIntegrationRows = asyncHandler(async (req: Request, res: Response) => {
  const query = ListIntegrationRowsQuerySchema.parse(req.query);
  const integrationFilter = query.integrationId ? { integrationId: query.integrationId } : {};
  const integrations = await Integration.find(integrationFilter)
    .select("integrationId name spreadsheetId fieldMappings")
    .lean();
  const integrationById = new Map(integrations.map((integration) => [integration.integrationId, integration]));

  const filter: Record<string, unknown> = { ...integrationFilter };
  if (query.q) {
    const matcher = new RegExp(escapeRegex(query.q), "i");
    const searchClauses = integrations.flatMap((integration) =>
      (integration.fieldMappings ?? [])
        .filter((mapping) => SEARCH_FIELDS.has(mapping.leadField) && isSafeRecordKey(mapping.sheetColumn))
        .map((mapping) => ({
          integrationId: integration.integrationId,
          [`record.${mapping.sheetColumn}`]: matcher,
        })),
    );
    if (searchClauses.length) filter.$or = searchClauses;
    else filter._id = { $exists: false };
  }

  const page = query.page;
  const limit = query.limit;
  const skip = (page - 1) * limit;
  const [rows, total] = await Promise.all([
    IntegrationRow.find(filter)
      .select("integrationId sheetName rowNumber externalRecordId record createdAt updatedAt")
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    IntegrationRow.countDocuments(filter),
  ]);

  const items = rows.map((row) => {
    const integration = integrationById.get(row.integrationId);
    const fields: Record<string, unknown> = {};
    for (const mapping of integration?.fieldMappings ?? []) {
      if (DISPLAY_FIELDS.has(mapping.leadField) && isSafeRecordKey(mapping.sheetColumn)) {
        fields[mapping.leadField] = readMappedRecordValue(row.record, mapping.sheetColumn);
      }
    }
    return {
      id: String(row._id),
      recordType: "integration_record" as const,
      crmLeadStatus: "not_verified" as const,
      integrationId: row.integrationId,
      integrationName: integration?.name,
      spreadsheetId: integration?.spreadsheetId,
      sheetName: row.sheetName,
      rowNumber: row.rowNumber,
      externalRecordId: row.externalRecordId,
      fields,
      record: row.record,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  });

  res.json({
    code: "OK",
    message: "Integration records retrieved",
    data: { items, total, page, limit, totalPages: Math.ceil(total / limit) },
  });
});