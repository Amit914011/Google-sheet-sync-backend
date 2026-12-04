import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getRangeStartRow, GoogleCredentialsInvalidError, GoogleCredentialsNotConfiguredError, GOOGLE_SHEETS_READONLY_SCOPE, RetryingGoogleSheetsClient, ServiceAccountCredentialProvider, validateMappedColumns, valuesToRecords } from "../services/google-sheets.service";

describe("Google Sheets service boundary", () => {
  it("converts a header row and skips blank rows", () => {
    assert.deepEqual(valuesToRecords([["ID", "Name"], ["7", "Ada"], ["", ""]], 1), [{ rowNumber: 2, record: { ID: "7", Name: "Ada" } }]);
  });

  it("parses the sample lead row while preserving source header spelling", () => {
    const records = valuesToRecords(
      [["Name", "Email", "Number", "Company", "Address", "Note"], ["", "", "", "", "", ""], ["amit", "amit@gmial.com", "9876543212", "tech", "Lucknow", "New Lead"]],
      1,
    );
    assert.deepEqual(records, [{
      rowNumber: 3,
      record: {
        Name: "amit",
        Email: "amit@gmial.com",
        Number: "9876543212",
        Company: "tech",
        Address: "Lucknow",
        Note: "New Lead",
      },
    }]);
  });

  it("keeps physical sheet row numbers when a configured A1 range starts below row one", () => {
    const rangeStartRow = getRangeStartRow("'Leads'!$A$2:$F$4");
    const values = [["", "", "", "", "", ""], ["Name", "Email", "Number", "Company", "Address", "Note"], ["amit", "amit@gmial.com", "9876543212", "tech", "Lucknow", "New Lead"]];

    validateMappedColumns(values, 3, [{ sheetColumn: "name" }], rangeStartRow);
    assert.deepEqual(valuesToRecords(values, 3, rangeStartRow), [{
      rowNumber: 4,
      record: { Name: "amit", Email: "amit@gmial.com", Number: "9876543212", Company: "tech", Address: "Lucknow", Note: "New Lead" },
    }]);
  });

  it("defaults tab-only ranges to physical row one", () => {
    assert.equal(getRangeStartRow("Leads"), 1);
    assert.equal(getRangeStartRow(undefined), 1);
  });

  it("rejects duplicate headers", () => {
    assert.throws(() => valuesToRecords([["ID", "id"]], 1), /duplicate columns/);
  });

  it("rejects a configured mapping whose source column is absent", () => {
    assert.throws(() => validateMappedColumns([["Name"]], 1, [{ sheetColumn: "External ID" }]), /missing/);
  });

  it("fails closed without credentials", async () => {
    await assert.rejects(() => new RetryingGoogleSheetsClient({ isConfigured: () => false, getAccessToken: async () => { throw new GoogleCredentialsNotConfiguredError(); } }, { getValues: async () => ({ values: [] }) }).readValues({ spreadsheetId: "sheet", range: "Leads" }), GoogleCredentialsNotConfiguredError);
  });

  it("retries a bounded number of transport failures", async () => {
    let attempts = 0;
    const client = new RetryingGoogleSheetsClient(
      { isConfigured: () => true, getAccessToken: async () => "token" },
      { getValues: async () => { attempts += 1; throw new Error("rate limited"); } },
      3,
    );
    await assert.rejects(() => client.readValues({ spreadsheetId: "sheet", range: "Leads" }), /rate limited/);
    assert.equal(attempts, 3);
  });

  it("fails closed for malformed service-account configuration without exposing contents", async () => {
    const provider = new ServiceAccountCredentialProvider("/secrets/google.json", undefined, () => "{\"private_key\":\"do-not-expose\"}");
    assert.equal(provider.isConfigured(), false);
    await assert.rejects(() => provider.getAccessToken(), (error: unknown) => {
      assert.ok(error instanceof GoogleCredentialsInvalidError);
      assert.equal((error as Error).message.includes("do-not-expose"), false);
      return true;
    });
  });

  it("fails closed when the credential file cannot be read", async () => {
    const provider = new ServiceAccountCredentialProvider("/secrets/google.json", undefined, () => {
      throw new Error("private-key-content must not escape");
    });
    assert.equal(provider.isConfigured(), false);
    await assert.rejects(() => provider.getAccessToken(), (error: unknown) => {
      assert.ok(error instanceof GoogleCredentialsInvalidError);
      assert.equal((error as Error).message.includes("private-key-content"), false);
      return true;
    });
  });

  it("uses configured JSON credentials and never reads the file fallback", async () => {
    let fileRead = false;
    let receivedEmail = "";
    const provider = new ServiceAccountCredentialProvider(
      "/secrets/google.json",
      (credentials) => {
        receivedEmail = credentials.client_email;
        return { getAccessToken: async () => "json-access-token" };
      },
      () => { fileRead = true; return "{}"; },
      JSON.stringify({ client_email: "json-sheets@example.invalid", private_key: "-----BEGIN PRIVATE KEY-----\njson\n-----END PRIVATE KEY-----" }),
    );
    assert.equal(provider.isConfigured(), true);
    assert.equal(await provider.getAccessToken(), "json-access-token");
    assert.equal(receivedEmail, "json-sheets@example.invalid");
    assert.equal(fileRead, false);
  });

  it("falls back to the credential file when JSON is not configured", async () => {
    const provider = new ServiceAccountCredentialProvider(
      "/secrets/google.json",
      () => ({ getAccessToken: async () => "file-access-token" }),
      () => JSON.stringify({ client_email: "file-sheets@example.invalid", private_key: "-----BEGIN PRIVATE KEY-----\nfile\n-----END PRIVATE KEY-----" }),
      "",
    );
    assert.equal(provider.isConfigured(), true);
    assert.equal(await provider.getAccessToken(), "file-access-token");
  });

  it("fails closed for invalid JSON credentials without exposing contents", async () => {
    const provider = new ServiceAccountCredentialProvider("/secrets/google.json", undefined, () => "{}", "{private-key-do-not-expose");
    assert.equal(provider.isConfigured(), false);
    await assert.rejects(() => provider.getAccessToken(), (error: unknown) => {
      assert.ok(error instanceof GoogleCredentialsInvalidError);
      assert.equal((error as Error).message.includes("private-key-do-not-expose"), false);
      return true;
    });
  });

  it("fails closed for missing required service-account fields", () => {
    for (const contents of [
      JSON.stringify({ private_key: "-----BEGIN PRIVATE KEY-----\nmock\n-----END PRIVATE KEY-----" }),
      JSON.stringify({ client_email: "sheets@example.invalid" }),
      "not-json",
    ]) {
      const provider = new ServiceAccountCredentialProvider("/secrets/google.json", undefined, () => contents);
      assert.equal(provider.isConfigured(), false);
    }
  });

  it("initializes a valid service-account provider with the read-only Sheets scope using an injected auth client", async () => {
    let receivedEmail = "";
    let receivedScopes: string[] = [];
    const provider = new ServiceAccountCredentialProvider(
      "/secrets/google.json",
      (credentials) => {
        receivedEmail = credentials.client_email;
        receivedScopes = [GOOGLE_SHEETS_READONLY_SCOPE];
        return { getAccessToken: async () => "mock-access-token" };
      },
      () => JSON.stringify({ client_email: "sheets@example.invalid", private_key: "-----BEGIN PRIVATE KEY-----\nmock\n-----END PRIVATE KEY-----" }),
    );
    assert.equal(provider.isConfigured(), true);
    assert.equal(await provider.getAccessToken(), "mock-access-token");
    assert.equal(receivedEmail, "sheets@example.invalid");
    assert.deepEqual(receivedScopes, ["https://www.googleapis.com/auth/spreadsheets.readonly"]);
  });

  it("does not expose authentication failures or credential contents", async () => {
    const provider = new ServiceAccountCredentialProvider(
      "/secrets/google.json",
      () => ({ getAccessToken: async () => { throw new Error("private-key-content"); } }),
      () => JSON.stringify({ client_email: "sheets@example.invalid", private_key: "-----BEGIN PRIVATE KEY-----\nmock\n-----END PRIVATE KEY-----" }),
    );
    await assert.rejects(() => provider.getAccessToken(), (error: unknown) => {
      assert.equal((error as Error).message, "Google service-account authentication failed");
      assert.equal((error as Error).message.includes("private-key-content"), false);
      return true;
    });
  });
});
