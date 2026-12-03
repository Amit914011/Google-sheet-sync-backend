import mongoose from "mongoose";
import { loadTestDatabaseConfig } from "./test-db";

let isConnected = false;

export const connectDB = async (): Promise<void> => {
  const testMode = process.env.MONGODB_TEST_MODE;
  if (testMode !== undefined && testMode !== "false" && testMode !== "true") {
    throw new Error("MONGODB_TEST_MODE must be either true or false");
  }
  if (testMode === "true") {
    throw new Error("Test mode is enabled; use connectTestDB instead of the normal database connector");
  }
  if (isConnected) {
    return;
  }

  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error("MONGODB_URI is not configured");
  }

  try {
    await mongoose.connect(mongoUri, {
      dbName: "google_sheets_automation",
    });
    isConnected = true;

    mongoose.connection.on("disconnected", () => {
      isConnected = false;
      console.warn("MongoDB disconnected");
    });

    mongoose.connection.on("error", (err) => {
      console.error("MongoDB connection error:", err.message);
    });

    console.log("MongoDB connected");
  } catch (error: unknown) {
    console.error("MongoDB connection failed:", error);
    throw error;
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
