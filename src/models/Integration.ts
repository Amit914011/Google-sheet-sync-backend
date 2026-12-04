import mongoose, { Schema, Document, Model } from "mongoose";

export type IntegrationStatus = "draft" | "active" | "paused" | "archived";
export type LeadSource = "website" | "google_sheets";
export type AssignmentType = "configured" | "unassigned";
export type SyncPolicy = "newrows";

export interface FieldMapping {
  sheetColumn: string;
  leadField: string;
}

export interface AssignmentConfig {
  type: AssignmentType;
  rule: string;
}

export interface SyncPolicyConfig {
  policy: SyncPolicy;
  pollingIntervalMinutes: number;
}

export interface CursorMetadata {
  lastRowIndex?: number;
  lastRowFingerprint?: string;
  checkpointFingerprint?: string;
  lastSyncedAt?: Date;
  externalRowIds?: string[];
}

export interface IntegrationDocument extends Document {
  integrationId: string; // unique, public-facing ID
  name: string;
  description: string;
  status: IntegrationStatus;
  leadSource: LeadSource;
  sheetName: string;
  spreadsheetId?: string;
  dataRange?: string;
  googleCredentialRef?: string;
  headerRow: number;
  fieldMappings: FieldMapping[];
  assignment: AssignmentConfig;
  syncPolicy: SyncPolicyConfig;
  tokenHash?: string; // only hash, never plaintext
  metadata?: { idempotencyKey?: string };
  cursor: CursorMetadata;
  lastSyncAt?: Date;
  lastSyncAttemptAt?: Date;
  lastSyncStatus?: "success" | "partial" | "failed" | "skipped";
  createdAt: Date;
  updatedAt: Date;
  archivedAt?: Date;
}

const FieldMappingSchema = new Schema<FieldMapping>(
  {
    sheetColumn: { type: String, required: true, trim: true },
    leadField: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const AssignmentConfigSchema = new Schema<AssignmentConfig>(
  {
    type: { type: String, enum: ["configured", "unassigned"], required: true },
    rule: { type: String, trim: true },
  },
  { _id: false }
);

const SyncPolicyConfigSchema = new Schema<SyncPolicyConfig>(
  {
    policy: { type: String, enum: ["newrows"], required: true },
    pollingIntervalMinutes: { type: Number, required: true, default: 5, min: 5, max: 1440 },
  },
  { _id: false }
);

const CursorMetadataSchema = new Schema<CursorMetadata>(
  {
    lastRowIndex: { type: Number },
    lastRowFingerprint: { type: String },
    checkpointFingerprint: { type: String },
    lastSyncedAt: { type: Date },
    externalRowIds: { type: [String], default: [] },
  },
  { _id: false }
);

const IntegrationSchema = new Schema<IntegrationDocument>(
  {
    integrationId: { type: String, required: true, unique: true, index: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, default: "", trim: true, maxlength: 1000 },
    status: {
      type: String,
      enum: ["draft", "active", "paused", "archived"],
      required: true,
      default: "draft",
      index: true,
    },
    leadSource: { type: String, enum: ["website", "google_sheets"], required: true },
    sheetName: { type: String, required: true, trim: true, maxlength: 200 },
    spreadsheetId: { type: String, trim: true, maxlength: 200 },
    dataRange: { type: String, trim: true, maxlength: 200 },
    googleCredentialRef: { type: String, trim: true, maxlength: 200 },
    headerRow: { type: Number, required: true, default: 1, min: 1 },
    fieldMappings: { type: [FieldMappingSchema], required: true, default: [] },
    assignment: { type: AssignmentConfigSchema, required: true },
    syncPolicy: { type: SyncPolicyConfigSchema, required: true },
    tokenHash: { type: String, trim: true, select: false }, // exclude by default from queries
    metadata: {
      idempotencyKey: { type: String, trim: true, index: true, sparse: true },
    },
    cursor: { type: CursorMetadataSchema, default: {} },
    lastSyncAt: { type: Date },
    lastSyncAttemptAt: { type: Date },
    lastSyncStatus: { type: String, enum: ["success", "partial", "failed", "skipped"] },
    archivedAt: { type: Date },
  },
  { timestamps: true }
);

// Indexes for common queries
IntegrationSchema.index({ status: 1, updatedAt: -1 });
IntegrationSchema.index({ name: "text" });

export const Integration: Model<IntegrationDocument> =
  mongoose.models.Integration || mongoose.model<IntegrationDocument>("Integration", IntegrationSchema);
