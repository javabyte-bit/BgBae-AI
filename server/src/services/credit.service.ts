import { CreditTransaction, type CreditTransactionType } from "../models/CreditTransaction.js";
import { GuestUsage } from "../models/GuestUsage.js";
import { ProcessingJob, type CreditSource } from "../models/ProcessingJob.js";
import { UserCredits } from "../models/UserCredits.js";
import { todayUtcDateKey } from "../utils/dates.js";
import { isDuplicateKeyError } from "../utils/errors.js";
import { getSetting, getSettings } from "./settings.service.js";

/** A job that never completed after this long is abandoned and refunded. */
const STALE_JOB_MS = 10 * 60 * 1000;

export type BeginJobInput = {
  userId: string | null;
  guestKey: string | null;
  filename: string;
  mimeType: string;
  bytes: number;
};

export type BeginJobResult =
  | { ok: true; jobId: string; source: CreditSource }
  | { ok: false; reason: "already_processing" | "insufficient_credits" | "guest_limit" };

export type CreditSummary = {
  availableCredits: number;
  dailyFreeLimit: number;
  dailyFreeUsed: number;
  dailyFreeRemaining: number;
};

/**
 * Mirrors the SQL `ensure_user`: creates the credit row with the signup bonus
 * exactly once, and records a single `signup_bonus` ledger entry. Safe to call
 * on every login — the unique (transactionType, referenceId) index keeps the
 * welcome grant idempotent.
 */
export async function ensureUserCredits(userId: string): Promise<void> {
  const bonus = await getSetting("signup_bonus_credits");

  let created = false;

  try {
    const result = await UserCredits.updateOne(
      { userId },
      {
        $setOnInsert: {
          userId,
          availableCredits: bonus,
          totalCreditsUsed: 0,
          dailyFreeUsed: 0,
          dailyFreeDate: todayUtcDateKey(),
        },
      },
      { upsert: true },
    );

    created = result.upsertedCount > 0;
  } catch (error) {
    // Lost an upsert race against the unique userId index: the row exists.
    if (!isDuplicateKeyError(error)) throw error;
  }

  if (!created || bonus <= 0) return;

  try {
    await CreditTransaction.create({
      userId,
      transactionType: "signup_bonus",
      amount: bonus,
      description: "Welcome credits",
      referenceId: String(userId),
    });
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
  }
}

/** Refunds and closes jobs left in `processing` past the stale threshold. */
async function failStaleJobs(filter: Record<string, unknown>): Promise<void> {
  const stale = await ProcessingJob.find({
    ...filter,
    status: "processing",
    createdAt: { $lt: new Date(Date.now() - STALE_JOB_MS) },
  })
    .select("_id")
    .lean();

  for (const job of stale) {
    await failJob(String(job._id), "Processing timed out");
  }
}

/**
 * Holds one allowance (daily free → paid credits → guest) and opens a job.
 *
 * Concurrency: every hold is a single guarded `findOneAndUpdate`, so two
 * simultaneous requests can never spend the same credit — the second one finds
 * the balance already exhausted and is rejected. An in-flight job also blocks a
 * second request for the same member.
 */
export async function beginJob(input: BeginJobInput): Promise<BeginJobResult> {
  const originalImage = {
    filename: input.filename.slice(0, 200),
    mimeType: input.mimeType.slice(0, 100),
    bytes: input.bytes,
  };

  let source: CreditSource;

  if (input.userId) {
    const userId = input.userId;
    const today = todayUtcDateKey();

    await ensureUserCredits(userId);
    await failStaleJobs({ userId });

    const inFlight = await ProcessingJob.exists({ userId, status: "processing" });
    if (inFlight) return { ok: false, reason: "already_processing" };

    // Roll the daily allowance over before deciding what to hold.
    await UserCredits.updateOne(
      { userId, dailyFreeDate: { $ne: today } },
      { $set: { dailyFreeUsed: 0, dailyFreeDate: today } },
    );

    const { free_daily_limit } = await getSettings(["free_daily_limit"]);

    const heldFree = await UserCredits.findOneAndUpdate(
      { userId, dailyFreeDate: today, dailyFreeUsed: { $lt: free_daily_limit } },
      { $inc: { dailyFreeUsed: 1 } },
    );

    if (heldFree) {
      source = "daily_free";
    } else {
      const heldCredit = await UserCredits.findOneAndUpdate(
        { userId, availableCredits: { $gt: 0 } },
        { $inc: { availableCredits: -1 } },
      );

      if (!heldCredit) return { ok: false, reason: "insufficient_credits" };
      source = "credits";
    }
  } else {
    const guestKey = input.guestKey;
    if (!guestKey) return { ok: false, reason: "guest_limit" };

    const today = todayUtcDateKey();

    await failStaleJobs({ guestKey });

    const { guest_daily_limit } = await getSettings(["guest_daily_limit"]);

    await GuestUsage.updateOne(
      { guestKey, usageDate: today },
      { $setOnInsert: { guestKey, usageDate: today, used: 0 } },
      { upsert: true },
    );

    const consumed = await GuestUsage.findOneAndUpdate(
      { guestKey, usageDate: today, used: { $lt: guest_daily_limit } },
      { $inc: { used: 1 } },
    );

    if (!consumed) return { ok: false, reason: "guest_limit" };
    source = "guest";
  }

  const job = await ProcessingJob.create({
    userId: input.userId,
    guestKey: input.userId ? null : input.guestKey,
    originalImage,
    status: "processing",
    creditSource: source,
  });

  return { ok: true, jobId: String(job._id), source };
}

/**
 * Marks a job done and converts the held allowance into a recorded charge
 * exactly once (guarded by the `processing` → `succeeded` transition plus the
 * unique ledger reference).
 */
export async function completeJob(input: {
  jobId: string;
  /** Null when result storage is unavailable — the image is still delivered inline. */
  imageUrl: string | null;
  publicId?: string | null;
  provider?: string | null;
  processingMs: number;
}): Promise<boolean> {
  const { result_retention_hours } = await getSettings(["result_retention_hours"]);

  const job = await ProcessingJob.findOneAndUpdate(
    { _id: input.jobId, status: "processing" },
    {
      $set: {
        status: "succeeded",
        processedImage: input.imageUrl
          ? {
              url: input.imageUrl,
              publicId: input.publicId ?? null,
              provider: input.provider ?? null,
            }
          : null,
        processingTime: input.processingMs,
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + result_retention_hours * 60 * 60 * 1000),
      },
    },
  );

  if (!job) return false;

  if (job.userId) {
    const charged = job.creditSource === "credits";

    try {
      await CreditTransaction.create({
        userId: job.userId,
        transactionType: "usage",
        amount: charged ? -1 : 0,
        description: charged ? "Background removal" : "Background removal (free daily)",
        referenceId: String(job._id),
      });
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }

    if (charged) {
      await UserCredits.updateOne({ userId: job.userId }, { $inc: { totalCreditsUsed: 1 } });
    }
  }

  return true;
}

/**
 * Closes a failed/abandoned job and returns whatever it held. The refund only
 * touches today's counters, so a job that started before midnight UTC cannot
 * inflate the new day's allowance.
 */
export async function failJob(jobId: string, errorMessage: string): Promise<boolean> {
  const job = await ProcessingJob.findOneAndUpdate(
    { _id: jobId, status: "processing" },
    {
      $set: {
        status: "failed",
        error: errorMessage.slice(0, 500),
        completedAt: new Date(),
      },
    },
  );

  if (!job) return false;

  const usageDate = todayUtcDateKey(job.createdAt);

  if (job.creditSource === "credits" && job.userId) {
    await UserCredits.updateOne({ userId: job.userId }, { $inc: { availableCredits: 1 } });
  } else if (job.creditSource === "daily_free" && job.userId) {
    await UserCredits.updateOne({ userId: job.userId, dailyFreeDate: usageDate }, [
      { $set: { dailyFreeUsed: { $max: [{ $subtract: ["$dailyFreeUsed", 1] }, 0] } } },
    ]);
  } else if (job.creditSource === "guest" && job.guestKey) {
    await GuestUsage.updateOne({ guestKey: job.guestKey, usageDate }, [
      { $set: { used: { $max: [{ $subtract: ["$used", 1] }, 0] } } },
    ]);
  }

  return true;
}

/**
 * Mirrors the SQL `add_credits`: writes the ledger row first (unique
 * transactionType + referenceId makes it once-only) and only then adjusts the
 * balance, clamped at zero.
 */
export async function addCredits(input: {
  userId: string;
  amount: number;
  transactionType: CreditTransactionType;
  referenceId?: string | null;
  description?: string;
}): Promise<boolean> {
  try {
    await CreditTransaction.create({
      userId: input.userId,
      transactionType: input.transactionType,
      amount: input.amount,
      description: input.description ?? "",
      referenceId: input.referenceId ?? null,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }

  // userId is intentionally absent from $set: an aggregation pipeline does not
  // cast values, and the equality filter already supplies a properly typed
  // ObjectId for the upserted document.
  await UserCredits.updateOne(
    { userId: input.userId },
    [
      {
        $set: {
          availableCredits: {
            $max: [{ $add: [{ $ifNull: ["$availableCredits", 0] }, input.amount] }, 0],
          },
          totalCreditsUsed: { $ifNull: ["$totalCreditsUsed", 0] },
          dailyFreeUsed: { $ifNull: ["$dailyFreeUsed", 0] },
          dailyFreeDate: { $ifNull: ["$dailyFreeDate", todayUtcDateKey()] },
        },
      },
    ],
    { upsert: true },
  );

  return true;
}

export async function getCreditSummary(userId: string): Promise<CreditSummary> {
  const [credits, limits] = await Promise.all([
    UserCredits.findOne({ userId }).lean(),
    getSettings(["free_daily_limit"]),
  ]);

  const dailyFreeUsed =
    credits && credits.dailyFreeDate === todayUtcDateKey() ? credits.dailyFreeUsed : 0;

  return {
    availableCredits: credits?.availableCredits ?? 0,
    dailyFreeLimit: limits.free_daily_limit,
    dailyFreeUsed,
    dailyFreeRemaining: Math.max(limits.free_daily_limit - dailyFreeUsed, 0),
  };
}
