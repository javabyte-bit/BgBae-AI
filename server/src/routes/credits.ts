import express from "express";

import { SIGNUP_BONUS_CREDITS } from "../models/AppSetting.js";
import { GuestUsage } from "../models/GuestUsage.js";
import { ProcessingJob } from "../models/ProcessingJob.js";
import { optionalAuth, getAuthUser } from "../middleware/auth.js";
import { getCreditSummary } from "../services/credit.service.js";
import { getSettings } from "../services/settings.service.js";
import { guestKeyFromRequest } from "../utils/guest.js";
import { todayUtcDateKey } from "../utils/dates.js";

function nextUtcMidnight(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export const creditsRouter = express.Router();

/** Live limits and owner-scoped credit details; no pricing or payment data. */
creditsRouter.get("/summary", optionalAuth, async (request, response) => {
  const [settings, nextResetAt] = await Promise.all([
    getSettings(["free_daily_limit", "guest_daily_limit"]),
    Promise.resolve(nextUtcMidnight()),
  ]);
  const common = {
    freeDailyLimit: settings.free_daily_limit,
    guestDailyLimit: settings.guest_daily_limit,
    signupBonusCredits: SIGNUP_BONUS_CREDITS,
    successfulImageAccountCreditCost: 1,
    failedImageCreditCost: 0,
    resetTimeZone: "UTC",
    nextResetAt: nextResetAt.toISOString(),
  };

  if (request.user) {
    const user = getAuthUser(request);
    const [credits, recentUsage, totalImageCreditsUsed] = await Promise.all([
      getCreditSummary(user.id),
      ProcessingJob.find({ userId: user.id, status: { $ne: "processing" } })
        .sort({ createdAt: -1 })
        .limit(6)
        .select("originalImage.filename status creditSource createdAt")
        .lean(),
      ProcessingJob.countDocuments({ userId: user.id, status: "succeeded" }),
    ]);

    response.set("Cache-Control", "private, no-store").json({
      ok: true,
      accountType: "member",
      ...common,
      dailyFreeUsed: credits.dailyFreeUsed,
      dailyFreeRemaining: credits.dailyFreeRemaining,
      availableCredits: credits.availableCredits,
      totalAccountCreditsUsed: credits.totalCreditsUsed,
      totalImageCreditsUsed,
      recentUsage: recentUsage.map((job) => ({
        filename:
          typeof job.originalImage?.filename === "string" && job.originalImage.filename.length > 0
            ? job.originalImage.filename
            : "Image operation",
        status: job.status,
        source:
          job.creditSource === "daily_free" || job.creditSource === "credits" || job.creditSource === "guest"
            ? job.creditSource
            : null,
        createdAt:
          job.createdAt instanceof Date && Number.isFinite(job.createdAt.getTime())
            ? job.createdAt.toISOString()
            : null,
      })),
    });
    return;
  }

  const guestKey = guestKeyFromRequest(request);
  const usage = guestKey
    ? await GuestUsage.findOne({ guestKey, usageDate: todayUtcDateKey() }).select("used").lean()
    : null;
  const guestDailyUsed = usage?.used ?? 0;

  response.set("Cache-Control", "private, no-store").json({
    ok: true,
    accountType: "guest",
    ...common,
    guestDailyUsed,
    guestDailyRemaining: guestKey ? Math.max(settings.guest_daily_limit - guestDailyUsed, 0) : 0,
    availableCredits: 0,
    totalAccountCreditsUsed: 0,
    totalImageCreditsUsed: 0,
    recentUsage: [],
  });
});
