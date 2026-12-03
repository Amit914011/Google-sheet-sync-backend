import mongoose, { Document, Model, Schema } from "mongoose";

export interface IntegrationRowDocument extends Document {
  integrationId: string;
  sheetName: string;
  rowNumber: number;
  externalRecordId?: string;
  record: Record<string, string | number | boolean | null>;
  createdAt: Date;
  updatedAt: Date;
}

const IntegrationRowSchema = new Schema<IntegrationRowDocument>(
  {
    integrationId: { type: String, required: true, trim: true },
    sheetName: { type: String, required: true, trim: true },
    rowNumber: { type: Number, required: true, min: 1 },
    externalRecordId: { type: String, trim: true, maxlength: 200 },
    record: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true, collection: "integration_rows" },
);

IntegrationRowSchema.index(
  { integrationId: 1, sheetName: 1, rowNumber: 1 },
  { unique: true, name: "unique_integration_sheet_row" },
);

// Partial so legacy row-number documents without an external identity remain valid.
// Rollout must remain explicit and non-destructive: with a read-only database
// session, group documents by { integrationId, sheetName, externalRecordId } and
// inspect groups with count > 1; separately inspect every document where the
// field exists but is null, empty, non-string, non-finite numeric, or longer than
// 200 characters. Any finding blocks index creation until an approved,
// record-preserving remediation exists. After approval, create this named index
// in a controlled deployment step and verify it through listIndexes; do not rely
// on application startup to create it or delete/rewrite conflicting records.
IntegrationRowSchema.index(
  { integrationId: 1, sheetName: 1, externalRecordId: 1 },
  {
    unique: true,
    name: "unique_integration_sheet_external_record",
    partialFilterExpression: { externalRecordId: { $exists: true } },
  },
);

export const IntegrationRow: Model<IntegrationRowDocument> =
  mongoose.models.IntegrationRow || mongoose.model<IntegrationRowDocument>("IntegrationRow", IntegrationRowSchema);
