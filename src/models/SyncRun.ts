import mongoose, { Schema, Document, Model } from "mongoose";
import crypto from "node:crypto";

export type SyncRunStatus = "running" | "success" | "partial" | "failed" | "skipped";

export interface SyncRunDocument extends Document {
  runId: string;
  integrationId: string;
  status: SyncRunStatus;
  baselineInitialized?: boolean;
  startedAt: Date;
  finishedAt?: Date;
  rowsRead: number;
  rowsImported: number;
  rowsCreated: number;
  rowsUpdated: number;
  rowsSkipped: number;
  duplicateCount: number;
  errorCount: number;
  errorSummary?: string; // safe, non-sensitive summary only
  cursorBefore?: { lastRowIndex?: number; lastRowFingerprint?: string; checkpointFingerprint?: string };
  cursorAfter?: { lastRowIndex?: number; lastRowFingerprint?: string; checkpointFingerprint?: string };
  createdAt: Date;
}

const SyncRunSchema = new Schema<SyncRunDocument>(
  {
    runId: { type: String, required: true, unique: true, index: true, default: () => crypto.randomUUID() },
    integrationId: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: ["running", "success", "partial", "failed", "skipped"],
      required: true,
    },
    baselineInitialized: { type: Boolean, default: false },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date },
    rowsRead: { type: Number, required: true, default: 0, min: 0 },
    rowsImported: { type: Number, required: true, default: 0, min: 0 },
    rowsCreated: { type: Number, required: true, default: 0, min: 0 },
    rowsUpdated: { type: Number, required: true, default: 0, min: 0 },
    rowsSkipped: { type: Number, required: true, default: 0, min: 0 },
    duplicateCount: { type: Number, required: true, default: 0, min: 0 },
    errorCount: { type: Number, required: true, default: 0, min: 0 },
    errorSummary: { type: String, trim: true },
    cursorBefore: { type: Schema.Types.Mixed, default: undefined },
    cursorAfter: { type: Schema.Types.Mixed, default: undefined },
  },
  { timestamps: true }
);

SyncRunSchema.index({ integrationId: 1, createdAt: -1 });
SyncRunSchema.index({ status: 1, createdAt: -1 });

export const SyncRun: Model<SyncRunDocument> =
  mongoose.models.SyncRun || mongoose.model<SyncRunDocument>("SyncRun", SyncRunSchema);
