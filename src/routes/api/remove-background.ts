import { createFileRoute } from "@tanstack/react-router";

import {
  BgRemovalConfigError,
  BgRemovalProviderError,
  getBackendCapabilities,
  processBackgroundRemoval,
} from "@/lib/bg-removal.server";
import {
  detectImageSignature,
  MAX_UPLOAD_BYTES,
  sanitizeDownloadFilename,
  validateImageFileMeta,
} from "@/lib/image-validation";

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

export const Route = createFileRoute("/api/remove-background")({
  server: {
    handlers: {
      GET: async () => {
        const capabilities = getBackendCapabilities();
        return new Response(
          JSON.stringify({
            ok: true,
            ...capabilities,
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
          return jsonError(400, "INVALID_REQUEST", "Expected multipart/form-data with an image file.");
        }

        let formData: FormData;
        try {
          formData = await request.formData();
        } catch {
          return jsonError(400, "INVALID_REQUEST", "Could not read the uploaded form data.");
        }

        const entry = formData.get("image");
        if (!(entry instanceof File)) {
          return jsonError(400, "MISSING_FILE", "Please attach an image file under the 'image' field.");
        }

        const metaCheck = validateImageFileMeta({
          name: entry.name,
          size: entry.size,
          type: entry.type,
        });
        if (!metaCheck.ok) {
          return jsonError(400, metaCheck.code, metaCheck.message);
        }

        const bytes = new Uint8Array(await entry.arrayBuffer());
        const detectedMime = detectImageSignature(bytes);
        if (!detectedMime) {
          return jsonError(
            400,
            "INVALID_TYPE",
            "The uploaded file does not appear to be a valid JPG, PNG, or WebP image.",
          );
        }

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
              _filename: entry.name,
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
                      ? "You're out of credits for today. Add credits or come back tomorrow for free daily removals."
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
          const result = await processBackgroundRemoval({
            bytes,
            mimeType: detectedMime,
            filename: entry.name,
          });

          if (jobId && supabaseAdminRef) {
            try {
              await supabaseAdminRef.rpc("complete_job", {
                _job_id: jobId,
                _result_path: null,
                _processing_ms: result.processingMs,
              });
            } catch (err) {
              console.warn("[BgBae] complete_job warning:", err);
            }
          }

          const downloadName = sanitizeDownloadFilename(entry.name);
          const payload = result.pngBytes.buffer.slice(
            result.pngBytes.byteOffset,
            result.pngBytes.byteOffset + result.pngBytes.byteLength,
          ) as ArrayBuffer;

          return new Response(payload, {
            status: 200,
            headers: {
              "Content-Type": "image/png",
              "Content-Disposition": `inline; filename="${downloadName}"`,
              "Cache-Control": "private, no-store",
              "X-BgBae-Provider": result.provider,
              "X-BgBae-Processing-Ms": String(result.processingMs),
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

          console.error("[BgBae] Unexpected removal error:", error);
          return jsonError(
            500,
            "PROCESSING_ERROR",
            "Something went wrong while removing the background. Please try again.",
          );
        }
      },
    },
  },
});
