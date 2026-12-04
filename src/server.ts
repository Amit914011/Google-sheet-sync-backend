import dotenv from "dotenv";
import { loadEnv } from "./config/env";
import { connectDB, connectTestDB, disconnectDB } from "./config/db";
import { loadTestDatabaseConfig } from "./config/test-db";

dotenv.config();

import { createApp } from "./app";
import { startConfiguredSyncScheduler, SyncScheduler } from "./services/sync.scheduler";

let server: ReturnType<ReturnType<typeof createApp>["listen"]> | null = null;
let scheduler: SyncScheduler | null = null;

async function startServer() {
  // Validate test-only target before any possible database connection.
  const testConfig = process.env.NODE_ENV === "test" || process.env.MONGODB_TEST_MODE === "true"
    ? loadTestDatabaseConfig(process.env)
    : null;
  // Fail fast with a clear message if required configuration is missing.
  const env = loadEnv(testConfig ? {
    ...process.env,
    NODE_ENV: "test",
    MONGODB_TEST_MODE: "true",
    MONGODB_URI: testConfig.uri,
    MONGODB_DB_NAME: testConfig.dbName,
  } : process.env);

  const app = createApp({
    frontendUrl: env.FRONTEND_URL,
    rateLimitMax: env.RATE_LIMIT_MAX,
    jwt: env.JWT_SECRET ? {
      secret: env.JWT_SECRET,
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
    } : undefined,
    trustProxy: env.TRUST_PROXY,
    authCookieSameSite: env.AUTH_COOKIE_SAME_SITE,
    authCookieDomain: env.AUTH_COOKIE_DOMAIN,
  });

  if (testConfig) await connectTestDB();
  else await connectDB(env);

  scheduler = startConfiguredSyncScheduler(env.ENABLE_SYNC_SCHEDULER);

  server = app.listen(env.PORT, () => {
    console.log(`Backend listening on port ${env.PORT}`);
  });
}

async function gracefulShutdown(signal: string) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    console.log("HTTP server closed");
  }
  scheduler?.stop();
  await disconnectDB();
  process.exit(0);
}

startServer().catch((error: unknown) => {
  console.error("Backend startup failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});

process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
