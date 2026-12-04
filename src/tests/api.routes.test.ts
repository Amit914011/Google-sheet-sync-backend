import { describe, it, before, after, afterEach, beforeEach, mock } from "node:test";
import assert from "node:assert";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../app";
import { Integration } from "../models/Integration";
import { IntegrationRow } from "../models/IntegrationRow";
import { SyncRun } from "../models/SyncRun";
import { AuditEvent } from "../models/AuditEvent";
import { AuthSession } from "../models/AuthSession";
import { AuthUser } from "../models/AuthUser";
import { hashSecret } from "../services/auth.service";
import { syncService } from "../services/sync.service";

/**
 * HTTP-level regression tests. Mongoose models are stubbed, so no database
 * (and in particular no production database) is ever contacted.
 */

const chain = (result: unknown) => {
  const c: Record<string, unknown> = {};
  for (const method of ["select", "sort", "skip", "limit"]) {
    c[method] = () => c;
  }
  c.lean = () => Promise.resolve(result);
  return c;
};

let server: Server;
let baseUrl: string;
const rawSession = "local-test-session-value";
const csrfToken = "local-test-csrf-value";
const session = { _id: "session-id", userId: "user-id", csrfHash: hashSecret(csrfToken) };
const admin = { _id: "user-id", username: "local-admin", email: "admin@example.test", role: "admin", active: true };

before(async () => {
  const app = createApp({ frontendUrl: "http://localhost:5173", rateLimitMax: 10_000 });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  mock.method(AuthSession, "findOne", () => ({ select: () => ({ lean: () => Promise.resolve(session) }) }) as never);
  mock.method(AuthUser, "findById", () => ({ select: () => ({ lean: () => Promise.resolve(admin) }) }) as never);
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  mock.restoreAll();
});

const withSession = (headers: Record<string, string> = {}) => ({
  Cookie: `gsa_session=${encodeURIComponent(rawSession)}; gsa_csrf=${encodeURIComponent(csrfToken)}`,
  ...headers,
});

const withStateChange = (headers: Record<string, string> = {}) => withSession({
  Origin: "http://localhost:5173",
  "X-CSRF-Token": csrfToken,
  ...headers,
});

const leanIntegration = {
  integrationId: "int_abc",
  name: "Leads sheet",
  description: "",
  status: "active",
  leadSource: "google_sheets",
  sheetName: "Leads",
  headerRow: 1,
  fieldMappings: [{ sheetColumn: "Name", leadField: "name" }],
  assignment: { type: "unassigned", rule: "" },
  syncPolicy: { policy: "newrows", pollingIntervalMinutes: 5 },
  tokenHash: "should-never-be-returned",
};

describe("GET /api/v1/integration-rows", () => {
  it("returns authenticated, paginated rows with mapped fields and honest CRM status", async () => {
    const sourceIntegration = {
      integrationId: "int_rows",
      name: "Website Leads Sheet",
      spreadsheetId: "sheet-reference",
      fieldMappings: [
        { sheetColumn: "name", leadField: "name" },
        { sheetColumn: "email", leadField: "email" },
        { sheetColumn: "number", leadField: "phone" },
        { sheetColumn: "company", leadField: "company" },
        { sheetColumn: "address", leadField: "address" },
        { sheetColumn: "note", leadField: "message" },
      ],
    };
    const timestamp = new Date("2026-12-04T10:00:00.000Z");
    const sourceRow = {
      _id: "row-id",
      integrationId: "int_rows",
      sheetName: "Leads",
      rowNumber: 3,
      record: { Name: "amit", Email: "amit@gmial.com", Number: "9876543212", Company: "tech", Address: "Lucknow", Note: "New Lead" },
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    let capturedFilter: Record<string, unknown> | undefined;
    mock.method(Integration, "find", () => chain([sourceIntegration]));
    mock.method(IntegrationRow, "find", (filter: Record<string, unknown>) => {
      capturedFilter = filter;
      return chain([sourceRow]);
    });
    mock.method(IntegrationRow, "countDocuments", () => Promise.resolve(1));

    const response = await fetch(`${baseUrl}/api/v1/integration-rows?page=1&limit=5&q=amit`, { headers: withSession() });
    const body = await response.json() as { code: string; data: { items: Array<Record<string, unknown>>; total: number; page: number; limit: number } };
    const item = body.data.items[0] as { fields: Record<string, unknown>; recordType: string; crmLeadStatus: string; integrationName: string; spreadsheetId: string; rowNumber: number };

    assert.equal(response.status, 200);
    assert.equal(body.code, "OK");
    assert.equal(body.data.total, 1);
    assert.equal(body.data.page, 1);
    assert.equal(body.data.limit, 5);
    assert.equal(item.recordType, "integration_record");
    assert.equal(item.crmLeadStatus, "not_verified");
    assert.equal(item.integrationName, "Website Leads Sheet");
    assert.equal(item.spreadsheetId, "sheet-reference");
    assert.equal(item.rowNumber, 3);
    assert.equal(item.fields.name, "amit");
    assert.equal(item.fields.email, "amit@gmial.com");
    assert.equal(item.fields.phone, "9876543212");
    assert.equal(item.fields.company, "tech");
    assert.equal(item.fields.address, "Lucknow");
    assert.equal(item.fields.message, "New Lead");
    const searchClauses = capturedFilter?.$or as Array<Record<string, unknown>>;
    assert.equal(searchClauses.length, 4);
    assert.equal(String(searchClauses[0]["record.name"]), "/amit/i");
  });

  it("rejects unauthorized access", async () => {
    const response = await fetch(`${baseUrl}/api/v1/integration-rows`);
    assert.equal(response.status, 401);
  });

  it("enforces bounded pagination query parameters", async () => {
    const response = await fetch(`${baseUrl}/api/v1/integration-rows?limit=101`, { headers: withSession() });
    assert.equal(response.status, 400);
    assert.equal((await response.json() as { code: string }).code, "VALIDATION_ERROR");
  });

  it("returns an empty page when there are no persisted records", async () => {
    mock.method(Integration, "find", () => chain([]));
    mock.method(IntegrationRow, "find", () => chain([]));
    mock.method(IntegrationRow, "countDocuments", () => Promise.resolve(0));
    const response = await fetch(`${baseUrl}/api/v1/integration-rows`, { headers: withSession() });
    const body = await response.json() as { data: { items: unknown[]; total: number } };
    assert.equal(response.status, 200);
    assert.deepEqual(body.data.items, []);
    assert.equal(body.data.total, 0);
  });

  it("omits missing optional mapped values without failing the record response", async () => {
    mock.method(Integration, "find", () => chain([{
      integrationId: "int_rows",
      name: "Website Leads Sheet",
      fieldMappings: [
        { sheetColumn: "name", leadField: "name" },
        { sheetColumn: "email", leadField: "email" },
        { sheetColumn: "number", leadField: "phone" },
      ],
    }]));
    mock.method(IntegrationRow, "find", () => chain([{
      _id: "row-with-missing-optional-fields",
      integrationId: "int_rows",
      sheetName: "Leads",
      rowNumber: 3,
      record: { Name: "Amit" },
      createdAt: new Date(),
      updatedAt: new Date(),
    }]));
    mock.method(IntegrationRow, "countDocuments", () => Promise.resolve(1));
    const response = await fetch(`${baseUrl}/api/v1/integration-rows`, { headers: withSession() });
    const body = await response.json() as { data: { items: Array<{ fields: Record<string, unknown> }> } };
    assert.equal(response.status, 200);
    assert.equal(body.data.items[0].fields.name, "Amit");
    assert.equal(body.data.items[0].fields.email, undefined);
    assert.equal(body.data.items[0].fields.phone, undefined);
  });

  it("keeps database failures structured and does not expose internals", async () => {
    mock.method(Integration, "find", () => { throw new Error("database detail must stay private"); });
    const response = await fetch(`${baseUrl}/api/v1/integration-rows`, { headers: withSession() });
    const body = await response.json() as { code: string; message: string };
    assert.equal(response.status, 500);
    assert.equal(body.code, "INTERNAL_SERVER_ERROR");
    assert.equal(body.message.includes("database detail"), false);
  });
});

describe("GET /api/v1/integrations (regression: HTTP 500)", () => {
  it("returns 200 and strips tokenHash from lean results", async () => {
    mock.method(Integration, "find", () => chain([leanIntegration]));
    mock.method(Integration, "countDocuments", () => Promise.resolve(1));

    const res = await fetch(`${baseUrl}/api/v1/integrations?page=1&limit=20`, { headers: withSession() });
    const body = (await res.json()) as {
      code: string;
      data: { items: Array<Record<string, unknown>>; total: number; limit: number };
    };

    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.code, "OK");
    assert.strictEqual(body.data.total, 1);
    assert.strictEqual(body.data.limit, 20);
    assert.strictEqual(body.data.items.length, 1);
    assert.strictEqual(body.data.items[0].name, "Leads sheet");
    assert.ok(!("tokenHash" in body.data.items[0]));
  });

  it("works without any query string", async () => {
    mock.method(Integration, "find", () => chain([]));
    mock.method(Integration, "countDocuments", () => Promise.resolve(0));

    const res = await fetch(`${baseUrl}/api/v1/integrations`, { headers: withSession() });
    assert.strictEqual(res.status, 200);
  });

  it("rejects an invalid query with 400 instead of 500", async () => {
    const res = await fetch(`${baseUrl}/api/v1/integrations?limit=1000`, { headers: withSession() });
    const body = (await res.json()) as { code: string };
    assert.strictEqual(res.status, 400);
    assert.strictEqual(body.code, "VALIDATION_ERROR");
  });
});

describe("GET /api/v1/integrations/:id", () => {
  it("returns the integration without tokenHash", async () => {
    mock.method(Integration, "findOne", () => chain(leanIntegration));
    const res = await fetch(`${baseUrl}/api/v1/integrations/int_abc`, { headers: withSession() });
    const body = (await res.json()) as { data: { integration: Record<string, unknown> } };
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.data.integration.integrationId, "int_abc");
    assert.ok(!("tokenHash" in body.data.integration));
  });

  it("returns 404 when missing", async () => {
    mock.method(Integration, "findOne", () => chain(null));
    const res = await fetch(`${baseUrl}/api/v1/integrations/int_missing`, { headers: withSession() });
    assert.strictEqual(res.status, 404);
  });
});

describe("GET /api/v1/dashboard/summary (regression: HTTP 404)", () => {
  it("returns the summary shape the frontend expects", async () => {
    const lastSyncAt = new Date("2026-01-01T00:00:00.000Z");
    mock.method(Integration, "countDocuments", (filter: { status?: unknown }) => {
      if (filter.status === "active") return Promise.resolve(2);
      if (filter.status === "paused") return Promise.resolve(1);
      return Promise.resolve(5);
    });
    mock.method(SyncRun, "countDocuments", () => Promise.resolve(3));
    mock.method(Integration, "findOne", () => chain({ lastSyncAt }));

    const res = await fetch(`${baseUrl}/api/v1/dashboard/summary`, { headers: withSession() });
    const body = (await res.json()) as {
      code: string;
      data: Record<string, unknown>;
    };

    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.code, "OK");
    assert.deepStrictEqual(body.data, {
      totalIntegrations: 5,
      activeIntegrations: 2,
      pausedIntegrations: 1,
      recentSyncErrors: 3,
      lastSyncAt: lastSyncAt.toISOString(),
    });
  });

  it("returns lastSyncAt null when nothing has synced", async () => {
    mock.method(Integration, "countDocuments", () => Promise.resolve(0));
    mock.method(SyncRun, "countDocuments", () => Promise.resolve(0));
    mock.method(Integration, "findOne", () => chain(null));

    const res = await fetch(`${baseUrl}/api/v1/dashboard/summary`, { headers: withSession() });
    const body = (await res.json()) as { data: { lastSyncAt: unknown } };
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.data.lastSyncAt, null);
  });
});

describe("POST /api/v1/integrations", () => {
  const validBody = {
    name: "New integration",
    leadSource: "google_sheets",
    sheetName: "Leads",
    headerRow: 1,
    fieldMappings: [{ sheetColumn: "Name", leadField: "name" }],
    assignment: { type: "unassigned", rule: "" },
    syncPolicy: { policy: "newrows", pollingIntervalMinutes: 5 },
  };

  it("rejects an invalid body with 400", async () => {
    const res = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: "POST",
      headers: withStateChange({ "Content-Type": "application/json" }),
      body: JSON.stringify({ ...validBody, fieldMappings: [] }),
    });
    assert.strictEqual(res.status, 400);
  });

  it("returns a one-time token and never the stored hash", async () => {
    mock.method(Integration, "create", (data: Record<string, unknown>) =>
      Promise.resolve({ toObject: () => ({ ...data, _id: "1" }) }),
    );
    const auditWrites: unknown[] = [];
    mock.method(AuditEvent, "create", (data: unknown) => {
      auditWrites.push(data);
      return Promise.resolve({});
    });

    const res = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: "POST",
      headers: withStateChange({ "Content-Type": "application/json" }),
      body: JSON.stringify(validBody),
    });
    const body = (await res.json()) as {
      data: { token: string; integration: Record<string, unknown> };
    };

    assert.strictEqual(res.status, 201);
    assert.strictEqual(typeof body.data.token, "string");
    assert.strictEqual(body.data.token.length, 64);
    assert.ok(!("tokenHash" in body.data.integration));
    assert.strictEqual((auditWrites[0] as { actorId: string }).actorId, "user-id");
  });

  it("returns a successful mutation with an explicit warning when audit recording fails", async () => {
    mock.method(Integration, "create", (data: Record<string, unknown>) =>
      Promise.resolve({ toObject: () => ({ ...data, _id: "1" }) }),
    );
    mock.method(AuditEvent, "create", () => Promise.reject(new Error("audit store unavailable")));
    mock.method(console, "error", () => undefined);

    const res = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: "POST",
      headers: withStateChange({ "Content-Type": "application/json" }),
      body: JSON.stringify(validBody),
    });
    const body = (await res.json()) as { data: { auditWarning?: string } };

    assert.strictEqual(res.status, 201);
    assert.strictEqual(
      body.data.auditWarning,
      "Operation completed, but its audit event could not be recorded",
    );
  });

  it("returns 400 JSON (not 500) for malformed JSON bodies", async () => {
    const res = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: "POST",
      headers: withStateChange({ "Content-Type": "application/json" }),
      body: "{ not json",
    });
    const body = (await res.json()) as { code: string };
    assert.strictEqual(res.status, 400);
    assert.ok(typeof body.code === "string");
  });
});

describe("integration sync endpoints", () => {
  it("runs connection diagnostics without importing records and returns sanitized readiness", async () => {
    mock.method(Integration, "findOne", () => chain({ ...leanIntegration, spreadsheetId: "sheet-id" }));
    const auditWrites: unknown[] = [];
    mock.method(AuditEvent, "create", (data: unknown) => { auditWrites.push(data); return Promise.resolve({}); });
    mock.method(syncService, "syncIntegration", () => { throw new Error("connection test must not start a sync"); });

    const response = await fetch(`${baseUrl}/api/v1/integrations/int_abc/test-connection`, {
      method: "POST",
      headers: withStateChange({ "Content-Type": "application/json" }),
    });
    const body = await response.json() as { data: { status: string; canSync: boolean; blockers: string[] } };

    assert.equal(response.status, 200);
    assert.equal(body.data.status, "not_configured");
    assert.equal(body.data.canSync, false);
    assert.match(body.data.blockers.join(" "), /credentials/);
    assert.equal((auditWrites[0] as { eventType: string }).eventType, "connection.tested");
  });

  it("allows an authenticated admin to trigger a manual sync", async () => {
    mock.method(syncService, "syncIntegration", async () => ({
      integrationId: "int_1", status: "success", rowsRead: 1, rowsImported: 1, rowsCreated: 1, rowsUpdated: 0,
      rowsSkipped: 0, duplicateCount: 0, errorCount: 0, startedAt: new Date(), finishedAt: new Date(),
    }) as never);
    const response = await fetch(`${baseUrl}/api/v1/integrations/int_1/sync`, { method: "POST", headers: withStateChange({ "Content-Type": "application/json" }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { data: { sync: { status: string } } }).data.sync.status, "success");
  });

  it("returns baseline initialization as a successful non-importing operation", async () => {
    mock.method(syncService, "syncIntegration", async () => ({
      integrationId: "int_1", status: "skipped", baselineInitialized: true,
      rowsRead: 0, rowsImported: 0, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: 0,
      duplicateCount: 0, errorCount: 0, errorSummary: "Initial baseline established; historical rows were skipped",
      startedAt: new Date(), finishedAt: new Date(),
    }) as never);
    const response = await fetch(`${baseUrl}/api/v1/integrations/int_1/sync`, { method: "POST", headers: withStateChange({ "Content-Type": "application/json" }) });
    const body = await response.json() as { code: string; message: string; data: { sync: { baselineInitialized: boolean; rowsImported: number } } };
    assert.equal(response.status, 200);
    assert.equal(body.code, "OK");
    assert.match(body.message, /historical rows were skipped/i);
    assert.equal(body.data.sync.baselineInitialized, true);
    assert.equal(body.data.sync.rowsImported, 0);
  });

  it("keeps manual sync protected by the dashboard session and CSRF middleware", async () => {
    const response = await fetch(`${baseUrl}/api/v1/integrations/int_1/sync`, { method: "POST", headers: { "Content-Type": "application/json" } });
    assert.equal(response.status, 401);
  });
});

describe("DELETE /api/v1/integrations/:id", () => {
  it("blocks deletion of an active integration", async () => {
    mock.method(Integration, "findOne", () => Promise.resolve({ _id: "mongo-id", status: "active" }));
    let deleteCalls = 0;
    mock.method(Integration, "deleteOne", () => { deleteCalls += 1; return Promise.resolve({ deletedCount: 1 }); });

    const res = await fetch(`${baseUrl}/api/v1/integrations/int_abc`, {
      method: "DELETE",
      headers: withStateChange({ "Content-Type": "application/json" }),
    });

    assert.strictEqual(res.status, 409);
    assert.strictEqual(deleteCalls, 0);
  });

  it("deletes only the integration document and retains dependent records", async () => {
    mock.method(Integration, "findOne", () => Promise.resolve({ _id: "mongo-id", status: "draft" }));
    let deleteCalls = 0;
    mock.method(Integration, "deleteOne", () => { deleteCalls += 1; return Promise.resolve({ deletedCount: 1 }); });
    mock.method(AuditEvent, "create", () => Promise.resolve({}));

    const res = await fetch(`${baseUrl}/api/v1/integrations/int_abc`, {
      method: "DELETE",
      headers: withStateChange({ "Content-Type": "application/json" }),
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(deleteCalls, 1);
    const body = await res.json() as { data: { integrationId: string } };
    assert.strictEqual(body.data.integrationId, "int_abc");
  });

  it("rejects unauthorized deletion", async () => {
    const res = await fetch(`${baseUrl}/api/v1/integrations/int_abc`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
    });
    assert.strictEqual(res.status, 401);
  });
});

describe("PATCH /api/v1/integrations/:id", () => {
  it("refuses to update an archived integration", async () => {
    mock.method(Integration, "findOne", () => Promise.resolve({ status: "archived" }));
    let auditCalls = 0;
    mock.method(AuditEvent, "create", () => {
      auditCalls += 1;
      return Promise.resolve({});
    });
    const res = await fetch(`${baseUrl}/api/v1/integrations/int_abc`, {
      method: "PATCH",
      headers: withStateChange({ "Content-Type": "application/json" }),
      body: JSON.stringify({ name: "renamed" }),
    });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(auditCalls, 0);
  });
});

describe("error handling", () => {
  it("returns JSON 404 for unknown routes", async () => {
    const res = await fetch(`${baseUrl}/api/v1/does-not-exist`, { headers: withSession() });
    const body = (await res.json()) as { code: string };
    assert.strictEqual(res.status, 404);
    assert.strictEqual(body.code, "NOT_FOUND");
  });

  it("hides internal error details on 5xx", async () => {
    mock.method(Integration, "find", () => {
      throw new Error("internal-db-host.example exploded");
    });
    mock.method(console, "error", () => undefined);

    const res = await fetch(`${baseUrl}/api/v1/integrations`, { headers: withSession() });
    const text = await res.text();
    assert.strictEqual(res.status, 500);
    assert.ok(!text.includes("internal-db-host"));
  });

  it("health endpoint responds", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    const body = (await res.json()) as { success: boolean };
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.success, true);
  });
});
