import { Schema, model } from "mongoose";

export const VERIFICATION_TOKEN_TYPES = ["email_verification", "password_reset"] as const;
export type VerificationTokenType = (typeof VERIFICATION_TOKEN_TYPES)[number];

/**
 * Single-use, short-lived tokens for email verification and password reset.
 * Only the SHA-256 hash is stored; the raw token exists solely in the email link.
 */
const VerificationTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, enum: VERIFICATION_TOKEN_TYPES, required: true },
    tokenHash: { type: String, required: true, unique: true, maxlength: 128 },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

VerificationTokenSchema.index({ userId: 1, type: 1 });
VerificationTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type VerificationTokenDoc = {
  _id: Schema.Types.ObjectId;
  userId: Schema.Types.ObjectId;
  type: VerificationTokenType;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
};

export const VerificationToken = model("VerificationToken", VerificationTokenSchema);
