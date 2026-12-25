import { Schema, model } from "mongoose";

/**
 * Per-visitor daily allowance. `guestKey` is a server-side hash of IP + user
 * agent; the raw values are never stored.
 */
const GuestUsageSchema = new Schema(
  {
    guestKey: { type: String, required: true, maxlength: 200 },
    usageDate: { type: String, required: true, maxlength: 10 },
    used: { type: Number, required: true, default: 0, min: 0 },
  },
  { timestamps: true },
);

GuestUsageSchema.index({ guestKey: 1, usageDate: 1 }, { unique: true });

export type GuestUsageDoc = {
  _id: Schema.Types.ObjectId;
  guestKey: string;
  usageDate: string;
  used: number;
  createdAt: Date;
  updatedAt: Date;
};

export const GuestUsage = model("GuestUsage", GuestUsageSchema);
