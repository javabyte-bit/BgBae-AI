import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { isValidObjectId } from "mongoose";

import {
  CompositingError,
  MAX_COMPOSITE_DIMENSION,
  compositeSubjectOnBackground,
  isSharpAvailable,
} from "../lib/compositing.js";
import {
  MAX_UPLOAD_BYTES,
  detectImageSignature,
  parseCompositeTransformFromFields,
  sanitizeCompositeFilename,
  sanitizeDownloadFilename,
  uint8ToBase64,
  validateImageFileMeta,
  type CompositeOutputFormat,
} from "../lib/image-validation.js";
import { optionalAuth, getAuthUser, requireAuth } from "../middleware/auth.js";
import { ProcessingJob } from "../models/ProcessingJob.js";
import {
  BgRemovalConfigError,
  BgRemovalProviderError,
  getBackendCapabilities,
  processBackgroundRemoval,
} from "../services/bg-removal.service.js";
import { RESULT_FOLDER, isCloudinaryConfigured, uploadImage } from "../services/cloudinary.service.js";
import { beginJob, completeJob, failJob, type BeginJobResult } from "../services/credit.service.js";
import { AppError, BadRequestError, NotFoundError, ServiceUnavailableError } from "../utils/errors.js";
import { guestKeyFromRequest } from "../utils/guest.js";

type ProcessingMode = "remove-background" | "replace-background";

type DetectedMime = "image/png" | "image/jpeg" | "image/webp";

type ValidatedFile =
  | { ok: true; bytes: Uint8Array; detectedMime: DetectedMime }
  | { ok: false; code: string; message: string };

const ALLOWED_UPLOAD_MIME = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 3 },
  fileFilter: (_request, file, callback) => {
    // Reject obviously wrong types early; magic bytes are still verified after.
    callback(null, ALLOWED_UPLOAD_MIME.has(file.mimetype.toLowerCase()));
  },
});

/** Parses the multipart form and funnels Multer failures into the error handler. */
function parseUpload(request: Request, response: Response, next: NextFunction): void {
  upload.fields([
    { name: "image", maxCount: 1 },
    { name: "subject", maxCount: 1 },
    { name: "background", maxCount: 1 },
  ])(request, response, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      const code = error.code === "LIMIT_FILE_SIZE" ? "FILE_TOO_LARGE" : "INVALID_UPLOAD";
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "Image exceeds the 10 MB maximum file size."
          : "The upload could not be read. Send multipart/form-data with image file(s).";
      next(new BadRequestError(message, code));
      return;
    }
    if (error) {
      next(error);
      return;
    }
    next();
  });
}

function uploadedFiles(request: Request): Record<string, Express.Multer.File[] | undefined> {
  return (request.files as Record<string, Express.Multer.File[] | undefined> | undefined) ?? {};
}

function fieldBody(request: Request): Record<string, string | undefined> {
  return (request.body ?? {}) as Record<string, string | undefined>;
}

function validateUploadedFile(file: Express.Multer.File, fieldLabel: string): ValidatedFile {
  const metaCheck = validateImageFileMeta({
    name: file.originalname,
    size: file.size,
    type: file.mimetype,
  });
  if (!metaCheck.ok) {
    return { ok: false, code: metaCheck.code, message: `${fieldLabel}: ${metaCheck.message}` };
  }

  const bytes = new Uint8Array(file.buffer);
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      code: "FILE_TOO_LARGE",
      message: `${fieldLabel} exceeds the 10 MB maximum file size.`,
    };
  }

  const detectedMime = detectImageSignature(bytes);
  if (!detectedMime) {
    return {
      ok: false,
      code: "INVALID_TYPE",
      message: `${fieldLabel} does not appear to be a valid JPG, PNG, or WebP image.`,
    };
  }

  return { ok: true, bytes, detectedMime };
}

function limitMessage(result: Extract<BeginJobResult, { ok: false }>): AppError {
  switch (result.reason) {
    case "already_processing":
      return new AppError(
        "Another image is still processing on your account. Please wait a moment.",
        429,
        "ALREADY_PROCESSING",
      );
    case "insufficient_credits":
      return new AppError(
        "You've used all your available image credits and daily free removals. Your free allowance resets at UTC midnight.",
        429,
        "INSUFFICIENT_CREDITS",
      );
    default:
      return new AppError(
        "You've reached today's free visitor limit. Sign in for more free daily removals.",
        429,
        "GUEST_LIMIT",
      );
  }
}

/** Maps provider/compositing failures onto the centralized error contract. */
function toHttpError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  if (error instanceof BgRemovalConfigError) {
    return new ServiceUnavailableError(error.message, error.code, {
      missingEnvVars: error.missingEnvVars,
    });
  }

  if (error instanceof BgRemovalProviderError) {
    return new AppError(error.message, error.statusCode, error.code);
  }

  if (error instanceof CompositingError) {
    return new AppError(error.message, error.statusCode, error.code);
  }

  console.error("[BgBae] Unexpected processing error:", error);
  return new AppError(
    "Something went wrong while processing your image. Please try again.",
    500,
    "PROCESSING_ERROR",
  );
}

export const processingRouter = express.Router();

/** Capability probe used by the workspace UI before enabling live processing. */
processingRouter.get("/capabilities", async (_request, response) => {
  const capabilities = getBackendCapabilities();
  const compositingAvailable = isSharpAvailable();

  response.json({
    ok: true,
    ...capabilities,
    modes: ["remove-background", "replace-background"],
    compositingAvailable,
    compositingEngine: compositingAvailable ? "sharp" : null,
    outputFormats: ["png", "jpeg"],
    maxOutputDimension: MAX_COMPOSITE_DIMENSION,
    maxBytes: MAX_UPLOAD_BYTES,
    allowedTypes: ["image/jpeg", "image/png", "image/webp"],
  });
});

processingRouter.post(
  "/remove-background",
  optionalAuth,
  parseUpload,
  async (request, response) => {
    const capabilities = getBackendCapabilities();
    if (!capabilities.configured) {
      throw new ServiceUnavailableError(
        "Live background removal is not connected yet. Set N8N_WEBHOOK_URL (or REMOVE_BG_API_KEY, REMBG_API_URL or KNOCKOUT_API_URL) on the server to enable processing.",
        "CONFIG_MISSING",
        { missingEnvVars: capabilities.missingEnvVars },
      );
    }

    const body = fieldBody(request);
    const files = uploadedFiles(request);
    const mode: ProcessingMode =
      body.mode === "replace-background" ? "replace-background" : "remove-background";

    // Replace mode needs Sharp before we ever call the paid provider.
    if (mode === "replace-background" && !isSharpAvailable()) {
      throw new AppError(
        "Replace Background compositing requires Sharp on a Node.js server runtime. No credits were consumed.",
        501,
        "RUNTIME_UNSUPPORTED",
      );
    }

    const subjectEntry = files.subject?.[0] ?? files.image?.[0];
    if (!subjectEntry) {
      throw new BadRequestError(
        mode === "replace-background"
          ? "Please upload a subject image to remove its background."
          : "Please attach an image file under the 'image' field.",
        "MISSING_SUBJECT",
      );
    }

    const subjectCheck = validateUploadedFile(
      subjectEntry,
      mode === "replace-background" ? "Subject image" : "Image",
    );
    if (!subjectCheck.ok) {
      throw new BadRequestError(subjectCheck.message, subjectCheck.code);
    }

    let backgroundCheck: Extract<ValidatedFile, { ok: true }> | null = null;
    let outputFormat: CompositeOutputFormat = "png";
    let jpegQuality = 92;
    let returnParts = false;

    if (mode === "replace-background") {
      const bgEntry = files.background?.[0];
      if (!bgEntry) {
        throw new BadRequestError("Please upload a new background image.", "MISSING_BACKGROUND");
      }

      const checkedBg = validateUploadedFile(bgEntry, "Background image");
      if (!checkedBg.ok) {
        throw new BadRequestError(checkedBg.message, checkedBg.code);
      }
      backgroundCheck = checkedBg;

      if (body.outputFormat === "jpeg" || body.outputFormat === "jpg") {
        outputFormat = "jpeg";
      }
      if (typeof body.jpegQuality === "string" && body.jpegQuality.trim() !== "") {
        const parsed = Number(body.jpegQuality);
        if (Number.isFinite(parsed)) {
          jpegQuality = Math.max(50, Math.min(100, Math.round(parsed)));
        }
      }
      returnParts = body.returnParts === "1" || body.returnParts === "true";
    }

    const transform =
      mode === "replace-background" ? parseCompositeTransformFromFields(body) : undefined;

    // Reserve an allowance and open the job BEFORE calling the provider, so a
    // crash can never leave a free removal unaccounted for.
    const authUser = request.user;
    const started = await beginJob({
      userId: authUser?.id ?? null,
      guestKey: authUser ? null : guestKeyFromRequest(request),
      filename: `${mode === "replace-background" ? "[replace-background] " : ""}${subjectEntry.originalname}`.slice(
        0,
        200,
      ),
      mimeType: subjectCheck.detectedMime,
      bytes: subjectCheck.bytes.byteLength,
    });

    if (!started.ok) {
      throw limitMessage(started);
    }

    const jobId = started.jobId;

    try {
      // ONE provider call — sends only the subject image, never the background.
      const removal = await processBackgroundRemoval({
        bytes: subjectCheck.bytes,
        mimeType: subjectCheck.detectedMime,
        filename: subjectEntry.originalname,
      });

      let outputBytes: Uint8Array = removal.pngBytes;
      let outputMime: string = "image/png";
      let downloadName: string;
      let totalMs = removal.processingMs;
      let compositeMeta: {
        mimeType: string;
        width: number;
        height: number;
        hasAlpha: boolean;
        compositeMs: number;
        engine: string;
      } | null = null;

      if (mode === "remove-background" || !backgroundCheck) {
        downloadName = sanitizeDownloadFilename(subjectEntry.originalname);
      } else {
        const composite = await compositeSubjectOnBackground({
          subjectPngBytes: removal.pngBytes,
          backgroundBytes: backgroundCheck.bytes,
          ...(transform ? { transform } : {}),
          outputFormat,
          jpegQuality,
        });

        outputBytes = composite.bytes;
        outputMime = composite.mimeType;
        totalMs = removal.processingMs + composite.compositeMs;
        compositeMeta = {
          mimeType: composite.mimeType,
          width: composite.width,
          height: composite.height,
          hasAlpha: composite.hasAlpha,
          compositeMs: composite.compositeMs,
          engine: composite.engine,
        };
        downloadName = sanitizeCompositeFilename(subjectEntry.originalname, outputFormat);
      }

      // Persist the finished image when storage is configured; delivery works
      // inline either way, so a missing Cloudinary never blocks a paid removal.
      let storedUrl: string | null = null;
      let storedPublicId: string | null = null;

      if (isCloudinaryConfigured()) {
        const asset = await uploadImage({
          bytes: outputBytes,
          mimeType: outputMime,
          filename: downloadName,
          folder: RESULT_FOLDER,
        });
        if (asset) {
          storedUrl = asset.secureUrl;
          storedPublicId = asset.publicId;
        }
      }

      await completeJob({
        jobId,
        imageUrl: storedUrl,
        publicId: storedPublicId,
        provider: removal.provider,
        processingMs: totalMs,
      });

      if (mode === "replace-background" && returnParts && compositeMeta) {
        response.json({
          ok: true,
          mode,
          compositeDataUrl: `data:${compositeMeta.mimeType};base64,${uint8ToBase64(outputBytes)}`,
          subjectPngDataUrl: `data:image/png;base64,${uint8ToBase64(removal.pngBytes)}`,
          mimeType: compositeMeta.mimeType,
          outputFormat,
          width: compositeMeta.width,
          height: compositeMeta.height,
          hasAlpha: compositeMeta.hasAlpha,
          downloadName,
          provider: removal.provider,
          compositingEngine: compositeMeta.engine,
          processingMs: removal.processingMs,
          compositeMs: compositeMeta.compositeMs,
          totalMs,
          creditSource: started.source,
          resultUrl: storedUrl,
        });
        return;
      }

      response
        .status(200)
        .set({
          "Content-Type": outputMime,
          "Content-Disposition": `inline; filename="${downloadName}"`,
          "Cache-Control": "private, no-store",
          "X-BgBae-Mode": mode,
          "X-BgBae-Provider": removal.provider,
          "X-BgBae-Processing-Ms": String(removal.processingMs),
          "X-BgBae-Credit-Source": started.source,
          "X-BgBae-Download-Name": downloadName,
          ...(compositeMeta
            ? {
                "X-BgBae-Compositing-Engine": compositeMeta.engine,
                "X-BgBae-Composite-Ms": String(compositeMeta.compositeMs),
              }
            : {}),
        })
        .send(Buffer.from(outputBytes));
    } catch (error) {
      await failJob(jobId, error instanceof Error ? error.message : "Processing failed").catch(
        () => undefined,
      );
      throw toHttpError(error);
    }
  },
);

/** Processing history for the signed-in member. */
processingRouter.get("/jobs", requireAuth, async (request, response) => {
  const authUser = getAuthUser(request);

  const jobs = await ProcessingJob.find({ userId: authUser.id, status: { $ne: "processing" } })
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  response.json({
    ok: true,
    jobs: jobs.map((job) => ({
      id: String(job._id),
      status: job.status,
      filename: job.originalImage.filename,
      provider: job.processedImage?.provider ?? null,
      creditSource: job.creditSource,
      processingMs: job.processingTime,
      resultUrl: job.processedImage?.url ?? null,
      createdAt: job.createdAt,
      expiresAt: job.expiresAt,
    })),
  });
});

/** Owner-only redirect to the stored result; expired or foreign jobs are 404. */
processingRouter.get("/jobs/:id/result", requireAuth, async (request, response) => {
  const authUser = getAuthUser(request);
  const { id } = request.params;

  if (!isValidObjectId(id)) {
    throw new NotFoundError("That result is no longer available.", "RESULT_NOT_FOUND");
  }

  const job = await ProcessingJob.findOne({ _id: id, userId: authUser.id }).lean();

  if (!job?.processedImage?.url) {
    throw new NotFoundError("That result is no longer available.", "RESULT_NOT_FOUND");
  }

  if (job.expiresAt && job.expiresAt.getTime() < Date.now()) {
    throw new NotFoundError("That result has expired.", "RESULT_EXPIRED");
  }

  response.redirect(302, job.processedImage.url);
});
