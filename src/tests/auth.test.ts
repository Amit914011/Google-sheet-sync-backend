import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../app";
import { AuthSession } from "../models/AuthSession";
import { AuthUser } from "../models/AuthUser";
import { Integration } from "../models/Integration";
import { hashPassword, hashSecret } from "../services/auth.service";

const rawSession = "local-test-session-value";
const csrfToken = "local-test-csrf-value";
const session = { _id: "session-id", userId: "user-id", csrfHash: hashSecret(csrfToken) };
const admin = { _id: "user-id", username: "local-admin", email: "admin@example.test", role: "admin", active: true };
let server: Server;
let baseUrl: string;
let issuedSession: Record<string, unknown> | null | undefined;

before(async () => {
  server = createApp({
    frontendUrl: "http://localhost:5173",
    rateLimitMax: 1000,
    trustProxy: true,
    jwt: { secret: "local-test-jwt-secret-012345678901234567890123", issuer: "test-issuer", audience: "test-audience", accessTtlSeconds: 300 },
  }).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  issuedSession = undefined;
  mock.method(AuthSession, "findOne", () => ({ select: () => ({ lean: () => Promise.resolve(issuedSession === undefined ? session : issuedSession) }) }) as never);
  mock.method(AuthUser, "findById", () => ({ select: () => ({ lean: () => Promise.resolve(admin) }) }) as never);
});
afterEach(() => mock.restoreAll());

const withSession = (headers: Record<string, string> = {}) => ({
  Cookie: `gsa_session=${encodeURIComponent(rawSession)}; gsa_csrf=${encodeURIComponent(csrfToken)}`,
  ...headers,
});

describe("dashboard session authorization", () => {
  it("marks cookies Secure when the request is forwarded over HTTPS", async () => {
    const response = await fetch(`${baseUrl}/api/v1/auth/csrf`, {
      headers: { Origin: "http://localhost:5173", "X-Forwarded-Proto": "https" },
    });
    const csrfCookie = response.headers.getSetCookie().find((value) => value.startsWith("gsa_csrf="));
    assert.ok(csrfCookie);
    assert.equal(/;\s*Secure/i.test(csrfCookie), true);
    assert.equal(/Domain=/i.test(csrfCookie), false);
  });

  it("sets an HttpOnly local session cookie, restores the session on refresh, and clears it on logout", async () => {
    const passwordHash = await hashPassword("auth-flow-test-password");
    mock.method(AuthUser, "findOne", () => ({ select: () => ({ lean: () => Promise.resolve({ ...admin, passwordHash }) }) }) as never);
    mock.method(AuthSession, "create", (value: Record<string, unknown>) => {
      issuedSession = { ...value, _id: "login-session-id" };
      return Promise.resolve(issuedSession);
    });

    const csrfResponse = await fetch(`${baseUrl}/api/v1/auth/csrf`, { headers: { Origin: "http://localhost:5173" } });
    const initialCsrf = csrfResponse.headers.getSetCookie().find((value) => value.startsWith("gsa_csrf="));
    assert.ok(initialCsrf);
    const initialCsrfPair = initialCsrf.split(";")[0];
    const initialCsrfValue = decodeURIComponent(initialCsrfPair.slice("gsa_csrf=".length));

    const loginResponse = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:5173",
        Cookie: initialCsrfPair,
        "X-CSRF-Token": initialCsrfValue,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ identity: admin.email, password: "auth-flow-test-password" }),
    });
    assert.equal(loginResponse.status, 200);
    assert.equal(loginResponse.headers.get("access-control-allow-origin"), "http://localhost:5173");
    assert.equal(loginResponse.headers.get("access-control-allow-credentials"), "true");

    const loginCookies = loginResponse.headers.getSetCookie();
    const sessionCookie = loginCookies.find((value) => value.startsWith("gsa_session="));
    const accessCookie = loginCookies.find((value) => value.startsWith("gsa_access="));
    const csrfCookie = loginCookies.find((value) => value.startsWith("gsa_csrf="));
    assert.ok(sessionCookie);
    assert.ok(accessCookie);
    assert.equal(/HttpOnly/i.test(accessCookie), true);
    assert.ok(csrfCookie);
    assert.equal(/HttpOnly/i.test(sessionCookie), true);
    assert.equal(/SameSite=Lax/i.test(sessionCookie), true);
    assert.equal(/Path=\/api\/v1/i.test(sessionCookie), true);
    assert.equal(/Max-Age=28800/i.test(sessionCookie), true);
    assert.equal(/Domain=/i.test(sessionCookie), false);
    assert.equal(/;\s*Secure/i.test(sessionCookie), false); // Local HTTP development cookie.
    const sessionPair = sessionCookie.split(";")[0];
    const csrfPair = csrfCookie.split(";")[0];
    const csrfValue = decodeURIComponent(csrfPair.slice("gsa_csrf=".length));
    const cookieHeader = `${sessionPair}; ${csrfPair}`;

    // AuthContext calls this endpoint on mount, including after a page refresh.
    const restoredSession = await fetch(`${baseUrl}/api/v1/auth/session`, { headers: { Cookie: cookieHeader } });
    assert.equal(restoredSession.status, 200);
    assert.equal((await restoredSession.json() as { data: { user: { email: string } } }).data.user.email, admin.email);

    mock.method(AuthSession, "deleteOne", () => {
      issuedSession = null;
      return Promise.resolve({ deletedCount: 1 });
    });
    const logoutResponse = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: { Origin: "http://localhost:5173", Cookie: cookieHeader, "X-CSRF-Token": csrfValue, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(logoutResponse.status, 200);
    const clearedCookies = logoutResponse.headers.getSetCookie();
    const clearedSession = clearedCookies.find((value) => value.startsWith("gsa_session="));
    const clearedCsrf = clearedCookies.find((value) => value.startsWith("gsa_csrf="));
    assert.ok(clearedSession);
    assert.ok(clearedCsrf);
    assert.equal(/Path=\/api\/v1/i.test(clearedSession), true);
    assert.equal(/Expires=Thu, 01 Jan 1970/i.test(clearedSession), true);
    assert.equal(/Path=\/api\/v1/i.test(clearedCsrf), true);
    assert.equal(/Expires=Thu, 01 Jan 1970/i.test(clearedCsrf), true);
    const afterLogout = await fetch(`${baseUrl}/api/v1/auth/session`, { headers: { Cookie: cookieHeader } });
    assert.equal(afterLogout.status, 401);
  });

  it("rejects unauthenticated integration and dashboard requests", async () => {
    const integration = await fetch(`${baseUrl}/api/v1/integrations`);
    const dashboard = await fetch(`${baseUrl}/api/v1/dashboard/summary`);
    assert.equal(integration.status, 401);
    assert.equal(dashboard.status, 401);
  });

  it("creates pending accounts without allowing role or approval mass assignment", async () => {
    mock.method(AuthUser, "findOne", () => ({ select: () => ({ lean: () => Promise.resolve(null) }) }) as never);
    mock.method(AuthUser, "create", (value: Record<string, unknown>) => Promise.resolve({
      username: value.username,
      email: value.email,
      role: value.role,
    }) as never);
    const response = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { ...withSession({ Origin: "http://localhost:5173", "X-CSRF-Token": csrfToken }), "Content-Type": "application/json" },
      body: JSON.stringify({ username: "new-admin", email: "new-admin@example.test", password: "StrongPassword1", role: "user", active: false }),
    });
    assert.equal(response.status, 201);
    const body = await response.json() as { data: { user: { role: string; active: boolean } } };
    assert.equal(body.data.user.role, "pending");
    assert.equal(body.data.user.active, false);
  });

  it("accepts an active admin session", async () => {
    const response = await fetch(`${baseUrl}/api/v1/auth/session`, { headers: withSession() });
    const body = await response.json() as { data: { user: { email: string } } };
    assert.equal(response.status, 200);
    assert.equal(body.data.user.email, admin.email);
  });

  it("authorizes integration listing and strips credential hashes", async () => {
    const row = { integrationId: "int_local", name: "Local", tokenHash: "never-return-this" };
    const chain = { select: () => chain, sort: () => chain, skip: () => chain, limit: () => chain, lean: () => Promise.resolve([row]) };
    mock.method(Integration, "find", () => chain as never);
    mock.method(Integration, "countDocuments", () => Promise.resolve(1));
    const response = await fetch(`${baseUrl}/api/v1/integrations`, { headers: withSession() });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(body.includes("never-return-this"), false);
  });

  it("rejects unauthenticated create and token rotation requests", async () => {
    const headers = { "Content-Type": "application/json" };
    const create = await fetch(`${baseUrl}/api/v1/integrations`, { method: "POST", headers, body: "{}" });
    const rotate = await fetch(`${baseUrl}/api/v1/integrations/int_local/rotate-token`, { method: "POST", headers, body: "{}" });
    assert.equal(create.status, 401);
    assert.equal(rotate.status, 401);
  });

  it("allows an authenticated same-origin state change with a valid CSRF token", async () => {
    mock.method(AuthSession, "deleteOne", () => Promise.resolve({ deletedCount: 1 }));
    const response = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: { ...withSession({ Origin: "http://localhost:5173", "X-CSRF-Token": csrfToken }), "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 200);
  });

  it("rejects invalid or expired sessions", async () => {
    mock.method(AuthSession, "findOne", () => ({ select: () => ({ lean: () => Promise.resolve(null) }) }) as never);
    const response = await fetch(`${baseUrl}/api/v1/auth/session`, { headers: withSession() });
    assert.equal(response.status, 401);
  });

  it("rejects a state-changing management request without session-bound CSRF and same-origin headers", async () => {
    const response = await fetch(`${baseUrl}/api/v1/integrations`, {
      method: "POST",
      headers: { ...withSession(), "Content-Type": "application/json", Origin: "https://attacker.invalid", "X-CSRF-Token": csrfToken },
      body: "{}",
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { code: string }).code, "CSRF_REJECTED");
  });

  it("rejects missing and mismatched CSRF cookie/header pairs", async () => {
    const cases: Array<Record<string, string>> = [
      { Cookie: `gsa_session=${encodeURIComponent(rawSession)}`, Origin: "http://localhost:5173", "X-CSRF-Token": csrfToken },
      { Cookie: `gsa_session=${encodeURIComponent(rawSession)}; gsa_csrf=${encodeURIComponent(csrfToken)}`, Origin: "http://localhost:5173" },
      { Cookie: `gsa_session=${encodeURIComponent(rawSession)}; gsa_csrf=other-token`, Origin: "http://localhost:5173", "X-CSRF-Token": csrfToken },
    ];
    for (const headers of cases) {
      const response = await fetch(`${baseUrl}/api/v1/auth/logout`, { method: "POST", headers, body: "{}" });
      assert.equal(response.status, 403);
      assert.equal((await response.json() as { code: string }).code, "CSRF_REJECTED");
    }
  });

  it("keeps ingestion independent from dashboard cookies", async () => {
    const response = await fetch(`${baseUrl}/api/v1/ingestion/rows`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(response.status, 400); // Payload validation runs; session authentication is not required.
  });

  it("does not include malformed request data in shared error logs", async () => {
    const logs: unknown[][] = [];
    mock.method(console, "error", (...values: unknown[]) => { logs.push(values); });
    const marker = "private-spreadsheet-cell-should-not-log";
    const response = await fetch(`${baseUrl}/api/v1/ingestion/rows`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: `{ "record": "${marker}", broken`,
    });
    assert.equal(response.status, 400);
    assert.equal(JSON.stringify(logs).includes(marker), false);
  });
});
