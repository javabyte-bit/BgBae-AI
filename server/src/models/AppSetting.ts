import { Schema, model } from "mongoose";

export const APP_SETTING_DEFAULTS = {
  free_daily_limit: 3,
  guest_daily_limit: 2,
  signup_bonus_credits: 5,
  result_retention_hours: 24,
} as const;

export type AppSettingKey = keyof typeof APP_SETTING_DEFAULTS;

const AppSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, maxlength: 80 },
    value: { type: Number, required: true },
    label: { type: String, required: true, default: "", maxlength: 200 },
  },
  { timestamps: true },
);

export type AppSettingDoc = {
  _id: Schema.Types.ObjectId;
  key: string;
  value: number;
  label: string;
  createdAt: Date;
  updatedAt: Date;
};

export const AppSetting = model("AppSetting", AppSettingSchema);
