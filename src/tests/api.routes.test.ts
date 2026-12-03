import { describe, it, before, after, afterEach, mock } from "node:test";
import assert from "node:assert";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../app";
import { Integration } from "../models/Integration";
import { SyncRun } from "../models/SyncRun";
import { AuditEvent } from "../models/AuditEvent";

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

before(async () => {
  const app = createApp({ rateLimitMax: 10_000 });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  mock.restoreAll();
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

describe("GET /api/v1/integrations (regression: HTTP 500)", () => {
  it("returns 200 and strips tokenHash from lean results", async () => {
    mock.method(Integration, "find", () => chain([leanIntegration]));
    mock.method(Integration, "countDocuments", () => Promise.resolve(1));

    const res = await fetch(`${baseUrl}/api/v1/integrations?page=1&limit=20`);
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

    const res = await fetch(`${baseUrl}/api/v1/integrations`);
    assert.strictEqual(res.status, 200);
  });

  it("rejects an invalid query with 400 instead of 500", async () => {
    const res = await fetch(`${baseUrl}/api/v1/integrations?limit=1000`);
    const body = (await res.json()) as { code: string };
    assert.strictEqual(res.status, 400);
    assert.strictEqual(body.code, "VALIDATION_ERROR");
  });
});

describe("GET /api/v1/integrations/:id", () => {
  it("returns the integration without tokenHash", async () => {
    mock.method(Integration, "findOne", () => chain(leanIntegration));
    const res = await fetch(`${baseUrl}/api/v1/integrations/int_abc`);
    const body = (await res.json()) as { data: { integration: Record<string, unknown> } };
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.data.integration.integrationId, "int_abc");
    assert.ok(!("tokenHash" in body.data.integration));
  });

  it("returns 404 when missing", async () => {
    mock.method(Integration, "findOne", () => chain(null));
    const res = await fetch(`${baseUrl}/api/v1/integrations/int_missing`);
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

    const res = await fetch(`${baseUrl}/api/v1/dashboard/summary`);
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

    const res = await fetch(`${baseUrl}/api/v1/dashboard/summary`);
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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...validBody, fieldMappings: [] }),
    });
    assert.strictEqual(res.status, 400);
  });

  it("returns a one-time token and never the stored hash", async () => {
    mock.method(Integration, "create", (data: Record<string, unknown>) =>
      Promise.resolve({ toObject: () => ({ ...data, _id: "1" }) }),
    );
    mock.method(AuditEvent, "create", () => Promise.resolve({}));

    const res = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validBody),
    });
    const body = (await res.json()) as {
      data: { token: string; integration: Record<string, unknown> };
    };

    assert.strictEqual(res.status, 201);
    assert.strictEqual(typeof body.data.token, "string");
    assert.strictEqual(body.data.token.length, 64);
    assert.ok(!("tokenHash" in body.data.integration));
  });

  it("returns 400 JSON (not 500) for malformed JSON bodies", async () => {
    const res = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{ not json",
    });
    const body = (await res.json()) as { code: string };
    assert.strictEqual(res.status, 400);
    assert.ok(typeof body.code === "string");
  });
});

describe("PATCH /api/v1/integrations/:id", () => {
  it("refuses to update an archived integration", async () => {
    mock.method(Integration, "findOne", () => Promise.resolve({ status: "archived" }));
    const res = await fetch(`${baseUrl}/api/v1/integrations/int_abc`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "renamed" }),
    });
    assert.strictEqual(res.status, 400);
  });
});

describe("error handling", () => {
  it("returns JSON 404 for unknown routes", async () => {
    const res = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    const body = (await res.json()) as { code: string };
    assert.strictEqual(res.status, 404);
    assert.strictEqual(body.code, "NOT_FOUND");
  });

  it("hides internal error details on 5xx", async () => {
    mock.method(Integration, "find", () => {
      throw new Error("internal-db-host.example exploded");
    });
    mock.method(console, "error", () => undefined);

    const res = await fetch(`${baseUrl}/api/v1/integrations`);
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
