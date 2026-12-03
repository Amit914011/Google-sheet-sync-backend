import mongoose, { Document, Model, Schema } from "mongoose";

export interface IntegrationRowDocument extends Document {
  integrationId: string;
  sheetName: string;
  rowNumber: number;
  record: Record<string, string | number | boolean | null>;
  createdAt: Date;
  updatedAt: Date;
}

const IntegrationRowSchema = new Schema<IntegrationRowDocument>(
  {
    integrationId: { type: String, required: true, trim: true },
    sheetName: { type: String, required: true, trim: true },
    rowNumber: { type: Number, required: true, min: 1 },
    record: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true, collection: "integration_rows" },
);

IntegrationRowSchema.index(
  { integrationId: 1, sheetName: 1, rowNumber: 1 },
  { unique: true, name: "unique_integration_sheet_row" },
);

export const IntegrationRow: Model<IntegrationRowDocument> =
  mongoose.models.IntegrationRow || mongoose.model<IntegrationRowDocument>("IntegrationRow", IntegrationRowSchema);
