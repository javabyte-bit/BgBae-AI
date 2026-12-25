import { Schema, model } from "mongoose";

import { todayUtcDateKey } from "../utils/dates.js";

/**
 * Credit balance. Mirrors `user_credits`: available credits can never go
 * negative, and the daily free allowance resets per UTC date.
 */
const UserCreditsSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    availableCredits: { type: Number, required: true, default: 0, min: 0 },
    totalCreditsUsed: { type: Number, required: true, default: 0, min: 0 },
    dailyFreeUsed: { type: Number, required: true, default: 0, min: 0 },
    // Wrapped in an arrow function: Mongoose passes the document as the first
    // argument to a function default, which todayUtcDateKey must not receive.
    dailyFreeDate: { type: String, required: true, default: () => todayUtcDateKey() },
  },
  { timestamps: true },
);

export type UserCreditsDoc = {
  _id: Schema.Types.ObjectId;
  userId: Schema.Types.ObjectId;
  availableCredits: number;
  totalCreditsUsed: number;
  dailyFreeUsed: number;
  dailyFreeDate: string;
  createdAt: Date;
  updatedAt: Date;
};

export const UserCredits = model("UserCredits", UserCreditsSchema);
