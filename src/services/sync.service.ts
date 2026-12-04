import { Integration, IntegrationDocument } from "../models/Integration";
import { SyncRun } from "../models/SyncRun";
import { AuditEvent } from "../models/AuditEvent";
import { IngestRowSchema } from "../schemas/ingestion.schema";
import { persistIngestedRow } from "../controllers/ingestion.controller";
import { defaultGoogleSheetsClient, GoogleSheetsClient, getRangeStartRow, validateMappedColumns, valuesToRecords } from "./google-sheets.service";
import { assessSyncReadiness } from "./sync-readiness.service";
import crypto from "node:crypto";

export type SyncSummary = {
  runId: string;
  integrationId: string; status: "running" | "success" | "partial" | "failed" | "skipped";
  baselineInitialized?: boolean;
  rowsRead: number; rowsImported: number; rowsCreated: number; rowsUpdated: number;
  rowsSkipped: number; duplicateCount: number; errorCount: number; errorSummary?: string;
  auditWarning?: string;
  startedAt: Date; finishedAt?: Date;
  cursorBefore?: { lastRowIndex?: number; lastRowFingerprint?: string; checkpointFingerprint?: string };
  cursorAfter?: { lastRowIndex?: number; lastRowFingerprint?: string; checkpointFingerprint?: string };
};

const isBlankRow = (row: string[]) => row.every((value) => String(value ?? "").trim() === "");
const fingerprint = (values: string[][]) => crypto.createHash("sha256").update(JSON.stringify(values)).digest("hex");

const locks = new Map<string, Promise<SyncSummary>>();

export class SyncService {
  constructor(private readonly sheets: GoogleSheetsClient = defaultGoogleSheetsClient) {}

  async syncIntegration(integrationId: string, actorId?: string): Promise<SyncSummary> {
    const running = locks.get(integrationId);
    if (running) throw Object.assign(new Error("A sync is already running for this integration"), { code: "SYNC_IN_PROGRESS" });
    const task = this.run(integrationId, actorId);
    locks.set(integrationId, task);
    try { return await task; } finally { if (locks.get(integrationId) === task) locks.delete(integrationId); }
  }

  private async run(integrationId: string, actorId?: string): Promise<SyncSummary> {
    const startedAt = new Date();
    const runId = crypto.randomUUID();
    const integration = await Integration.findOne({ integrationId }).lean() as IntegrationDocument | null;
    if (!integration) throw Object.assign(new Error("Integration not found"), { code: "NOT_FOUND" });
    if (integration.status !== "active" || integration.leadSource !== "google_sheets") throw Object.assign(new Error("Integration is not an active Google Sheets integration"), { code: "SYNC_NOT_ENABLED" });

    const retryLegacyRows = integration.cursor?.lastRowIndex === undefined
      && (integration.lastSyncStatus === "failed" || integration.lastSyncStatus === "partial");
    const cursorIndex = integration.cursor?.lastRowIndex ?? (retryLegacyRows ? integration.headerRow : undefined);
    const cursorBefore = {
      lastRowIndex: cursorIndex,
      lastRowFingerprint: integration.cursor?.lastRowFingerprint,
      checkpointFingerprint: integration.cursor?.checkpointFingerprint,
    };
    await Integration.updateOne({ integrationId }, { $set: { lastSyncAttemptAt: startedAt, lastSyncStatus: "running" } });

    const readiness = await assessSyncReadiness(integration, this.sheets);
    if (!readiness.canSync) {
      const finishedAt = new Date();
      const summary: SyncSummary = { runId, integrationId, status: "skipped", rowsRead: 0, rowsImported: 0, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: 0, duplicateCount: 0, errorCount: 0, errorSummary: readiness.blockers.slice(0, 3).join("; "), startedAt, finishedAt, cursorBefore, cursorAfter: cursorBefore };
      await SyncRun.create(summary);
      await Integration.updateOne({ integrationId }, { $set: { lastSyncStatus: "skipped" } });
      try {
        await AuditEvent.create({ eventType: "sync.blocked", integrationId, actorId, timestamp: finishedAt, metadata: { status: readiness.status, blockerCount: readiness.blockers.length, runId } });
      } catch {
        summary.auditWarning = "Sync was blocked, but its audit event could not be recorded";
      }
      return summary;
    }

    await SyncRun.create({ runId, integrationId, status: "running", startedAt, rowsRead: 0, rowsImported: 0, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: 0, duplicateCount: 0, errorCount: 0, cursorBefore, cursorAfter: cursorBefore });
    let summary: SyncSummary;

    try {
      if (!integration.spreadsheetId) throw Object.assign(new Error("Spreadsheet ID is not configured"), { code: "SYNC_CONFIGURATION_INVALID" });
      const requestedRange = integration.dataRange || integration.sheetName;
      const response = await this.sheets.readValues({ spreadsheetId: integration.spreadsheetId, range: requestedRange, credentialRef: integration.googleCredentialRef });
      const rangeStartRow = getRangeStartRow(response.range ?? requestedRange);
      validateMappedColumns(response.values, integration.headerRow, integration.fieldMappings ?? [], rangeStartRow);

      const sheetFingerprint = fingerprint(response.values);
      const lastNonEmptyIndex = response.values.reduce((last, row, index) => isBlankRow(row) ? last : Math.max(last, rangeStartRow + index), integration.headerRow);
      if (cursorIndex === undefined) {
        const baselineCursor = { lastRowIndex: lastNonEmptyIndex, lastRowFingerprint: sheetFingerprint, checkpointFingerprint: sheetFingerprint };
        await Integration.updateOne({ integrationId }, { $set: { cursor: { ...baselineCursor, lastSyncedAt: startedAt, externalRowIds: [] }, lastSyncStatus: "skipped" } });
        summary = { runId, integrationId, status: "skipped", baselineInitialized: true, rowsRead: 0, rowsImported: 0, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: 0, duplicateCount: 0, errorCount: 0, errorSummary: "Initial baseline established; historical rows were skipped", startedAt, finishedAt: new Date(), cursorBefore, cursorAfter: baselineCursor };
      } else if (lastNonEmptyIndex < cursorIndex) {
        summary = {
          runId,
          integrationId,
          status: "failed",
          rowsRead: 0,
          rowsImported: 0,
          rowsCreated: 0,
          rowsUpdated: 0,
          rowsSkipped: 0,
          duplicateCount: 0,
          errorCount: 1,
          errorSummary: `Checkpoint row ${cursorIndex} exceeds observed last non-empty row ${lastNonEmptyIndex}; source may have shrunk or configured range may omit rows. Manual review is required.`,
          startedAt,
          finishedAt: new Date(),
          cursorBefore,
          cursorAfter: cursorBefore,
        };
      } else {
        const checkpointOffset = cursorIndex - rangeStartRow + 1;
        const currentCheckpointFingerprint = checkpointOffset > 0
          ? fingerprint(response.values.slice(0, checkpointOffset))
          : undefined;
        const expectedCheckpointFingerprint = integration.cursor?.checkpointFingerprint ?? integration.cursor?.lastRowFingerprint;
        const hasPersistedCursor = integration.cursor?.lastRowIndex !== undefined;
        const checkpointMismatch = hasPersistedCursor
          && (!currentCheckpointFingerprint || !expectedCheckpointFingerprint || currentCheckpointFingerprint !== expectedCheckpointFingerprint);
        if (checkpointMismatch) {
          summary = {
            runId,
            integrationId,
            status: "failed",
            rowsRead: 0,
            rowsImported: 0,
            rowsCreated: 0,
            rowsUpdated: 0,
            rowsSkipped: 0,
            duplicateCount: 0,
            errorCount: 1,
            errorSummary: "Rows at or before the checkpoint changed or cannot be verified; review source edits or configured range before retrying",
            startedAt,
            finishedAt: new Date(),
            cursorBefore,
            cursorAfter: cursorBefore,
          };
        } else {
        const rows = valuesToRecords(response.values, integration.headerRow, rangeStartRow);
        const rowsByIndex = new Map(rows.map((row) => [row.rowNumber, row]));
        let imported = 0, created = 0, updated = 0, skipped = 0, duplicates = 0, errors = 0;
        let safeRowIndex = cursorIndex;
        const messages: string[] = [];
        let rowsRead = 0;

        for (let sheetRowIndex = cursorIndex + 1; sheetRowIndex <= lastNonEmptyIndex; sheetRowIndex += 1) {
          const sourceRow = response.values[sheetRowIndex - rangeStartRow];
          if (!sourceRow || isBlankRow(sourceRow)) {
            safeRowIndex = sheetRowIndex;
            continue;
          }
          const row = rowsByIndex.get(sheetRowIndex);
          if (!row) continue;
          rowsRead += 1;
          const parsed = IngestRowSchema.safeParse({ integrationId, sheetName: integration.sheetName, rowNumber: row.rowNumber, record: row.record });
          if (!parsed.success) {
            skipped += 1;
            errors += 1;
            if (messages.length < 10) messages.push("row validation failed");
            break;
          }
          try {
            const outcome = await persistIngestedRow(integration, parsed.data);
            imported += 1;
            if (outcome === "created") created += 1;
            else if (outcome === "updated") updated += 1;
            else duplicates += 1;
            safeRowIndex = sheetRowIndex;
          } catch (error) {
            skipped += 1;
            errors += 1;
            if (error instanceof Error && (error.message.includes("Duplicate") || error.message.includes("identity"))) duplicates += 1;
            if (messages.length < 10) messages.push(error instanceof Error ? error.message : "row import failed");
            break;
          }
        }

        const safePrefixLength = safeRowIndex - rangeStartRow + 1;
        const cursorAfter = {
          lastRowIndex: safeRowIndex,
          lastRowFingerprint: sheetFingerprint,
          checkpointFingerprint: fingerprint(response.values.slice(0, safePrefixLength)),
        };
        await Integration.updateOne({ integrationId }, { $set: { cursor: { ...cursorAfter, lastSyncedAt: new Date(), externalRowIds: integration.cursor?.externalRowIds ?? [] } } });
        const status = errors ? (imported ? "partial" : "failed") : "success";
        summary = { runId, integrationId, status, rowsRead, rowsImported: imported, rowsCreated: created, rowsUpdated: updated, rowsSkipped: skipped, duplicateCount: duplicates, errorCount: errors, errorSummary: messages.join("; ") || undefined, startedAt, finishedAt: new Date(), cursorBefore, cursorAfter };
        }
      }
    } catch (error) {
      summary = { runId, integrationId, status: "failed", rowsRead: 0, rowsImported: 0, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: 0, duplicateCount: 0, errorCount: 1, errorSummary: error instanceof Error ? error.message : "sync failed", startedAt, finishedAt: new Date(), cursorBefore, cursorAfter: cursorBefore };
    }

    await SyncRun.updateOne({ runId }, { $set: summary });
    await Integration.updateOne({ integrationId }, { $set: { lastSyncStatus: summary.status, ...(summary.status === "success" || summary.status === "partial" ? { lastSyncAt: summary.finishedAt } : {}) } });
    try {
      await AuditEvent.create({ eventType: "sync.completed", integrationId, actorId, timestamp: summary.finishedAt, metadata: { runId, status: summary.status, rowsRead: summary.rowsRead, rowsImported: summary.rowsImported, rowsSkipped: summary.rowsSkipped, errorCount: summary.errorCount } });
    } catch {
      summary.auditWarning = "Sync completed, but its audit event could not be recorded";
    }
    return summary;
  }
}

export const syncService = new SyncService();
