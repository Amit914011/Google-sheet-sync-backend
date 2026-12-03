import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadTestDatabaseConfig, TEST_DATABASE_NAME } from "../config/test-db";

describe("test database configuration (pure validation; no MongoDB connection)", () => {
  it("accepts an explicit loopback test target", () => {
    const result = loadTestDatabaseConfig({
      MONGODB_TEST_MODE: "true",
      MONGODB_TEST_URI: `mongodb://127.0.0.1:27017/${TEST_DATABASE_NAME}`,
    });
    assert.equal(result.dbName, TEST_DATABASE_NAME);
    assert.equal(result.uri.endsWith(`/${TEST_DATABASE_NAME}`), true);
  });

  it("accepts localhost credentials while keeping them out of validation output", () => {
    const result = loadTestDatabaseConfig({
      MONGODB_TEST_MODE: "true",
      MONGODB_TEST_URI: `mongodb://test-user:test-password@localhost:27017/${TEST_DATABASE_NAME}?authSource=admin`,
    });
    assert.equal(result.dbName, TEST_DATABASE_NAME);
  });

  it("rejects absent or ambiguous test mode", () => {
    for (const mode of [undefined, "1", "yes", "false"]) {
      assert.throws(() => loadTestDatabaseConfig({ MONGODB_TEST_MODE: mode, MONGODB_TEST_URI: `mongodb://localhost/${TEST_DATABASE_NAME}` }), /MONGODB_TEST_MODE/);
    }
  });

  it("rejects missing or malformed test targets", () => {
    assert.throws(() => loadTestDatabaseConfig({ MONGODB_TEST_MODE: "true" }), /MONGODB_TEST_URI/);
    assert.throws(() => loadTestDatabaseConfig({ MONGODB_TEST_MODE: "true", MONGODB_TEST_URI: "not-a-uri" }), /mongodb:\/\//);
    assert.throws(() => loadTestDatabaseConfig({ MONGODB_TEST_MODE: "true", MONGODB_TEST_URI: "mongodb://localhost:27017" }), /must target/);
  });

  it("rejects remote hosts, SRV URIs, and multiple hosts", () => {
    for (const uri of [
      `mongodb://db.example.invalid:27017/${TEST_DATABASE_NAME}`,
      `mongodb+srv://cluster.example.invalid/${TEST_DATABASE_NAME}`,
      `mongodb://localhost:27017,127.0.0.1:27018/${TEST_DATABASE_NAME}`,
    ]) {
      assert.throws(() => loadTestDatabaseConfig({ MONGODB_TEST_MODE: "true", MONGODB_TEST_URI: uri }));
    }
  });

  it("rejects a normal or otherwise incorrect database name", () => {
    assert.throws(() => loadTestDatabaseConfig({
      MONGODB_TEST_MODE: "true",
      MONGODB_TEST_URI: "mongodb://127.0.0.1:27017/google_sheets_automation",
    }), /must target google_sheets_automation_test/);
  });
});
