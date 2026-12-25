import { Schema, model } from "mongoose";

export const PAYMENT_STATUSES = ["pending", "paid", "failed", "refunded"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

const PaymentTransactionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    planId: { type: Schema.Types.ObjectId, ref: "Plan", default: null },
    provider: { type: String, required: true, default: "razorpay", maxlength: 40 },
    providerPaymentId: { type: String, default: null, maxlength: 120 },
    providerOrderId: { type: String, default: null, maxlength: 120 },
    // Smallest currency unit (paise for INR).
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: "INR", maxlength: 3 },
    status: { type: String, enum: PAYMENT_STATUSES, required: true, default: "pending" },
  },
  { timestamps: true },
);

PaymentTransactionSchema.index({ userId: 1, createdAt: -1 });
PaymentTransactionSchema.index({ planId: 1 });
PaymentTransactionSchema.index(
  { providerOrderId: 1 },
  { unique: true, partialFilterExpression: { providerOrderId: { $type: "string" } } },
);
PaymentTransactionSchema.index(
  { providerPaymentId: 1 },
  { partialFilterExpression: { providerPaymentId: { $type: "string" } } },
);

export type PaymentTransactionDoc = {
  _id: Schema.Types.ObjectId;
  userId: Schema.Types.ObjectId;
  planId: Schema.Types.ObjectId | null;
  provider: string;
  providerPaymentId: string | null;
  providerOrderId: string | null;
  amount: number;
  currency: string;
  status: PaymentStatus;
  createdAt: Date;
  updatedAt: Date;
};

export const PaymentTransaction = model("PaymentTransaction", PaymentTransactionSchema);
