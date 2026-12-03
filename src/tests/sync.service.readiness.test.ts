import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { Integration } from "../models/Integration";
import { SyncRun } from "../models/SyncRun";
import { AuditEvent } from "../models/AuditEvent";
import { SyncService } from "../services/sync.service";

afterEach(() => mock.restoreAll());

describe("SyncService readiness gate", () => {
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
