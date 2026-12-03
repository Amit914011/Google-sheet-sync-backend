import mongoose, { Schema, Document, Model } from "mongoose";

export interface AuditEventDocument extends Document {
  eventType: string;
  integrationId?: string;
  actorId?: string; // placeholder if auth is added later
  timestamp: Date;
  metadata: Record<string, unknown>; // safe metadata only, no tokens/PII
}

const AuditEventSchema = new Schema<AuditEventDocument>(
  {
    eventType: { type: String, required: true, trim: true, index: true },
    integrationId: { type: String, trim: true, index: true },
    actorId: { type: String, trim: true },
    timestamp: { type: Date, required: true, default: Date.now, index: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: false }
);

AuditEventSchema.index({ integrationId: 1, timestamp: -1 });
AuditEventSchema.index({ eventType: 1, timestamp: -1 });

export const AuditEvent: Model<AuditEventDocument> =
  mongoose.models.AuditEvent ||
  mongoose.model<AuditEventDocument>("AuditEvent", AuditEventSchema);