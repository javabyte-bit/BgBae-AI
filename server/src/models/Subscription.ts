import { Schema, model } from "mongoose";

export const SUBSCRIPTION_STATUSES = [
  "created",
  "active",
  "past_due",
  "cancelled",
  "expired",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

const SubscriptionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    planId: { type: Schema.Types.ObjectId, ref: "Plan", required: true },
    provider: { type: String, required: true, default: "razorpay", maxlength: 40 },
    providerSubscriptionId: { type: String, default: null, maxlength: 120 },
    status: { type: String, enum: SUBSCRIPTION_STATUSES, required: true, default: "created" },
    billingCycle: {
      type: String,
      required: true,
      enum: ["none", "month", "one_time"],
      default: "month",
    },
    startDate: { type: Date, default: null },
    endDate: { type: Date, default: null },
  },
  { timestamps: true },
);

SubscriptionSchema.index({ userId: 1, createdAt: -1 });
SubscriptionSchema.index({ planId: 1 });
SubscriptionSchema.index(
  { providerSubscriptionId: 1 },
  { unique: true, partialFilterExpression: { providerSubscriptionId: { $type: "string" } } },
);

export type SubscriptionDoc = {
  _id: Schema.Types.ObjectId;
  userId: Schema.Types.ObjectId;
  planId: Schema.Types.ObjectId;
  provider: string;
  providerSubscriptionId: string | null;
  status: SubscriptionStatus;
  billingCycle: "none" | "month" | "one_time";
  startDate: Date | null;
  endDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export const Subscription = model("Subscription", SubscriptionSchema);
