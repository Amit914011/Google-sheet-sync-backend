import mongoose, { Schema, type Document, type Model } from "mongoose";

export interface AuthSessionDocument extends Document {
  sessionHash: string;
  userId: mongoose.Types.ObjectId;
  csrfHash: string;
  expiresAt: Date;
}

const AuthSessionSchema = new Schema<AuthSessionDocument>(
  {
    sessionHash: { type: String, required: true, unique: true, select: false },
    userId: { type: Schema.Types.ObjectId, ref: "AuthUser", required: true, index: true },
    csrfHash: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true },
);

export const AuthSession: Model<AuthSessionDocument> =
  mongoose.models.AuthSession || mongoose.model<AuthSessionDocument>("AuthSession", AuthSessionSchema);
