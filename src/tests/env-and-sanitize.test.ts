import { describe, it } from "node:test";
import assert from "node:assert";
import { loadEnv } from "../config/env";
import { sanitizeIntegration } from "../controllers/integrations.controller";

describe("loadEnv", () => {
  it("accepts a valid configuration and applies defaults", () => {
    const env = loadEnv({ MONGODB_URI: "mongodb://127.0.0.1:27017/test" });
    assert.strictEqual(env.PORT, 5000);
    assert.strictEqual(env.FRONTEND_URL, "http://localhost:5173");
  });

  it("rejects a missing MONGODB_URI without echoing values", () => {
    assert.throws(() => loadEnv({}), /MONGODB_URI/);
  });

  it("rejects a non-mongodb URI", () => {
    assert.throws(() => loadEnv({ MONGODB_URI: "http://example.com" }), /mongodb/);
  });

  it("rejects an invalid port", () => {
    assert.throws(() => loadEnv({ MONGODB_URI: "mongodb://h/db", PORT: "99999" }), /PORT/);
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
