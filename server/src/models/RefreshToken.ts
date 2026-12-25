import { Schema, model } from "mongoose";

/**
 * Refresh sessions. Tokens are opaque random values; only their SHA-256 hash is
 * stored, and rotation keeps a pointer to the replacement for reuse detection.
 */
const RefreshTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    tokenHash: { type: String, required: true, unique: true, maxlength: 128 },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedByTokenHash: { type: String, default: null, maxlength: 128 },
    userAgent: { type: String, default: "", maxlength: 300 },
    ip: { type: String, default: "", maxlength: 60 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

RefreshTokenSchema.index({ userId: 1 });
RefreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type RefreshTokenDoc = {
  _id: Schema.Types.ObjectId;
  userId: Schema.Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedByTokenHash: string | null;
  userAgent: string;
  ip: string;
  createdAt: Date;
};

export const RefreshToken = model("RefreshToken", RefreshTokenSchema);
