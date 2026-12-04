import assert from "node:assert/strict";
import crypto from "node:crypto";
import { afterEach, describe, it, mock } from "node:test";
import { Integration } from "../models/Integration";
import { SyncRun } from "../models/SyncRun";
import { AuditEvent } from "../models/AuditEvent";
import { IntegrationRow } from "../models/IntegrationRow";
import { SyncService } from "../services/sync.service";

afterEach(() => mock.restoreAll());

const cursorFor = (lastRowIndex: number, rows: string[][]) => {
  const hash = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  return { lastRowIndex, lastRowFingerprint: hash, checkpointFingerprint: hash };
};

describe("SyncService readiness gate", () => {
  it("establishes a baseline without importing historical rows", async () => {
    const integration = {
      integrationId: "int_baseline", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: {},
    };
    let cursorUpdate: Record<string, unknown> | undefined;
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", (_filter: unknown, update: { $set: Record<string, unknown> }) => {
      if (update.$set.cursor) cursorUpdate = update.$set;
      return Promise.resolve({});
    });
    const runs: unknown[] = [];
    mock.method(SyncRun, "create", (value: unknown) => { runs.push(value); return Promise.resolve(value); });
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Historical one"], ["Historical two"]] }),
    });
    const result = await service.syncIntegration("int_baseline");

    assert.equal(result.status, "skipped");
    assert.equal(result.rowsRead, 0);
    assert.equal(result.rowsImported, 0);
    assert.match(result.errorSummary ?? "", /historical rows were skipped/i);
    assert.equal((cursorUpdate?.cursor as { lastRowIndex?: number })?.lastRowIndex, 3);
  });

  it("processes only rows appended after an established cursor", async () => {
    const integration = {
      integrationId: "int_append", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: cursorFor(2, [["Name"], ["Already processed"]]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    mock.method(IntegrationRow, "findOne", () => ({ lean: () => Promise.resolve(null) }) as never);
    mock.method(IntegrationRow, "findOneAndUpdate", () => Promise.resolve({}) as never);

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Already processed"], ["Appended new row"]] }),
    });
    const result = await service.syncIntegration("int_append");

    assert.equal(result.status, "success");
    assert.equal(result.rowsRead, 1);
    assert.equal(result.rowsCreated, 1);
    assert.equal(result.cursorAfter?.lastRowIndex, 3);
  });

  it("keeps blank-row and offset-range coordinates in physical sheet rows", async () => {
    const integration = {
      integrationId: "int_physical_rows", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", dataRange: "'Leads'!A1:F", headerRow: 1,
      fieldMappings: [{ sheetColumn: "name", leadField: "name" }], cursor: cursorFor(2, [["Name"], []]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    mock.method(IntegrationRow, "findOne", () => ({ lean: () => Promise.resolve(null) }) as never);
    const writes: unknown[][] = [];
    mock.method(IntegrationRow, "findOneAndUpdate", (...args: unknown[]) => { writes.push(args); return Promise.resolve({}); });

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ range: "'Leads'!A1:F3", values: [["Name"], [], ["amit"]] }),
    });
    const result = await service.syncIntegration("int_physical_rows");

    assert.equal(result.status, "success");
    assert.equal(result.rowsRead, 1);
    assert.equal(result.rowsCreated, 1);
    assert.equal(result.cursorAfter?.lastRowIndex, 3);
    assert.equal((writes[0][0] as { rowNumber: number }).rowNumber, 3);
  });

  it("keeps a checkpoint unchanged when the source has genuinely shrunk", async () => {
    const integration = {
      integrationId: "int_shrunk", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: { lastRowIndex: 3 },
    };
    let cursorWriteSeen = false;
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", (_filter: unknown, update: { $set: Record<string, unknown> }) => {
      if (update.$set.cursor) cursorWriteSeen = true;
      return Promise.resolve({});
    });
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    let rowWriteCalls = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => { rowWriteCalls += 1; return Promise.resolve({}); });

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ range: "'Leads'!A1:F2", values: [["Name"], ["Only remaining row"]] }),
    });
    const result = await service.syncIntegration("int_shrunk");

    assert.equal(result.status, "failed");
    assert.equal(result.cursorAfter?.lastRowIndex, 3);
    assert.equal(cursorWriteSeen, false);
    assert.equal(rowWriteCalls, 0);
    assert.match(result.errorSummary ?? "", /checkpoint row 3 exceeds observed last non-empty row 2/i);
  });

  it("blocks an insertion before the checkpoint without writing shifted rows", async () => {
    const integration = {
      integrationId: "int_inserted_before_cursor", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }],
      cursor: cursorFor(2, [["Name"], ["Already processed"]]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    let writes = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => { writes += 1; return Promise.resolve({}); });

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Inserted above checkpoint"], ["Already processed"], ["Appended row"]] }),
    });
    const result = await service.syncIntegration("int_inserted_before_cursor");

    assert.equal(result.status, "failed");
    assert.equal(result.cursorAfter?.lastRowIndex, 2);
    assert.equal(result.rowsRead, 0);
    assert.equal(writes, 0);
    assert.match(result.errorSummary ?? "", /rows at or before the checkpoint changed/i);
  });

  it("blocks a deletion before the checkpoint even when the sheet still reaches that row", async () => {
    const integration = {
      integrationId: "int_deleted_before_cursor", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }],
      cursor: cursorFor(3, [["Name"], ["First processed"], ["Second processed"]]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    let writes = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => { writes += 1; return Promise.resolve({}); });

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Second processed"], ["Appended row"]] }),
    });
    const result = await service.syncIntegration("int_deleted_before_cursor");

    assert.equal(result.status, "failed");
    assert.equal(result.cursorAfter?.lastRowIndex, 3);
    assert.equal(result.rowsRead, 0);
    assert.equal(writes, 0);
    assert.match(result.errorSummary ?? "", /rows at or before the checkpoint changed/i);
  });

  it("retries legacy failed rows instead of baselining them away", async () => {
    const integration = {
      integrationId: "int_legacy_failed", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1, lastSyncStatus: "failed", lastSyncAttemptAt: new Date(),
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: {},
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    mock.method(IntegrationRow, "findOne", () => ({ lean: () => Promise.resolve(null) }) as never);
    mock.method(IntegrationRow, "findOneAndUpdate", () => Promise.resolve({}) as never);

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Previously failed row"]] }),
    });
    const result = await service.syncIntegration("int_legacy_failed");

    assert.equal(result.status, "success");
    assert.equal(result.baselineInitialized, undefined);
    assert.equal(result.rowsRead, 1);
    assert.equal(result.rowsCreated, 1);
    assert.equal(result.cursorAfter?.lastRowIndex, 2);
  });

  it("advances the checkpoint through successful rows and stops at a write failure", async () => {
    const integration = {
      integrationId: "int_partial", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: cursorFor(2, [["Name"], ["Already processed"]]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    mock.method(IntegrationRow, "findOne", () => ({ lean: () => Promise.resolve(null) }) as never);
    let writeCalls = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => {
      writeCalls += 1;
      if (writeCalls === 2) return Promise.reject(new Error("row import failed"));
      return Promise.resolve({});
    });

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Already processed"], ["Successful row"], ["Failed row"]] }),
    });
    const result = await service.syncIntegration("int_partial");

    assert.equal(result.status, "partial");
    assert.equal(result.rowsCreated, 1);
    assert.equal(result.rowsSkipped, 1);
    assert.equal(result.errorCount, 1);
    assert.equal(result.cursorAfter?.lastRowIndex, 3);
  });

  it("retries the failed row after a partial run without recreating prior rows", async () => {
    const sheetValues = [["Name"], ["Already processed"], ["First appended"], ["Second appended"]];
    const integration: Record<string, unknown> = {
      integrationId: "int_retry_partial", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }],
      cursor: cursorFor(2, sheetValues.slice(0, 2)),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", (_filter: unknown, update: { $set: Record<string, unknown> }) => {
      Object.assign(integration, update.$set);
      return Promise.resolve({});
    });
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    const storedRows = new Map<number, { _id: string; rowNumber: number; record: Record<string, unknown> }>();
    mock.method(IntegrationRow, "findOne", (filter: { rowNumber: number }) => ({
      lean: () => Promise.resolve(storedRows.get(filter.rowNumber) ?? null),
    }) as never);
    let failedRowWrites = 0;
    let rowId = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", (filter: { rowNumber: number }, update: { $set: { record: Record<string, unknown> } }) => {
      if (filter.rowNumber === 4 && failedRowWrites === 0) {
        failedRowWrites += 1;
        return Promise.reject(new Error("temporary row persistence failure"));
      }
      const current = storedRows.get(filter.rowNumber);
      if (!current) rowId += 1;
      storedRows.set(filter.rowNumber, { _id: current?._id ?? `row-${rowId}`, rowNumber: filter.rowNumber, record: update.$set.record });
      return Promise.resolve({});
    });

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ range: "'Leads'!A1:A4", values: sheetValues }),
    });
    const firstAttempt = await service.syncIntegration("int_retry_partial");
    assert.equal(firstAttempt.status, "partial");
    assert.equal(firstAttempt.cursorAfter?.lastRowIndex, 3);
    assert.equal(storedRows.size, 1);

    const retry = await service.syncIntegration("int_retry_partial");
    assert.equal(retry.status, "success");
    assert.equal(retry.rowsCreated, 1);
    assert.equal(retry.cursorAfter?.lastRowIndex, 4);
    assert.equal(storedRows.size, 2);
    assert.equal(storedRows.get(3)?.record.Name, "First appended");
    assert.equal(storedRows.get(4)?.record.Name, "Second appended");
  });

  it("treats an unchanged repeated row as a duplicate instead of creating it again", async () => {
    const integration = {
      integrationId: "int_repeat", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: cursorFor(2, [["Name"], ["Already processed"]]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    mock.method(IntegrationRow, "findOne", () => ({ lean: () => Promise.resolve({ _id: "row-id", rowNumber: 3, record: { Name: "Repeated row" } }) }) as never);
    mock.method(IntegrationRow, "findOneAndUpdate", () => Promise.resolve({}) as never);

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Already processed"], ["Repeated row"]] }),
    });
    const result = await service.syncIntegration("int_repeat");

    assert.equal(result.status, "success");
    assert.equal(result.duplicateCount, 1);
    assert.equal(result.rowsCreated, 0);
    assert.equal(result.rowsImported, 1);
  });

  it("counts blank and invalid rows safely and advances only through blanks", async () => {
    const integration = {
      integrationId: "int_blank", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: cursorFor(2, [["Name"], ["Already processed"]]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    mock.method(IntegrationRow, "findOne", () => ({ lean: () => Promise.resolve(null) }) as never);
    mock.method(IntegrationRow, "findOneAndUpdate", () => Promise.resolve({}) as never);

    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => ({ values: [["Name"], ["Already processed"], [""], ["x".repeat(10_001)]] }),
    });
    const result = await service.syncIntegration("int_blank");

    assert.equal(result.rowsRead, 1);
    assert.equal(result.rowsSkipped, 1);
    assert.equal(result.errorCount, 1);
    assert.equal(result.cursorAfter?.lastRowIndex, 3);
  });

  it("rejects a concurrent sync for the same integration", async () => {
    const integration = {
      integrationId: "int_concurrent", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: cursorFor(2, [["Name"], ["Existing"]]),
    };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    mock.method(SyncRun, "create", (value: unknown) => Promise.resolve(value));
    mock.method(SyncRun, "updateOne", () => Promise.resolve({}) as never);
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    mock.method(IntegrationRow, "findOne", () => ({ lean: () => Promise.resolve(null) }) as never);
    mock.method(IntegrationRow, "findOneAndUpdate", () => Promise.resolve({}) as never);

    let readCalls = 0;
    let release: (() => void) | undefined;
    const service = new SyncService({
      isConfigured: () => true,
      readValues: async () => {
        readCalls += 1;
        if (readCalls === 1) return { values: [["Name"], ["Existing"], ["New"]] };
        return await new Promise<{ values: string[][] }>((resolve) => { release = () => resolve({ values: [["Name"], ["Existing"], ["New"]] }); });
      },
    });
    const first = service.syncIntegration("int_concurrent");
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(() => service.syncIntegration("int_concurrent"), /already running/i);
    release?.();
    await first;
  });

  it("records a sanitized skipped run and never calls row persistence when readiness blocks", async () => {
    const integration = { integrationId: "int_blocked", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet", sheetName: "Leads", headerRow: 1, fieldMappings: [{ sheetColumn: "Name", leadField: "name" }] };
    mock.method(Integration, "findOne", () => ({ lean: () => Promise.resolve(integration) }) as never);
    mock.method(Integration, "updateOne", () => Promise.resolve({}) as never);
    const runs: unknown[] = [];
    mock.method(SyncRun, "create", (value: unknown) => { runs.push(value); return Promise.resolve(value); });
    mock.method(AuditEvent, "create", () => Promise.resolve({}) as never);
    const service = new SyncService({ isConfigured: () => false, readValues: async () => { throw new Error("must not read"); } });

    const result = await service.syncIntegration("int_blocked");

    assert.equal(result.status, "skipped");
    assert.match(result.errorSummary ?? "", /credentials/);
    assert.equal(runs.length, 1);
    assert.equal((runs[0] as { rowsImported: number }).rowsImported, 0);
  });
});
