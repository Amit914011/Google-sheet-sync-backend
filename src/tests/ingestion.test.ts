import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../app";
import { Integration } from "../models/Integration";
import { IntegrationRow } from "../models/IntegrationRow";
import { generateToken } from "../services/token.service";

let server: Server;
let baseUrl: string;
let rowLookup: (filter: Record<string, unknown>) => unknown = () => null;
const pair = generateToken();
const validIntegration = {
  integrationId: "int_test",
  tokenHash: pair.tokenHash,
  status: "active",
  sheetName: "Leads",
  headerRow: 1,
};
type TestIntegration = typeof validIntegration & {
  fieldMappings?: Array<{ sheetColumn: string; leadField: string }>;
};
const validBody = {
  integrationId: "int_test",
  sheetName: "Leads",
  rowNumber: 2,
  record: { Name: "Example", Phone: "0000000000" },
};

before(async () => {
  server = createApp({ frontendUrl: "http://localhost:5173", rateLimitMax: 10_000 }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  rowLookup = () => null;
  mock.method(IntegrationRow, "findOne", (filter: Record<string, unknown>) => ({
    lean: () => Promise.resolve(rowLookup(filter)),
  }) as never);
});

after(async () => new Promise<void>((resolve) => server.close(() => resolve())));
afterEach(() => mock.restoreAll());

const mockIntegration = (integration: TestIntegration | null) => {
  mock.method(Integration, "findOne", () => ({
    select: () => Promise.resolve(integration),
  }) as never);
};

const send = (body: unknown = validBody, authorization?: string) => fetch(`${baseUrl}/api/v1/ingestion/rows`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    ...(authorization ? { Authorization: authorization } : {}),
  },
  body: JSON.stringify(body),
});

describe("POST /api/v1/ingestion/rows", { concurrency: false }, () => {
  it("registers the route and upserts an authenticated row without returning credentials", async () => {
    mockIntegration(validIntegration);
    const writes: unknown[][] = [];
    mock.method(IntegrationRow, "findOneAndUpdate", (...args: unknown[]) => {
      writes.push(args);
      return Promise.resolve({});
    });

    const response = await send(validBody, `Bearer ${pair.plainToken}`);
    const result = await response.json() as { code: string; data: Record<string, unknown> };
    assert.equal(response.status, 200);
    assert.equal(result.code, "OK");
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0][0], { integrationId: "int_test", sheetName: "Leads", rowNumber: 2 });
    const update = writes[0][1] as { $set: Record<string, unknown>; $setOnInsert: Record<string, unknown> };
    assert.equal(Object.hasOwn(update.$set, "rowNumber"), false);
    assert.equal(update.$setOnInsert.rowNumber, 2);
    assert.equal(JSON.stringify(result).includes(pair.plainToken), false);
    assert.equal(JSON.stringify(result).includes(pair.tokenHash), false);
  });

  it("rejects absent or malformed Bearer credentials", async () => {
    for (const header of [undefined, "Basic abc", "Bearer ", "Bearer a b"]) {
      const response = await send(validBody, header);
      assert.equal(response.status, 401);
    }
  });

  it("rejects invalid tokens and credentials for a different integration", async () => {
    mockIntegration(validIntegration);
    let response = await send(validBody, "Bearer invalid");
    assert.equal(response.status, 401);

    const otherIntegrationToken = generateToken();
    mockIntegration({ ...validIntegration, integrationId: "int_other", tokenHash: otherIntegrationToken.tokenHash });
    response = await send(validBody, `Bearer ${pair.plainToken}`);
    assert.equal(response.status, 401);
  });

  it("rejects inactive or missing integrations", async () => {
    mockIntegration({ ...validIntegration, status: "paused" });
    assert.equal((await send(validBody, `Bearer ${pair.plainToken}`)).status, 403);
    mockIntegration(null);
    assert.equal((await send(validBody, `Bearer ${pair.plainToken}`)).status, 401);
  });

  it("validates required payload fields and supported record values before writing", async () => {
    mockIntegration(validIntegration);
    for (const body of [
      { ...validBody, integrationId: "" },
      { ...validBody, sheetName: "" },
      { ...validBody, rowNumber: 1 },
      { ...validBody, record: {} },
      { ...validBody, record: { "bad.name": "x" } },
      { ...validBody, record: { Name: { nested: true } } },
    ]) {
      const response = await send(body, `Bearer ${pair.plainToken}`);
      assert.equal(response.status, 400);
    }
  });

  it("upserts edited rows and recovers from a duplicate-key upsert race", async () => {
    mockIntegration(validIntegration);
    let calls = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", (..._args: unknown[]) => {
      calls += 1;
      if (calls === 1) return Promise.reject(Object.assign(new Error("duplicate"), { code: 11000 }));
      return Promise.resolve({});
    });

    const response = await send({ ...validBody, record: { Name: "Edited" } }, `Bearer ${pair.plainToken}`);
    assert.equal(response.status, 200);
    assert.equal(calls, 2);
  });

  it("returns a deterministic conflict when a row-number retry also hits a duplicate key", async () => {
    mockIntegration(validIntegration);
    mock.method(IntegrationRow, "findOneAndUpdate", () =>
      Promise.reject(Object.assign(new Error("duplicate row identity"), {
        code: 11000,
        keyPattern: { integrationId: 1, sheetName: 1, rowNumber: 1 },
      })),
    );

    const response = await send(validBody, `Bearer ${pair.plainToken}`);
    const body = await response.json() as { code: string };
    assert.equal(response.status, 409);
    assert.equal(body.code, "DUPLICATE_ROW_IDENTITY");
  });

  it("resubmitting an edited row updates the same source identity", async () => {
    mockIntegration(validIntegration);
    const writes: unknown[][] = [];
    mock.method(IntegrationRow, "findOneAndUpdate", (...args: unknown[]) => {
      writes.push(args);
      return Promise.resolve({});
    });

    await send(validBody, `Bearer ${pair.plainToken}`);
    await send({ ...validBody, record: { Name: "Updated" } }, `Bearer ${pair.plainToken}`);
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0][0], writes[1][0]);
    assert.deepEqual((writes[1][1] as { $set: { record: unknown } }).$set.record, { Name: "Updated" });
  });

  it("uses a configured external record ID when the row number changes", async () => {
    mockIntegration({
      ...validIntegration,
      fieldMappings: [{ sheetColumn: "External ID", leadField: "external_record_id" }],
    });
    const writes: unknown[][] = [];
    mock.method(IntegrationRow, "findOneAndUpdate", (...args: unknown[]) => {
      writes.push(args);
      return Promise.resolve({});
    });

    await send({ ...validBody, rowNumber: 2, record: { "External ID": "lead-1", Name: "Example" } }, `Bearer ${pair.plainToken}`);
    await send({ ...validBody, rowNumber: 8, record: { "External ID": "lead-1", Name: "Updated" } }, `Bearer ${pair.plainToken}`);

    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0][0], { integrationId: "int_test", sheetName: "Leads", externalRecordId: "lead-1" });
    assert.deepEqual(writes[0][0], writes[1][0]);
    assert.equal((writes[1][1] as { $set: { rowNumber: number } }).$set.rowNumber, 8);
  });

  it("rejects an external identity when only an unrelated legacy row occupies its row number", async () => {
    mockIntegration({
      ...validIntegration,
      fieldMappings: [{ sheetColumn: "External ID", leadField: "external_record_id" }],
    });
    rowLookup = (filter) => "externalRecordId" in filter
      ? null
      : { _id: "legacy-row", rowNumber: 2, record: { Name: "Legacy" } };
    let writes = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => {
      writes += 1;
      return Promise.resolve({});
    });

    const response = await send(
      { ...validBody, record: { "External ID": "lead-1", Name: "New" } },
      `Bearer ${pair.plainToken}`,
    );
    const body = await response.json() as { code: string };
    assert.equal(response.status, 409);
    assert.equal(body.code, "DUPLICATE_ROW_IDENTITY");
    assert.equal(writes, 0);
  });

  it("rejects a missing configured external-ID source column", async () => {
    mockIntegration({
      ...validIntegration,
      fieldMappings: [{ sheetColumn: "External ID", leadField: "external_record_id" }],
    });

    const response = await send(
      { ...validBody, record: { Name: "Missing identity" } },
      `Bearer ${pair.plainToken}`,
    );
    assert.equal(response.status, 400);
  });

  it("normalizes numeric and string external IDs and enforces the length boundary", async () => {
    mockIntegration({
      ...validIntegration,
      fieldMappings: [{ sheetColumn: "External ID", leadField: "external_record_id" }],
    });
    const writes: unknown[][] = [];
    mock.method(IntegrationRow, "findOneAndUpdate", (...args: unknown[]) => {
      writes.push(args);
      return Promise.resolve({});
    });

    await send(
      { ...validBody, record: { "External ID": 42, Name: "Numeric" } },
      `Bearer ${pair.plainToken}`,
    );
    await send(
      { ...validBody, rowNumber: 3, record: { "External ID": "42", Name: "String" } },
      `Bearer ${pair.plainToken}`,
    );
    assert.equal((writes[0][0] as { externalRecordId: string }).externalRecordId, "42");
    assert.equal((writes[1][0] as { externalRecordId: string }).externalRecordId, "42");

    const maxResponse = await send(
      { ...validBody, rowNumber: 4, record: { "External ID": "x".repeat(200) } },
      `Bearer ${pair.plainToken}`,
    );
    assert.equal(maxResponse.status, 200);

    const overMaxResponse = await send(
      { ...validBody, rowNumber: 5, record: { "External ID": "x".repeat(201) } },
      `Bearer ${pair.plainToken}`,
    );
    assert.equal(overMaxResponse.status, 400);
  });

  it("rejects missing or malformed external record IDs before writing", async () => {
    mockIntegration({
      ...validIntegration,
      fieldMappings: [{ sheetColumn: "External ID", leadField: "external_record_id" }],
    });
    let writes = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => {
      writes += 1;
      return Promise.resolve({});
    });

    for (const externalId of ["", "   ", null, true, { nested: true }]) {
      const response = await send({ ...validBody, record: { "External ID": externalId } }, `Bearer ${pair.plainToken}`);
      assert.equal(response.status, 400);
    }
    assert.equal(writes, 0);
  });

  it("rejects an external ID when the incoming row conflicts with another identified row", async () => {
    mockIntegration({
      ...validIntegration,
      fieldMappings: [{ sheetColumn: "External ID", leadField: "external_record_id" }],
    });
    rowLookup = (filter) => "externalRecordId" in filter
      ? null
      : { _id: "row-8", rowNumber: 8, externalRecordId: "other-lead" };
    let writes = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => {
      writes += 1;
      return Promise.resolve({});
    });

    const response = await send(
      { ...validBody, rowNumber: 8, record: { "External ID": "lead-1", Name: "Example" } },
      `Bearer ${pair.plainToken}`,
    );
    const body = await response.json() as { code: string };
    assert.equal(response.status, 409);
    assert.equal(body.code, "DUPLICATE_SOURCE_ID");
    assert.equal(writes, 0);
  });

  it("recovers an external-ID duplicate-key race only when the winner is the same row", async () => {
    mockIntegration({
      ...validIntegration,
      fieldMappings: [{ sheetColumn: "External ID", leadField: "external_record_id" }],
    });
    let lookups = 0;
    rowLookup = (filter) => {
      lookups += 1;
      if ("externalRecordId" in filter && lookups >= 3) return { _id: "row-2", rowNumber: 2, externalRecordId: "lead-1" };
      return null;
    };
    let writes = 0;
    mock.method(IntegrationRow, "findOneAndUpdate", () => {
      writes += 1;
      if (writes === 1) return Promise.reject(Object.assign(new Error("duplicate"), { code: 11000 }));
      return Promise.resolve({});
    });

    const response = await send(
      { ...validBody, record: { "External ID": "lead-1", Name: "Example" } },
      `Bearer ${pair.plainToken}`,
    );
    assert.equal(response.status, 200);
    assert.equal(writes, 2);
  });

  it("does not return success when persistence fails", async () => {
    mockIntegration(validIntegration);
    mock.method(IntegrationRow, "findOneAndUpdate", () => Promise.reject(new Error("database unavailable")));
    mock.method(console, "error", () => undefined);

    const response = await send(validBody, `Bearer ${pair.plainToken}`);
    assert.equal(response.status, 500);
    assert.equal((await response.json() as { code: string }).code, "INTERNAL_SERVER_ERROR");
  });
});
