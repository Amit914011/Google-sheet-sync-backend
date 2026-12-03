import { AuthUser } from "../models/AuthUser";
import { connectDB, disconnectDB, mongoose } from "../config/db";
import { loadEnv } from "../config/env";
import { hashPassword } from "../services/auth.service";
import { BOOTSTRAP_ADMIN_EMAIL, bootstrapAdmin } from "./bootstrap-admin";

const run = async (): Promise<void> => {
  const env = loadEnv();
  await connectDB(env);
  if (mongoose.connection.name !== env.MONGODB_DB_NAME) throw new Error("Connected database identity does not match MONGODB_DB_NAME");

  const result = await bootstrapAdmin(
    {
      nodeEnv: env.NODE_ENV,
      enabled: env.ADMIN_BOOTSTRAP_ENABLED,
      password: env.ADMIN_BOOTSTRAP_PASSWORD,
      databaseName: mongoose.connection.name,
    },
    {
      findUser: async (filter) => AuthUser.findOne(filter).lean(),
      createUser: async (value) => AuthUser.create(value),
      hashPassword,
    },
  );
  console.log(`Administrator bootstrap ${result} for ${BOOTSTRAP_ADMIN_EMAIL}`);
};

run()
  .catch(() => {
    console.error("Administrator bootstrap did not complete");
    process.exitCode = 1;
  })
  .finally(() => disconnectDB().catch(() => undefined));
