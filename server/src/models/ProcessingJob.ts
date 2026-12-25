import { Schema, model } from "mongoose";

export const CREDIT_SOURCES = ["daily_free", "credits", "guest"] as const;
export type CreditSource = (typeof CREDIT_SOURCES)[number];

export const JOB_STATUSES = ["processing", "succeeded", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

const OriginalImageSchema = new Schema(
  {
    filename: { type: String, required: true, maxlength: 200 },
    mimeType: { type: String, required: true, maxlength: 100 },
    bytes: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const ProcessedImageSchema = new Schema(
  {
    url: { type: String, required: true, maxlength: 2048 },
    publicId: { type: String, default: null, maxlength: 300 },
    provider: { type: String, default: null, maxlength: 40 },
  },
  { _id: false },
);

/**
 * Processing metadata only — never image bytes. Mirrors `processing_jobs`.
 */
const ProcessingJobSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    guestKey: { type: String, default: null, maxlength: 200 },
    originalImage: { type: OriginalImageSchema, required: true },
    processedImage: { type: ProcessedImageSchema, default: null },
    status: { type: String, enum: JOB_STATUSES, required: true, default: "processing" },
    creditSource: { type: String, enum: CREDIT_SOURCES, required: true },
    processingTime: { type: Number, default: null, min: 0 },
    error: { type: String, default: null, maxlength: 500 },
    completedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

ProcessingJobSchema.index({ userId: 1, createdAt: -1 });
ProcessingJobSchema.index({ userId: 1, status: 1 });
ProcessingJobSchema.index({ guestKey: 1, status: 1, createdAt: 1 });
ProcessingJobSchema.index({ status: 1, createdAt: 1 });
ProcessingJobSchema.index(
  { expiresAt: 1 },
  { partialFilterExpression: { "processedImage.url": { $type: "string" } } },
);

export type ProcessingJobDoc = {
  _id: Schema.Types.ObjectId;
  userId: Schema.Types.ObjectId | null;
  guestKey: string | null;
  originalImage: { filename: string; mimeType: string; bytes: number };
  processedImage: { url: string; publicId: string | null; provider: string | null } | null;
  status: JobStatus;
  creditSource: CreditSource;
  processingTime: number | null;
  error: string | null;
  completedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export const ProcessingJob = model("ProcessingJob", ProcessingJobSchema);
