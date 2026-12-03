import { z } from "zod";

const EnvSchema = z.object({
  MONGODB_URI: z
    .string({ message: "MONGODB_URI is required" })
    .trim()
    .min(1, "MONGODB_URI is required")
    .refine((value) => /^mongodb(\+srv)?:\/\//.test(value), {
      message: "MONGODB_URI must start with mongodb:// or mongodb+srv://",
    }),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  FRONTEND_URL: z.string().trim().min(1).default("http://localhost:5173"),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
  ENABLE_SYNC_SCHEDULER: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  GOOGLE_SERVICE_ACCOUNT_CREDENTIAL_FILE: z.string().trim().min(1).optional(),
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
