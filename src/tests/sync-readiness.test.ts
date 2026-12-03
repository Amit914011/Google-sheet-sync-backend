import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessSyncReadiness } from "../services/sync-readiness.service";
import { GoogleSheetsRequestError, GoogleSheetsClient } from "../services/google-sheets.service";

const integration = (overrides: Record<string, unknown> = {}) => ({
  integrationId: "int_readiness", status: "active", leadSource: "google_sheets", spreadsheetId: "spreadsheet-id", sheetName: "Leads", headerRow: 1,
  fieldMappings: [{ sheetColumn: "Name", leadField: "name" }], ...overrides,
}) as never;

describe("sync readiness", () => {
  it("reports missing credentials without reading or importing", async () => {
    let reads = 0;
    const client: GoogleSheetsClient = { isConfigured: () => false, readValues: async () => { reads += 1; return { values: [["Name"]] }; } };
    const result = await assessSyncReadiness(integration(), client);
    assert.equal(result.status, "not_configured");
    assert.equal(result.canSync, false);
    assert.equal(reads, 0);
    assert.match(result.blockers[0], /credentials/);
  });

  it("returns ready for a valid mocked header read", async () => {
    const client: GoogleSheetsClient = { isConfigured: () => true, readValues: async () => ({ values: [["Name"]] }) };
    const result = await assessSyncReadiness(integration(), client);
    assert.deepEqual(result.status, "ready");
    assert.equal(result.canSync, true);
    assert.equal(result.diagnostics.headerUsable, true);
  });

  it("blocks external identity until index rollout is verified", async () => {
    let reads = 0;
    const client: GoogleSheetsClient = { isConfigured: () => true, readValues: async () => { reads += 1; return { values: [["Name", "ID"]] }; } };
    const result = await assessSyncReadiness(integration({ fieldMappings: [{ sheetColumn: "ID", leadField: "external_record_id" }] }), client);
    assert.equal(result.canSync, false);
    assert.equal(result.diagnostics.identityIndexStatus, "not_verified");
    assert.equal(reads, 0);
  });

  it("sanitizes permission failures", async () => {
    const client: GoogleSheetsClient = { isConfigured: () => true, readValues: async () => { throw new GoogleSheetsRequestError("permission", "private response must not escape"); } };
    const result = await assessSyncReadiness(integration(), client);
    assert.equal(result.status, "permission_denied");
    assert.equal(result.blockers[0], "Google Sheets connection could not be verified");
    assert.equal(result.blockers.join(" ").includes("private"), false);
  });

  it("sanitizes authentication failures", async () => {
    const client: GoogleSheetsClient = {
      isConfigured: () => true,
      readValues: async () => { throw new GoogleSheetsRequestError("authentication", "private-key-content must not escape"); },
    };
    const result = await assessSyncReadiness(integration(), client);
    assert.equal(result.status, "not_configured");
    assert.equal(result.canSync, false);
    assert.equal(result.blockers[0], "Google Sheets connection could not be verified");
    assert.equal(result.blockers.join(" ").includes("private-key-content"), false);
  });

  it("blocks missing spreadsheet configuration before any diagnostic read", async () => {
    let reads = 0;
    const client: GoogleSheetsClient = {
      isConfigured: () => true,
      readValues: async () => { reads += 1; return { values: [["Name"]] }; },
    };
    const result = await assessSyncReadiness(integration({ spreadsheetId: undefined }), client);
    assert.equal(result.canSync, false);
    assert.match(result.blockers.join(" "), /Spreadsheet ID is not configured/);
    assert.equal(reads, 0);
  });
});
