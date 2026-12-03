import { Request, Response } from "express";
import { Integration } from "../models/Integration";
import { IntegrationRow } from "../models/IntegrationRow";
import { IngestRowSchema } from "../schemas/ingestion.schema";
import { verifyToken } from "../services/token.service";
import { asyncHandler } from "../utils/asyncHandler";

const unauthorized = (res: Response) =>
  res.status(401).json({ code: "UNAUTHORIZED", message: "Valid integration Bearer token required", data: {} });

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
    res.status(400).json({
      code: "VALIDATION_ERROR",
      message: "Sheet or row does not match the integration configuration",
      data: {},
    });
    return;
  }

  const filter = {
    integrationId: integration.integrationId,
    sheetName: input.sheetName,
    rowNumber: input.rowNumber,
  };
  const update = {
    $set: { record: input.record },
    $setOnInsert: filter,
  };

  try {
    await IntegrationRow.findOneAndUpdate(filter, update, { upsert: true, new: true, runValidators: true });
  } catch (error) {
    // A concurrent upsert can win the unique-key race; update that same source row.
    if ((error as { code?: number }).code !== 11000) throw error;
    await IntegrationRow.findOneAndUpdate(filter, { $set: update.$set }, { new: true, runValidators: true });
  }

  res.status(200).json({
    code: "OK",
    message: "Row ingested",
    data: { integrationId: integration.integrationId, sheetName: input.sheetName, rowNumber: input.rowNumber },
  });
});
