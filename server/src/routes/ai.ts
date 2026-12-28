import express from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { requireAuth } from "../middleware/auth.js";
import { generateCloudflareImage, CloudflareImageError } from "../services/cloudflare-image.service.js";
import { AiGenerationProtectionError, reserveAiGeneration } from "../services/ai-generation-protection.service.js";
import { moderateImagePrompt } from "../services/prompt-moderation.service.js";
import { AppError } from "../utils/errors.js";

const GenerateBodySchema = z.object({
  prompt: z.string().trim().min(3).max(2048),
}).strict();

export const aiRouter = express.Router();

aiRouter.post("/backgrounds/generate", requireAuth, async (request, response, next) => {
  const parsed = GenerateBodySchema.safeParse(request.body);
  if (!parsed.success) {
    const hasUnknownFields = parsed.error.issues.some((issue) => issue.code === "unrecognized_keys");
    next(new AppError(
      hasUnknownFields ? "Only a prompt is accepted for background generation." : "Enter a prompt between 3 and 2,048 characters.",
      400,
      hasUnknownFields ? "AI_INVALID_REQUEST" : "AI_INVALID_PROMPT",
    ));
    return;
  }

  const idempotencyKey = request.get("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(idempotencyKey)) {
    next(new AppError("The generation request could not be verified. Please try again.", 400, "AI_INVALID_REQUEST_KEY"));
    return;
  }

  let release: (() => Promise<void>) | undefined;
  const abortController = new AbortController();
  const abortOnClose = () => {
    if (!response.writableEnded) abortController.abort();
  };
  request.once("aborted", abortOnClose);
  response.once("close", abortOnClose);

  try {
    release = await reserveAiGeneration({
      userId: request.user!.id,
      ipAddress: request.ip || request.socket.remoteAddress || "unknown",
      idempotencyKey,
      secret: env.jwtAccessSecret,
    });

    let moderation;
    try {
      moderation = moderateImagePrompt(parsed.data.prompt);
    } catch {
      throw new AppError("The prompt could not be checked right now. Please try again shortly.", 503, "AI_MODERATION_UNAVAILABLE");
    }
    if (moderation.status === "blocked") {
      throw new AppError(moderation.userSafeMessage, 422, "AI_PROMPT_BLOCKED");
    }

    const generated = await generateCloudflareImage(parsed.data.prompt, {
      accountId: env.cloudflareAccountId,
      apiToken: env.cloudflareApiToken,
      model: env.cloudflareImageModel,
    }, fetch, abortController.signal);

    if (abortController.signal.aborted) return;
    response.set("Cache-Control", "private, no-store").json({
      ok: true,
      mimeType: generated.mimeType,
      width: generated.width,
      height: generated.height,
      imageDataUrl: `data:${generated.mimeType};base64,${generated.bytes.toString("base64")}`,
      imageSafety: {
        status: "unverified",
        reasonCode: "NO_LOCAL_IMAGE_CLASSIFIER",
        userSafeMessage: "This image passed file validation but was not checked by a content classifier.",
      },
    });
  } catch (error) {
    if (abortController.signal.aborted || response.destroyed) return;
    if (error instanceof AiGenerationProtectionError) {
      if (error.retryAfterSeconds) response.set("Retry-After", String(error.retryAfterSeconds));
      next(new AppError(error.message, error.statusCode, error.code));
      return;
    }
    if (error instanceof CloudflareImageError) {
      next(new AppError(error.message, error.statusCode, error.code, {
        ...(error.missingEnvVars.length > 0 ? { missingEnvVars: error.missingEnvVars } : {}),
      }));
      return;
    }
    next(error);
  } finally {
    request.off("aborted", abortOnClose);
    response.off("close", abortOnClose);
    await release?.().catch(() => undefined);
  }
});
