import { z } from "zod";
import { TEST_DATABASE_NAME } from "./test-db";

export const PRODUCTION_FRONTEND_URL = "https://crm-onms.onrender.com";
export const PRODUCTION_BACKEND_URL = "https://api-4u8p.onrender.com";
const optionalNonEmpty = z.preprocess(
  (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().trim().min(1).optional(),
);

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  MONGODB_URI: z
    .string({ message: "MONGODB_URI is required" })
    .trim()
    .min(1, "MONGODB_URI is required")
    .refine((value) => /^mongodb(\+srv)?:\/\//.test(value), {
      message: "MONGODB_URI must start with mongodb:// or mongodb+srv://",
    }),
  MONGODB_DB_NAME: z.string({ message: "MONGODB_DB_NAME is required" }).trim().min(1, "MONGODB_DB_NAME is required"),
  MONGODB_EXPECTED_HOST: optionalNonEmpty,
  MONGODB_TEST_MODE: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  FRONTEND_URL: z.string().trim().min(1).default("http://localhost:5173"),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
  ENABLE_SYNC_SCHEDULER: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  GOOGLE_SERVICE_ACCOUNT_CREDENTIAL_FILE: optionalNonEmpty,
  ADMIN_BOOTSTRAP_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  ADMIN_BOOTSTRAP_PASSWORD: optionalNonEmpty,
}).superRefine((value, context) => {
  let host: string | undefined;
  try {
    host = new URL(value.MONGODB_URI).hostname.toLowerCase();
  } catch {
    // The URI format issue is reported by the schema refinement above.
  }
  if (value.NODE_ENV === "development" && host && !["localhost", "127.0.0.1", "::1"].includes(host)) {
    context.addIssue({ code: "custom", path: ["MONGODB_URI"], message: "Development must use a local MongoDB host" });
  }
  if (value.NODE_ENV === "test" && !value.MONGODB_TEST_MODE) {
    context.addIssue({ code: "custom", path: ["MONGODB_TEST_MODE"], message: "Test environment requires MONGODB_TEST_MODE=true" });
  }
  if (value.NODE_ENV === "production") {
    if (value.FRONTEND_URL !== PRODUCTION_FRONTEND_URL) {
      context.addIssue({ code: "custom", path: ["FRONTEND_URL"], message: `Production FRONTEND_URL must be ${PRODUCTION_FRONTEND_URL}` });
    }
    if (!value.MONGODB_EXPECTED_HOST) {
      context.addIssue({ code: "custom", path: ["MONGODB_EXPECTED_HOST"], message: "MONGODB_EXPECTED_HOST is required in production" });
    }
    if (value.MONGODB_DB_NAME === TEST_DATABASE_NAME) {
      context.addIssue({ code: "custom", path: ["MONGODB_DB_NAME"], message: "Production must not use the test database" });
    }
    if (host) {
      if (["localhost", "127.0.0.1", "::1"].includes(host)) {
        context.addIssue({ code: "custom", path: ["MONGODB_URI"], message: "Production must not use a local MongoDB host" });
      }
      if (value.MONGODB_EXPECTED_HOST && host !== value.MONGODB_EXPECTED_HOST.toLowerCase()) {
        context.addIssue({ code: "custom", path: ["MONGODB_EXPECTED_HOST"], message: "MONGODB_URI host does not match MONGODB_EXPECTED_HOST" });
      }
    }
    if (value.MONGODB_TEST_MODE) {
      context.addIssue({ code: "custom", path: ["MONGODB_TEST_MODE"], message: "Production must not enable test database mode" });
    }
  }
});

export type Env = z.infer<typeof EnvSchema>;

/**
 * Validate required environment variables at startup.
 * Only variable names and messages are reported; values are never logged.
 */
export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  const result = EnvSchema.safeParse(source);

  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${problems}`);
  }

  return result.data;
};
