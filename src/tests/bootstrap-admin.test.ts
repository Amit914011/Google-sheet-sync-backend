import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_ADMIN_EMAIL, bootstrapAdmin } from "../scripts/bootstrap-admin";

const config = { nodeEnv: "production", enabled: true, password: "private-test-password", databaseName: "google_sheets_automation" };

describe("admin bootstrap", () => {
  it("creates only the requested admin with the existing role and hashed password", async () => {
    let created: Record<string, unknown> | undefined;
    const result = await bootstrapAdmin(config, {
      findUser: async () => undefined,
      hashPassword: async (password) => `hash:${password}`,
      createUser: async (value) => { created = value; return value; },
    });
    assert.equal(result, "created");
    assert.deepEqual(created, { username: BOOTSTRAP_ADMIN_EMAIL, email: BOOTSTRAP_ADMIN_EMAIL, passwordHash: "hash:private-test-password", role: "admin", active: true });
  });

  it("does not overwrite an existing administrator or hash a new password", async () => {
    let hashed = false;
    let created = false;
    const result = await bootstrapAdmin(config, {
      findUser: async () => ({ _id: "existing" }),
      hashPassword: async () => { hashed = true; return "unused"; },
      createUser: async () => { created = true; return {}; },
    });
    assert.equal(result, "already_exists");
    assert.equal(hashed, false);
    assert.equal(created, false);
  });

  it("refuses non-production, disabled, missing-secret, and test-database runs", async () => {
    const deps = { findUser: async () => undefined, hashPassword: async () => "hash", createUser: async () => ({}) };
    await assert.rejects(() => bootstrapAdmin({ ...config, nodeEnv: "development" }, deps), /production/);
    await assert.rejects(() => bootstrapAdmin({ ...config, enabled: false }, deps), /disabled/);
    await assert.rejects(() => bootstrapAdmin({ ...config, password: undefined }, deps), /ADMIN_BOOTSTRAP_PASSWORD/);
    await assert.rejects(() => bootstrapAdmin({ ...config, databaseName: "google_sheets_automation_test" }, deps), /verified production database/);
  });
});
