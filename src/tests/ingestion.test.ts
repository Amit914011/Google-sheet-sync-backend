import { after, afterEach, before, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../app";
import { Integration } from "../models/Integration";
import { IntegrationRow } from "../models/IntegrationRow";
import { generateToken } from "../services/token.service";

let server: Server;
let baseUrl: string;
const pair = generateToken();
const validIntegration = {
  integrationId: "int_test",
  tokenHash: pair.tokenHash,
  status: "active",
  sheetName: "Leads",
  headerRow: 1,
};
const validBody = {
  integrationId: "int_test",
  sheetName: "Leads",
  rowNumber: 2,
  record: { Name: "Example", Phone: "0000000000" },
};

before(async () => {
  server = createApp({ rateLimitMax: 10_000 }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => new Promise<void>((resolve) => server.close(() => resolve())));
afterEach(() => mock.restoreAll());

const mockIntegration = (integration: typeof validIntegration | null) => {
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

describe("POST /api/v1/ingestion/rows", () => {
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

  it("does not return success when persistence fails", async () => {
    mockIntegration(validIntegration);
    mock.method(IntegrationRow, "findOneAndUpdate", () => Promise.reject(new Error("database unavailable")));
    mock.method(console, "error", () => undefined);

    const response = await send(validBody, `Bearer ${pair.plainToken}`);
    assert.equal(response.status, 500);
    assert.equal((await response.json() as { code: string }).code, "INTERNAL_SERVER_ERROR");
  });
});
