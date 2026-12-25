import { Schema, model } from "mongoose";

export const CREDIT_TRANSACTION_TYPES = [
  "signup_bonus",
  "usage",
  "purchase",
  "subscription",
  "bonus",
  "refund",
  "admin_adjustment",
] as const;
export type CreditTransactionType = (typeof CREDIT_TRANSACTION_TYPES)[number];

/**
 * Immutable credit ledger. The unique (transactionType, referenceId) index is
 * what makes "welcome credits once" and "one charge per job" enforceable.
 */
const CreditTransactionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    transactionType: { type: String, enum: CREDIT_TRANSACTION_TYPES, required: true },
    amount: { type: Number, required: true },
    description: { type: String, required: true, default: "", maxlength: 500 },
    referenceId: { type: String, default: null, maxlength: 200 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

CreditTransactionSchema.index({ userId: 1, createdAt: -1 });
CreditTransactionSchema.index(
  { transactionType: 1, referenceId: 1 },
  { unique: true, partialFilterExpression: { referenceId: { $type: "string" } } },
);

export type CreditTransactionDoc = {
  _id: Schema.Types.ObjectId;
  userId: Schema.Types.ObjectId;
  transactionType: CreditTransactionType;
  amount: number;
  description: string;
  referenceId: string | null;
  createdAt: Date;
};

export const CreditTransaction = model("CreditTransaction", CreditTransactionSchema);
