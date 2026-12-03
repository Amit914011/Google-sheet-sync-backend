import { describe, it } from "node:test";
import assert from "node:assert";
import { loadEnv } from "../config/env";
import { sanitizeIntegration } from "../controllers/integrations.controller";

describe("loadEnv", () => {
  it("accepts a valid configuration and applies defaults", () => {
    const env = loadEnv({ MONGODB_URI: "mongodb://127.0.0.1:27017/test", MONGODB_DB_NAME: "google_sheets_automation" });
    assert.strictEqual(env.PORT, 5000);
    assert.strictEqual(env.FRONTEND_URL, "http://localhost:5173");
  });

  it("rejects a missing MONGODB_URI without echoing values", () => {
    assert.throws(() => loadEnv({}), /MONGODB_URI/);
  });

  it("rejects a non-mongodb URI", () => {
    assert.throws(() => loadEnv({ MONGODB_URI: "http://example.com", MONGODB_DB_NAME: "google_sheets_automation" }), /mongodb/);
  });

  it("rejects an invalid port", () => {
    assert.throws(() => loadEnv({ MONGODB_URI: "mongodb://h/db", MONGODB_DB_NAME: "google_sheets_automation", PORT: "99999" }), /PORT/);
  });

  it("requires an explicit database name", () => {
    assert.throws(() => loadEnv({ MONGODB_URI: "mongodb://127.0.0.1:27017/test" }), /MONGODB_DB_NAME/);
  });

  it("rejects production fallback to local or test databases", () => {
    assert.throws(() => loadEnv({
      NODE_ENV: "production",
      MONGODB_URI: "mongodb://127.0.0.1:27017/google_sheets_automation_test",
      MONGODB_DB_NAME: "google_sheets_automation_test",
      FRONTEND_URL: "https://crm-onms.onrender.com",
      PRODUCTION_FRONTEND_URL: "https://crm-onms.onrender.com",
      MONGODB_EXPECTED_HOST: "127.0.0.1",
    }), /Production/);
  });

  it("requires the production database host identity", () => {
    assert.throws(() => loadEnv({
      NODE_ENV: "production",
      MONGODB_URI: "mongodb+srv://cluster.example/google_sheets_automation",
      MONGODB_DB_NAME: "google_sheets_automation",
      FRONTEND_URL: "https://crm-onms.onrender.com",
      PRODUCTION_FRONTEND_URL: "https://crm-onms.onrender.com",
    }), /MONGODB_EXPECTED_HOST/);
  });

  it("requires a production JWT secret and trusted proxy setting", () => {
    assert.throws(() => loadEnv({
      NODE_ENV: "production",
      MONGODB_URI: "mongodb+srv://cluster.example/google_sheets_automation",
      MONGODB_DB_NAME: "google_sheets_automation",
      FRONTEND_URL: "https://crm-onms.onrender.com",
      PRODUCTION_FRONTEND_URL: "https://crm-onms.onrender.com",
      MONGODB_EXPECTED_HOST: "cluster.example",
    }), /JWT_SECRET|TRUST_PROXY/);
  });

  it("rejects a non-local development database host", () => {
    assert.throws(() => loadEnv({ MONGODB_URI: "mongodb+srv://cluster.example/google_sheets_automation", MONGODB_DB_NAME: "google_sheets_automation" }), /local MongoDB host/);
  });
});

describe("sanitizeIntegration", () => {
  it("handles plain (lean) objects", () => {
    const out = sanitizeIntegration({ integrationId: "int_1", tokenHash: "x" });
    assert.deepStrictEqual(out, { integrationId: "int_1" });
  });

  it("handles hydrated documents", () => {
    const doc = { toObject: () => ({ integrationId: "int_2", tokenHash: "y" }) };
    const out = sanitizeIntegration(doc as never);
    assert.deepStrictEqual(out, { integrationId: "int_2" });
  });
});
