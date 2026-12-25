import { Schema, model } from "mongoose";

export const USER_ROLES = ["user", "admin"] as const;
export type UserRole = (typeof USER_ROLES)[number];

const UserSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    // Never returned by default: opt in with .select("+passwordHash").
    passwordHash: { type: String, required: true, select: false },
    emailVerified: { type: Boolean, required: true, default: false },
    emailVerifiedAt: { type: Date, default: null },
    avatar: { type: String, trim: true, default: "", maxlength: 2048 },
    role: { type: String, enum: USER_ROLES, required: true, default: "user" },
  },
  { timestamps: true },
);

export type UserDoc = {
  _id: Schema.Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
  emailVerified: boolean;
  emailVerifiedAt: Date | null;
  avatar: string;
  role: UserRole;
  createdAt: Date;
  updatedAt: Date;
};

export const User = model("User", UserSchema);
