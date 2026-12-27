import { Schema, model } from "mongoose";

/** Short-lived, single-use OAuth states prevent callback CSRF and replay. */
const OAuthStateSchema = new Schema(
  {
    stateHash: { type: String, required: true, unique: true, maxlength: 64 },
    provider: { type: String, enum: ["google", "github"], required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

OAuthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthState = model("OAuthState", OAuthStateSchema);
