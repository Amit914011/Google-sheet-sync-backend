export const TEST_DATABASE_NAME = "google_sheets_automation_test";

export interface TestDatabaseConfig {
  uri: string;
  dbName: typeof TEST_DATABASE_NAME;
}

/**
 * Validate a test-only Mongo target without making a connection. Never include
 * the supplied URI in errors because it may contain credentials.
 */
export const loadTestDatabaseConfig = (
  source: NodeJS.ProcessEnv | Record<string, string | undefined>,
): TestDatabaseConfig => {
  if (source.MONGODB_TEST_MODE !== "true") {
    throw new Error("Test database access requires MONGODB_TEST_MODE=true");
  }

  const uri = source.MONGODB_TEST_URI?.trim();
  if (!uri) throw new Error("MONGODB_TEST_URI is required for test database access");
  if (!uri.startsWith("mongodb://")) {
    throw new Error("Test database URI must use a local mongodb:// address");
  }

  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error("Test database URI is invalid");
  }

  if (parsed.protocol !== "mongodb:") throw new Error("Test database URI must use mongodb://");

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!["localhost", "127.0.0.1", "::1"].includes(host) || parsed.host.includes(",")) {
    throw new Error("Test database host must be a single local loopback address");
  }

  let targetDatabase: string;
  try {
    targetDatabase = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    throw new Error("Test database name is invalid");
  }
  if (targetDatabase !== TEST_DATABASE_NAME) {
    throw new Error(`Test database URI must target ${TEST_DATABASE_NAME}`);
  }
  if (parsed.hash) throw new Error("Test database URI must not contain a fragment");
  if (parsed.searchParams.has("dbName")) throw new Error("Test database URI must not override its database name");

  return { uri, dbName: TEST_DATABASE_NAME };
};
