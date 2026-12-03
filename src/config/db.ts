import mongoose from "mongoose";
import { loadTestDatabaseConfig } from "./test-db";
import type { Env } from "./env";

let isConnected = false;

export const connectDB = async (env: Env): Promise<void> => {
  if (env.MONGODB_TEST_MODE) {
    throw new Error("Test mode is enabled; use connectTestDB instead of the normal database connector");
  }
  if (isConnected) {
    return;
  }

  try {
    await mongoose.connect(env.MONGODB_URI, {
      dbName: env.MONGODB_DB_NAME,
      autoCreate: false,
      autoIndex: false,
    });
    isConnected = true;

    mongoose.connection.on("disconnected", () => {
      isConnected = false;
      console.warn("MongoDB disconnected");
    });

    mongoose.connection.on("error", () => {
      console.error("MongoDB connection error");
    });

    console.log("MongoDB connected");
  } catch {
    console.error("MongoDB connection failed");
    throw new Error("MongoDB connection failed");
  }
};

/** Connect only after strict test-target validation. Production settings are untouched. */
export const connectTestDB = async (source: NodeJS.ProcessEnv = process.env): Promise<void> => {
  const config = loadTestDatabaseConfig(source);
  if (mongoose.connection.readyState !== 0) {
    throw new Error("Test database connector requires a disconnected Mongoose instance");
  }
  await mongoose.connect(config.uri, {
    dbName: config.dbName,
    autoCreate: false,
    autoIndex: false,
    serverSelectionTimeoutMS: 5000,
  });
  isConnected = true;
};

export const disconnectDB = async (): Promise<void> => {
  await mongoose.connection.close();
  isConnected = false;
};

export { mongoose };
