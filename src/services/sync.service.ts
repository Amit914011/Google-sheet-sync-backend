import { Integration, IntegrationDocument } from "../models/Integration";
import { SyncRun } from "../models/SyncRun";
import { AuditEvent } from "../models/AuditEvent";
import { IngestRowSchema } from "../schemas/ingestion.schema";
import { persistIngestedRow } from "../controllers/ingestion.controller";
import { defaultGoogleSheetsClient, GoogleSheetsClient, validateMappedColumns, valuesToRecords } from "./google-sheets.service";
import { assessSyncReadiness } from "./sync-readiness.service";

export type SyncSummary = {
  integrationId: string; status: "success" | "partial" | "failed" | "skipped";
  rowsRead: number; rowsImported: number; rowsCreated: number; rowsUpdated: number;
  rowsSkipped: number; duplicateCount: number; errorCount: number; errorSummary?: string;
  auditWarning?: string;
  startedAt: Date; finishedAt: Date;
};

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
    const integration = await Integration.findOne({ integrationId }).lean() as IntegrationDocument | null;
    if (!integration) throw Object.assign(new Error("Integration not found"), { code: "NOT_FOUND" });
    if (integration.status !== "active" || integration.leadSource !== "google_sheets") throw Object.assign(new Error("Integration is not an active Google Sheets integration"), { code: "SYNC_NOT_ENABLED" });
    await Integration.updateOne({ integrationId }, { $set: { lastSyncAttemptAt: startedAt, lastSyncStatus: "failed" } });
    const readiness = await assessSyncReadiness(integration, this.sheets);
    if (!readiness.canSync) {
      const finishedAt = new Date();
      const summary: SyncSummary = { integrationId, status: "skipped", rowsRead: 0, rowsImported: 0, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: 0, duplicateCount: 0, errorCount: 0, errorSummary: readiness.blockers.slice(0, 3).join("; "), startedAt, finishedAt };
      await SyncRun.create(summary);
      await Integration.updateOne({ integrationId }, { $set: { lastSyncStatus: "skipped" } });
      try {
        await AuditEvent.create({ eventType: "sync.blocked", integrationId, actorId, timestamp: finishedAt, metadata: { status: readiness.status, blockerCount: readiness.blockers.length } });
      } catch {
        summary.auditWarning = "Sync was blocked, but its audit event could not be recorded";
      }
      return summary;
    }
    let summary: SyncSummary;
    try {
      if (!integration.spreadsheetId) throw Object.assign(new Error("Spreadsheet ID is not configured"), { code: "SYNC_CONFIGURATION_INVALID" });
      const response = await this.sheets.readValues({ spreadsheetId: integration.spreadsheetId, range: integration.dataRange || integration.sheetName, credentialRef: integration.googleCredentialRef });
      validateMappedColumns(response.values, integration.headerRow, integration.fieldMappings ?? []);
      const rows = valuesToRecords(response.values, integration.headerRow);
      let imported = 0, created = 0, updated = 0, skipped = 0, duplicates = 0, errors = 0;
      const messages: string[] = [];
      for (const row of rows) {
        const input = { integrationId, sheetName: integration.sheetName, rowNumber: row.rowNumber, record: row.record };
        const parsed = IngestRowSchema.safeParse(input);
        if (!parsed.success) { skipped += 1; errors += 1; if (messages.length < 10) messages.push("row validation failed"); continue; }
        try {
          const outcome = await persistIngestedRow(integration, parsed.data);
          imported += 1; if (outcome === "created") created += 1; else updated += 1;
        } catch (error) {
          skipped += 1; errors += 1;
          if (error instanceof Error && (error.message.includes("Duplicate") || error.message.includes("identity"))) duplicates += 1;
          if (messages.length < 10) messages.push(error instanceof Error ? error.message : "row import failed");
        }
      }
      summary = { integrationId, status: errors ? (imported ? "partial" : "failed") : "success", rowsRead: rows.length, rowsImported: imported, rowsCreated: created, rowsUpdated: updated, rowsSkipped: skipped, duplicateCount: duplicates, errorCount: errors, errorSummary: messages.join("; ") || undefined, startedAt, finishedAt: new Date() };
    } catch (error) {
      summary = { integrationId, status: "failed", rowsRead: 0, rowsImported: 0, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: 0, duplicateCount: 0, errorCount: 1, errorSummary: error instanceof Error ? error.message : "sync failed", startedAt, finishedAt: new Date() };
    }
    await SyncRun.create(summary);
    await Integration.updateOne({ integrationId }, { $set: { lastSyncStatus: summary.status, ...(summary.status === "success" ? { lastSyncAt: summary.finishedAt } : {}) } });
    try {
      await AuditEvent.create({ eventType: "sync.completed", integrationId, actorId, timestamp: summary.finishedAt, metadata: { status: summary.status, rowsRead: summary.rowsRead, rowsImported: summary.rowsImported, rowsSkipped: summary.rowsSkipped, errorCount: summary.errorCount } });
    } catch {
      summary.auditWarning = "Sync completed, but its audit event could not be recorded";
    }
    return summary;
  }
}

export const syncService = new SyncService();
