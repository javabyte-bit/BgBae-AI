import { Schema, model } from "mongoose";

const PlanSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true, trim: true, maxlength: 60 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, default: "", maxlength: 500 },
    // Smallest currency unit (paise for INR), matching the existing seed data.
    price: { type: Number, required: true, default: 0, min: 0 },
    currency: { type: String, required: true, default: "INR", maxlength: 3 },
    billingCycle: {
      type: String,
      required: true,
      enum: ["none", "month", "one_time"],
      default: "none",
    },
    creditsPerPeriod: { type: Number, required: true, default: 0, min: 0 },
    features: { type: [String], required: true, default: [] },
    isHighlighted: { type: Boolean, required: true, default: false },
    sortOrder: { type: Number, required: true, default: 0 },
    active: { type: Boolean, required: true, default: true },
    providerPlanId: { type: String, default: null, maxlength: 120 },
  },
  { timestamps: true },
);

PlanSchema.index({ active: 1, sortOrder: 1 });

export type PlanDoc = {
  _id: Schema.Types.ObjectId;
  slug: string;
  name: string;
  description: string;
  price: number;
  currency: string;
  billingCycle: "none" | "month" | "one_time";
  creditsPerPeriod: number;
  features: string[];
  isHighlighted: boolean;
  sortOrder: number;
  active: boolean;
  providerPlanId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export const Plan = model("Plan", PlanSchema);
