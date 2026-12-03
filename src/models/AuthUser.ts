import mongoose, { Schema, type Document, type Model } from "mongoose";

export interface AuthUserDocument extends Document {
  username: string;
  email: string;
  passwordHash: string;
  role: "admin" | "pending";
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const AuthUserSchema = new Schema<AuthUserDocument>(
  {
    username: { type: String, required: true, unique: true, lowercase: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ["admin", "pending"], required: true, default: "pending" },
    active: { type: Boolean, required: true, default: true },
  },
  { timestamps: true },
);

export const AuthUser: Model<AuthUserDocument> =
  mongoose.models.AuthUser || mongoose.model<AuthUserDocument>("AuthUser", AuthUserSchema);
