import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { Integration } from "../models/Integration";
import { SyncRun } from "../models/SyncRun";
import { AuditEvent } from "../models/AuditEvent";
import { IntegrationRow } from "../models/IntegrationRow";
import { SyncService } from "../services/sync.service";

afterEach(() => mock.restoreAll());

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
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: { lastRowIndex: 2 },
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
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: { lastRowIndex: 2 },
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

  it("treats an unchanged repeated row as a duplicate instead of creating it again", async () => {
    const integration = {
      integrationId: "int_repeat", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: { lastRowIndex: 2 },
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
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: { lastRowIndex: 2 },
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
      readValues: async () => ({ values: [["Name"], ["Already processed"], [""], ["Invalid row"]] }),
    });
    const result = await service.syncIntegration("int_blank");

    assert.equal(result.rowsRead, 1);
    assert.equal(result.rowsSkipped, 0);
    assert.equal(result.cursorAfter?.lastRowIndex, 4);
  });

  it("rejects a concurrent sync for the same integration", async () => {
    const integration = {
      integrationId: "int_concurrent", status: "active", leadSource: "google_sheets", spreadsheetId: "sheet",
      sheetName: "Leads", headerRow: 1,
      fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], cursor: { lastRowIndex: 2 },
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
