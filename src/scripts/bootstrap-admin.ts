import { TEST_DATABASE_NAME } from "../config/test-db";

export const BOOTSTRAP_ADMIN_EMAIL = "admin@gmail.com";

export type BootstrapDependencies = {
  findUser: (filter: { email: string }) => Promise<unknown>;
  createUser: (value: { username: string; email: string; passwordHash: string; role: "admin"; active: true }) => Promise<unknown>;
  hashPassword: (password: string) => Promise<string>;
};

export type BootstrapConfig = {
  nodeEnv: string;
  enabled: boolean;
  password: string | undefined;
  databaseName: string;
};

const isDuplicateKeyError = (error: unknown): boolean => Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === 11000);

export const bootstrapAdmin = async (
  config: BootstrapConfig,
  dependencies: BootstrapDependencies,
): Promise<"created" | "already_exists"> => {
  if (config.nodeEnv !== "production") throw new Error("Admin bootstrap requires NODE_ENV=production");
  if (!config.enabled) throw new Error("Admin bootstrap is disabled");
  if (!config.password) throw new Error("ADMIN_BOOTSTRAP_PASSWORD is required");
  if (!config.databaseName || config.databaseName === TEST_DATABASE_NAME) {
    throw new Error("A verified production database name is required");
  }

  const existing = await dependencies.findUser({ email: BOOTSTRAP_ADMIN_EMAIL });
  if (existing) return "already_exists";

  const passwordHash = await dependencies.hashPassword(config.password);
  try {
    await dependencies.createUser({
      username: BOOTSTRAP_ADMIN_EMAIL,
      email: BOOTSTRAP_ADMIN_EMAIL,
      passwordHash,
      role: "admin",
      active: true,
    });
    return "created";
  } catch (error) {
    if (isDuplicateKeyError(error)) return "already_exists";
    throw new Error("Administrator bootstrap failed");
  }
};
