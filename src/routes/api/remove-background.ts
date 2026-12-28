import { createFileRoute } from "@tanstack/react-router";

import {
  BgRemovalConfigError,
  BgRemovalProviderError,
  getBackendCapabilities,
  processBackgroundRemoval,
} from "@/lib/bg-removal.server";
import {
  compositeSubjectOnBackground,
  CompositingError,
  isSharpAvailable,
  MAX_COMPOSITE_DIMENSION,
} from "@/lib/compositing.server";
import {
  detectImageSignature,
  MAX_UPLOAD_BYTES,
  parseCompositeTransformFromFormData,
  sanitizeCompositeFilename,
  sanitizeDownloadFilename,
  uint8ToBase64,
  validateImageFileMeta,
  type CompositeOutputFormat,
} from "@/lib/image-validation";

type ProcessingMode = "remove-background" | "replace-background";

function jsonError(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      code,
      error: message,
      creditConsumed: false,
      ...extra,
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, no-store",
      },
    },
  );
}

async function sha256Short(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest))
    .slice(0, 16)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeJobLabel(mode: ProcessingMode, filename: string): string {
  const cleaned = filename.replace(/[^\w.\- ()]/g, "").slice(0, 160) || "image";
  return mode === "replace-background" ? `[replace-background] ${cleaned}` : cleaned;
}

async function validateUploadedFile(
  file: File,
  fieldLabel: string,
): Promise<
  | { ok: true; bytes: Uint8Array; detectedMime: "image/png" | "image/jpeg" | "image/webp" }
  | { ok: false; code: string; message: string }
> {
  const metaCheck = validateImageFileMeta({
    name: file.name,
    size: file.size,
    type: file.type,
  });
  if (!metaCheck.ok) {
    return {
      ok: false,
      code: metaCheck.code,
      message: `${fieldLabel}: ${metaCheck.message}`,
    };
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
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

export const Route = createFileRoute("/api/remove-background")({
  server: {
    handlers: {
      GET: async () => {
        const capabilities = getBackendCapabilities();
        const compositingAvailable = await isSharpAvailable();
        return new Response(
          JSON.stringify({
            ok: true,
            ...capabilities,
            modes: ["remove-background", "replace-background"],
            compositingAvailable,
            compositingEngine: compositingAvailable ? "sharp" : null,
            outputFormats: ["png", "jpeg"],
            maxOutputDimension: MAX_COMPOSITE_DIMENSION,
            maxBytes: MAX_UPLOAD_BYTES,
            allowedTypes: ["image/jpeg", "image/png", "image/webp"],
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "private, no-store",
            },
          },
        );
      },

      POST: async ({ request }) => {
        const capabilities = getBackendCapabilities();
        if (!capabilities.configured) {
          return jsonError(
            503,
            "CONFIG_MISSING",
            "Live background removal is not connected yet. Set N8N_WEBHOOK_URL (or REMOVE_BG_API_KEY) on the server to enable processing.",
            { missingEnvVars: capabilities.missingEnvVars },
          );
        }

        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().includes("multipart/form-data")) {
          return jsonError(
            400,
            "INVALID_REQUEST",
            "Expected multipart/form-data with image file(s).",
          );
        }

        let formData: FormData;
        try {
          formData = await request.formData();
        } catch {
          return jsonError(400, "INVALID_REQUEST", "Could not read the uploaded form data.");
        }

        const rawMode = formData.get("mode");
        const mode: ProcessingMode =
          rawMode === "replace-background" ? "replace-background" : "remove-background";

        // Mode B requires Sharp before calling the paid AI API (never waste a credit!)
        if (mode === "replace-background") {
          const sharpReady = await isSharpAvailable();
          if (!sharpReady) {
            return jsonError(
              501,
              "RUNTIME_UNSUPPORTED",
              "Replace Background compositing requires Sharp on a Node.js server runtime. No credits were consumed.",
            );
          }
        }

        // Validate subject/single image
        const subjectEntry =
          mode === "replace-background"
            ? formData.get("subject") ?? formData.get("image")
            : formData.get("image");

        if (!(subjectEntry instanceof File)) {
          return jsonError(
            400,
            "MISSING_SUBJECT",
            mode === "replace-background"
              ? "Please upload a subject image to remove its background."
              : "Please attach an image file under the 'image' field.",
          );
        }

        const subjectCheck = await validateUploadedFile(
          subjectEntry,
          mode === "replace-background" ? "Subject image" : "Image",
        );
        if (!subjectCheck.ok) {
          return jsonError(400, subjectCheck.code, subjectCheck.message);
        }

        // Validate background image for Mode B
        let backgroundCheck:
          | { ok: true; bytes: Uint8Array; detectedMime: "image/png" | "image/jpeg" | "image/webp" }
          | null = null;
        let outputFormat: CompositeOutputFormat = "png";
        let jpegQuality = 92;
        let returnParts = false;

        if (mode === "replace-background") {
          const bgEntry = formData.get("background");
          if (!(bgEntry instanceof File)) {
            return jsonError(
              400,
              "MISSING_BACKGROUND",
              "Please upload a new background image.",
            );
          }

          const checkedBg = await validateUploadedFile(bgEntry, "Background image");
          if (!checkedBg.ok) {
            return jsonError(400, checkedBg.code, checkedBg.message);
          }
          backgroundCheck = checkedBg;

          const fmtRaw = formData.get("outputFormat");
          if (fmtRaw === "jpeg" || fmtRaw === "jpg") {
            outputFormat = "jpeg";
          }
          const qRaw = formData.get("jpegQuality");
          if (typeof qRaw === "string" && qRaw.trim() !== "") {
            const parsedQ = Number(qRaw);
            if (Number.isFinite(parsedQ)) {
              jpegQuality = Math.max(50, Math.min(100, Math.round(parsedQ)));
            }
          }
          const rpRaw = formData.get("returnParts");
          returnParts = rpRaw === "1" || rpRaw === "true";
        }

        const transform =
          mode === "replace-background" ? parseCompositeTransformFromFormData(formData) : undefined;

        // Track credits and job metadata only when Supabase service credentials exist.
        // Failed jobs ALWAYS call fail_job so credits are never consumed on failure.
        let jobId: string | null = null;
        let creditSource: string | null = null;
        type RpcResult = { data: unknown; error: { message: string } | null };
        type AdminRpcClient = {
          rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult>;
        };
        let supabaseAdminRef: AdminRpcClient | null = null;

        if (capabilities.supabaseConfigured) {
          try {
            const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
            const rpcClient = supabaseAdmin as unknown as AdminRpcClient;
            supabaseAdminRef = rpcClient;

            const { lovable } = await import("@/integrations/lovable.server");
            const session = await lovable.auth.getClientSession({ request }).catch(() => null);
            const userId = session?.user?.id ?? null;

            const ip =
              request.headers.get("cf-connecting-ip") ??
              request.headers.get("x-forwarded-for") ??
              "local";
            const ua = request.headers.get("user-agent") ?? "";
            const guestKey = userId ? null : await sha256Short(`${ip}:${ua}`);

            const beginRes = await rpcClient.rpc("begin_job", {
              _user_id: userId,
              _guest_key: guestKey,
              _filename: sanitizeJobLabel(mode, subjectEntry.name),
            });

            if (!beginRes.error && beginRes.data && typeof beginRes.data === "object") {
              const result = beginRes.data as {
                ok?: boolean;
                job_id?: string;
                reason?: string;
                source?: string;
              };
              if (result.ok === false) {
                const reason = result.reason ?? "limit_reached";
                const message =
                  reason === "already_processing"
                    ? "Another image is still processing on your account. Please wait a moment."
                    : reason === "insufficient_credits"
                      ? "You've used all your available image credits and daily free removals. Your free allowance resets at UTC midnight."
                      : "You've reached today's free visitor limit. Sign in for more free daily removals.";
                return jsonError(429, reason.toUpperCase(), message);
              }
              jobId = result.job_id ?? null;
              creditSource = result.source ?? null;
            }
          } catch (dbErr) {
            console.warn("[BgBae] Supabase job tracking skipped:", dbErr);
          }
        }

        try {
          // ONE AI API call — sends ONLY the subject image, never the background image.
          const removal = await processBackgroundRemoval({
            bytes: subjectCheck.bytes,
            mimeType: subjectCheck.detectedMime,
            filename: subjectEntry.name,
          });

          if (mode === "remove-background" || !backgroundCheck) {
            if (jobId && supabaseAdminRef) {
              try {
                await supabaseAdminRef.rpc("complete_job", {
                  _job_id: jobId,
                  _result_path: null,
                  _processing_ms: removal.processingMs,
                });
              } catch (err) {
                console.warn("[BgBae] complete_job warning:", err);
              }
            }

            const downloadName = sanitizeDownloadFilename(subjectEntry.name);
            const payload = removal.pngBytes.buffer.slice(
              removal.pngBytes.byteOffset,
              removal.pngBytes.byteOffset + removal.pngBytes.byteLength,
            ) as ArrayBuffer;

            return new Response(payload, {
              status: 200,
              headers: {
                "Content-Type": "image/png",
                "Content-Disposition": `inline; filename="${downloadName}"`,
                "Cache-Control": "private, no-store",
                "X-BgBae-Mode": "remove-background",
                "X-BgBae-Provider": removal.provider,
                "X-BgBae-Processing-Ms": String(removal.processingMs),
                "X-BgBae-Credit-Source": creditSource ?? "untracked",
                "X-BgBae-Download-Name": downloadName,
              },
            });
          }

          // Mode B: Composite isolated subject PNG onto uploaded background via Sharp
          const composite = await compositeSubjectOnBackground({
            subjectPngBytes: removal.pngBytes,
            backgroundBytes: backgroundCheck.bytes,
            ...(transform ? { transform } : {}),
            outputFormat,
            jpegQuality,
          });

          const totalMs = removal.processingMs + composite.compositeMs;

          if (jobId && supabaseAdminRef) {
            try {
              await supabaseAdminRef.rpc("complete_job", {
                _job_id: jobId,
                _result_path: null,
                _processing_ms: totalMs,
              });
            } catch (err) {
              console.warn("[BgBae] complete_job warning:", err);
            }
          }

          const downloadName = sanitizeCompositeFilename(subjectEntry.name, outputFormat);

          if (returnParts) {
            const compositeDataUrl = `data:${composite.mimeType};base64,${uint8ToBase64(composite.bytes)}`;
            const subjectPngDataUrl = `data:image/png;base64,${uint8ToBase64(removal.pngBytes)}`;

            return new Response(
              JSON.stringify({
                ok: true,
                mode: "replace-background",
                compositeDataUrl,
                subjectPngDataUrl,
                mimeType: composite.mimeType,
                outputFormat,
                width: composite.width,
                height: composite.height,
                hasAlpha: composite.hasAlpha,
                downloadName,
                provider: removal.provider,
                compositingEngine: composite.engine,
                processingMs: removal.processingMs,
                compositeMs: composite.compositeMs,
                totalMs,
                creditSource: creditSource ?? "untracked",
              }),
              {
                status: 200,
                headers: {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "private, no-store",
                },
              },
            );
          }

          const payload = composite.bytes.buffer.slice(
            composite.bytes.byteOffset,
            composite.bytes.byteOffset + composite.bytes.byteLength,
          ) as ArrayBuffer;

          return new Response(payload, {
            status: 200,
            headers: {
              "Content-Type": composite.mimeType,
              "Content-Disposition": `inline; filename="${downloadName}"`,
              "Cache-Control": "private, no-store",
              "X-BgBae-Mode": "replace-background",
              "X-BgBae-Provider": removal.provider,
              "X-BgBae-Compositing-Engine": composite.engine,
              "X-BgBae-Processing-Ms": String(removal.processingMs),
              "X-BgBae-Composite-Ms": String(composite.compositeMs),
              "X-BgBae-Credit-Source": creditSource ?? "untracked",
              "X-BgBae-Download-Name": downloadName,
            },
          });
        } catch (error) {
          if (jobId && supabaseAdminRef) {
            const errMsg = error instanceof Error ? error.message : "Processing failed";
            try {
              await supabaseAdminRef.rpc("fail_job", {
                _job_id: jobId,
                _error: errMsg,
              });
            } catch (err) {
              console.warn("[BgBae] fail_job warning:", err);
            }
          }

          if (error instanceof BgRemovalConfigError) {
            return jsonError(503, error.code, error.message, {
              missingEnvVars: error.missingEnvVars,
            });
          }

          if (error instanceof BgRemovalProviderError) {
            return jsonError(error.statusCode, error.code, error.message);
          }

          if (error instanceof CompositingError) {
            return jsonError(error.statusCode, error.code, error.message);
          }

          console.error("[BgBae] Unexpected processing error:", error);
          return jsonError(
            500,
            "PROCESSING_ERROR",
            "Something went wrong while processing your image. Please try again.",
          );
        }
      },
    },
  },
});
