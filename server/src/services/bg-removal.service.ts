/**
 * Background-removal orchestrator.
 *
 * Architecture preserved from the original implementation:
 *   Express route -> (optional temp Cloudinary upload)
 *     -> n8n webhook (primary) OR remove.bg API (fallback)
 *     -> transparent PNG bytes
 *
 * Provider keys are read server-side only and are never returned to a client.
 * All temporary Cloudinary uploads are destroyed inside `finally {}`.
 */

import sharp from "sharp";

import { env } from "../config/env.js";
import {
  TEMP_UPLOAD_FOLDER,
  destroyImage,
  isCloudinaryConfigured,
  uploadImage,
  type CloudinaryAsset,
} from "./cloudinary.service.js";

export type ProviderName = "n8n" | "removebg" | "bria" | "rembg" | "knockout";

export interface BackendCapabilities {
  configured: boolean;
  provider: ProviderName | null;
  cloudinaryConfigured: boolean;
  missingEnvVars: string[];
}

export class BgRemovalConfigError extends Error {
  readonly code = "CONFIG_MISSING" as const;
  readonly missingEnvVars: string[];

  constructor(message: string, missingEnvVars: string[]) {
    super(message);
    this.name = "BgRemovalConfigError";
    this.missingEnvVars = missingEnvVars;
  }
}

export class BgRemovalProviderError extends Error {
  readonly code: "PROVIDER_ERROR" | "TIMEOUT" | "INVALID_OUTPUT";
  readonly statusCode: number;

  constructor(
    message: string,
    code: "PROVIDER_ERROR" | "TIMEOUT" | "INVALID_OUTPUT" = "PROVIDER_ERROR",
    statusCode = 502,
  ) {
    super(message);
    this.name = "BgRemovalProviderError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function getBackendCapabilities(): BackendCapabilities {
  const n8nUrl = env.n8nWebhookUrl;
  const removeBgKey = env.removeBgApiKey;
  const rembgUrl = env.rembgApiUrl;
  const knockoutUrl = env.knockoutApiUrl;
  // Bria RMBG 3.0 is optional and development-only. It is considered only when
  // n8n and remove.bg are unset, and it is never selected in test or production.
  const briaToken = env.nodeEnv === "development" ? env.briaApiToken : undefined;

  const missingEnvVars: string[] = [];
  const selected = env.bgRemovalProvider;

  let provider: ProviderName | null;

  if (selected) {
    // Explicit selector: pin exactly one provider. It NEVER falls back to a
    // different (possibly paid) provider — a failure must surface as an error.
    switch (selected) {
      case "n8n":
        provider = n8nUrl ? "n8n" : null;
        if (!provider) missingEnvVars.push("N8N_WEBHOOK_URL");
        break;
      case "removebg":
        provider = removeBgKey ? "removebg" : null;
        if (!provider) missingEnvVars.push("REMOVE_BG_API_KEY");
        break;
      case "rembg":
        provider = rembgUrl ? "rembg" : null;
        if (!provider) missingEnvVars.push("REMBG_API_URL");
        break;
      case "knockout":
        // Knockout needs both an API URL and a token to be usable.
        provider = knockoutUrl && env.knockoutToken ? "knockout" : null;
        if (!provider) {
          if (!knockoutUrl) missingEnvVars.push("KNOCKOUT_API_URL");
          if (!env.knockoutToken) missingEnvVars.push("KNOCKOUT_TOKEN");
        }
        break;
      case "bria":
        provider = briaToken ? "bria" : null;
        if (!provider) {
          missingEnvVars.push(
            env.nodeEnv === "development" ? "BRIA_API_TOKEN" : "BRIA_API_TOKEN (development only)",
          );
        }
        break;
      default:
        provider = null;
        break;
    }
  } else {
    // Default precedence preserved exactly: n8n -> remove.bg -> Bria (dev only).
    // rembg and knockout are only used when explicitly selected via
    // BG_REMOVAL_PROVIDER.
    provider = n8nUrl ? "n8n" : removeBgKey ? "removebg" : briaToken ? "bria" : null;

    if (!provider) {
      missingEnvVars.push("N8N_WEBHOOK_URL (or REMOVE_BG_API_KEY)");
    }
  }

  return {
    configured: provider !== null,
    provider,
    cloudinaryConfigured: isCloudinaryConfigured(),
    missingEnvVars,
  };
}

function isPngBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

function toBlob(bytes: Uint8Array, mimeType: string): Blob {
  return new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type: mimeType },
  );
}

function decodeBase64ToBytes(raw: string): Uint8Array {
  const stripped = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim();
  const buffer = Buffer.from(stripped, "base64");
  return new Uint8Array(buffer);
}

async function callN8nWebhook(
  webhookUrl: string,
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
  tempImageUrl?: string,
): Promise<Uint8Array> {
  const headers = new Headers();
  if (env.n8nWebhookSecret) {
    headers.set("X-BgBae-Secret", env.n8nWebhookSecret);
  }

  const form = new FormData();
  form.append("image", toBlob(bytes, mimeType), filename);
  form.append("filename", filename);
  form.append("mimeType", mimeType);
  if (tempImageUrl) {
    form.append("imageUrl", tempImageUrl);
  }

  let response: Response;
  try {
    response = await fetch(webhookUrl, {
      method: "POST",
      headers,
      body: form,
      signal: AbortSignal.timeout(55_000),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new BgRemovalProviderError(
        "The background removal workflow timed out. Please try again with a smaller image.",
        "TIMEOUT",
        504,
      );
    }
    throw new BgRemovalProviderError(
      "Could not reach the configured n8n background removal webhook.",
      "PROVIDER_ERROR",
      502,
    );
  }

  if (!response.ok) {
    throw new BgRemovalProviderError(
      `Background removal workflow returned an error (HTTP ${response.status}).`,
      "PROVIDER_ERROR",
      response.status >= 500 ? 502 : response.status,
    );
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  // Binary PNG / image response
  if (contentType.startsWith("image/")) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (!isPngBytes(buffer)) {
      throw new BgRemovalProviderError(
        "The webhook did not return a valid transparent PNG image.",
        "INVALID_OUTPUT",
        502,
      );
    }
    return buffer;
  }

  // JSON response with { imageBase64 } or { resultUrl }
  if (contentType.includes("application/json")) {
    const payload = (await response.json()) as {
      imageBase64?: string;
      resultUrl?: string;
      error?: string;
    };

    if (payload.error) {
      throw new BgRemovalProviderError(payload.error, "PROVIDER_ERROR", 502);
    }

    if (payload.imageBase64) {
      const decoded = decodeBase64ToBytes(payload.imageBase64);
      if (!isPngBytes(decoded)) {
        throw new BgRemovalProviderError(
          "The webhook returned invalid base64 PNG data.",
          "INVALID_OUTPUT",
          502,
        );
      }
      return decoded;
    }

    if (payload.resultUrl) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(payload.resultUrl);
      } catch {
        throw new BgRemovalProviderError(
          "The webhook returned an invalid resultUrl.",
          "INVALID_OUTPUT",
          502,
        );
      }
      if (parsedUrl.protocol !== "https:") {
        throw new BgRemovalProviderError(
          "Result URL from webhook must use HTTPS.",
          "INVALID_OUTPUT",
          502,
        );
      }
      const imgRes = await fetch(parsedUrl.toString(), { signal: AbortSignal.timeout(25_000) });
      if (!imgRes.ok) {
        throw new BgRemovalProviderError(
          "Failed to download processed image from webhook resultUrl.",
          "PROVIDER_ERROR",
          502,
        );
      }
      const buffer = new Uint8Array(await imgRes.arrayBuffer());
      if (!isPngBytes(buffer)) {
        throw new BgRemovalProviderError(
          "Downloaded webhook image is not a valid PNG.",
          "INVALID_OUTPUT",
          502,
        );
      }
      return buffer;
    }
  }

  throw new BgRemovalProviderError(
    "Unexpected response format from the background removal webhook. Return binary PNG or JSON with resultUrl/imageBase64.",
    "INVALID_OUTPUT",
    502,
  );
}

async function callRemoveBgApi(
  apiKey: string,
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
): Promise<Uint8Array> {
  const form = new FormData();
  form.append("image_file", toBlob(bytes, mimeType), filename);
  form.append("size", "auto");
  form.append("format", "png");

  let response: Response;
  try {
    response = await fetch("https://api.remove.bg/v1.0/removebg", {
      method: "POST",
      headers: { "X-Api-Key": apiKey },
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new BgRemovalProviderError(
        "The background removal API timed out. Please try again.",
        "TIMEOUT",
        504,
      );
    }
    throw new BgRemovalProviderError(
      "Could not reach the background removal API provider.",
      "PROVIDER_ERROR",
      502,
    );
  }

  if (!response.ok) {
    let providerMessage = `Background removal failed (HTTP ${response.status}).`;
    try {
      const errJson = (await response.json()) as { errors?: Array<{ title?: string }> };
      const title = errJson.errors?.[0]?.title;
      if (title) providerMessage = title;
    } catch {
      // ignore non-JSON error body
    }
    throw new BgRemovalProviderError(
      providerMessage,
      "PROVIDER_ERROR",
      response.status === 402 || response.status === 429 ? response.status : 502,
    );
  }

  const out = new Uint8Array(await response.arrayBuffer());
  if (!isPngBytes(out)) {
    throw new BgRemovalProviderError(
      "Provider returned an invalid PNG response.",
      "INVALID_OUTPUT",
      502,
    );
  }
  return out;
}

/**
 * Bria RMBG 3.0 (experimental, development-only).
 *
 * Sends the image inline as a base64 JSON body with `model: "RMBG3"` and
 * `sync: true` (single request, no polling) for local development, then
 * downloads `result.image_url` and validates the output is a transparent PNG.
 */
const BRIA_REMOVE_BACKGROUND_URL =
  "https://engine.prod.bria-api.com/v2/image/edit/remove_background";
const BRIA_REQUEST_TIMEOUT_MS = 90_000;
const BRIA_DOWNLOAD_TIMEOUT_MS = 25_000;
const BRIA_ERROR_BODY_MAX_LENGTH = 500;

function sanitizeBriaErrorBody(rawBody: string, apiToken: string): string {
  let sanitized = rawBody;
  if (apiToken.length > 0) {
    sanitized = sanitized.split(apiToken).join("[REDACTED]");
  }
  sanitized = sanitized.replace(/[A-Za-z0-9+/=]{120,}/g, "[BASE64_REDACTED]");
  if (sanitized.length === 0) {
    return "(empty)";
  }
  return sanitized.length > BRIA_ERROR_BODY_MAX_LENGTH
    ? `${sanitized.slice(0, BRIA_ERROR_BODY_MAX_LENGTH)}...[truncated]`
    : sanitized;
}

async function callBriaRmbg(apiToken: string, bytes: Uint8Array): Promise<Uint8Array> {
  // Bria expects a raw base64 string, without a data: URI prefix.
  const body = JSON.stringify({
    image: Buffer.from(bytes).toString("base64"),
    model: "RMBG3",
    sync: true,
  });

  let response: Response;
  try {
    response = await fetch(BRIA_REMOVE_BACKGROUND_URL, {
      method: "POST",
      headers: {
        api_token: apiToken,
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(BRIA_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new BgRemovalProviderError(
        "The Bria background removal request timed out. Please try again.",
        "TIMEOUT",
        504,
      );
    }
    throw new BgRemovalProviderError(
      "Could not reach the Bria background removal API.",
      "PROVIDER_ERROR",
      502,
    );
  }

  if (!response.ok) {
    const contentType = response.headers.get("content-type") ?? "(missing)";
    const rawBody = await response.text().catch(() => "");
    console.error("[bgbae-api][bria] non-success response", {
      endpoint: BRIA_REMOVE_BACKGROUND_URL,
      status: response.status,
      contentType,
      body: sanitizeBriaErrorBody(rawBody, apiToken),
    });

    throw new BgRemovalProviderError(
      `Bria background removal failed (HTTP ${response.status}).`,
      "PROVIDER_ERROR",
      response.status === 402 || response.status === 429 ? response.status : 502,
    );
  }

  let payload: {
    status?: string;
    result?: { image_url?: string };
    error?: { message?: string } | string;
  };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new BgRemovalProviderError(
      "Bria returned an unreadable response.",
      "INVALID_OUTPUT",
      502,
    );
  }

  if (payload.status === "ERROR" || payload.error) {
    const detail = typeof payload.error === "string" ? payload.error : payload.error?.message;
    throw new BgRemovalProviderError(
      detail?.trim() || "Bria background removal failed.",
      "PROVIDER_ERROR",
      502,
    );
  }

  const imageUrl = payload.result?.image_url;
  if (typeof imageUrl !== "string" || imageUrl.length === 0) {
    throw new BgRemovalProviderError(
      "Bria returned no result image URL.",
      "INVALID_OUTPUT",
      502,
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(imageUrl);
  } catch {
    throw new BgRemovalProviderError(
      "Bria returned an invalid result image URL.",
      "INVALID_OUTPUT",
      502,
    );
  }
  if (parsedUrl.protocol !== "https:") {
    throw new BgRemovalProviderError(
      "Bria result image URL must use HTTPS.",
      "INVALID_OUTPUT",
      502,
    );
  }

  let imageResponse: Response;
  try {
    imageResponse = await fetch(parsedUrl.toString(), {
      signal: AbortSignal.timeout(BRIA_DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new BgRemovalProviderError(
        "Timed out downloading the Bria result image.",
        "TIMEOUT",
        504,
      );
    }
    throw new BgRemovalProviderError(
      "Failed to download the Bria result image.",
      "PROVIDER_ERROR",
      502,
    );
  }

  if (!imageResponse.ok) {
    throw new BgRemovalProviderError(
      "Failed to download the Bria result image.",
      "PROVIDER_ERROR",
      502,
    );
  }

  const out = new Uint8Array(await imageResponse.arrayBuffer());
  if (!isPngBytes(out)) {
    throw new BgRemovalProviderError(
      "Bria returned an invalid PNG response.",
      "INVALID_OUTPUT",
      502,
    );
  }
  return out;
}

/**
 * Self-hosted rembg provider (Phase 6).
 *
 * Posts the subject image as multipart/form-data to `{REMBG_API_URL}/api/remove`
 * with the image under the field `file` and the model sent explicitly (rembg's
 * own built-in default is a different model). The response is a transparent PNG
 * that is validated for signature, dimensions and an alpha channel before use.
 */
const REMBG_REMOVE_PATH = "/api/remove";
const REMBG_ERROR_BODY_MAX_LENGTH = 500;

/** Validates a provider's PNG output: signature, dimensions and an alpha channel. */
async function assertTransparentPng(bytes: Uint8Array, providerLabel: string): Promise<void> {
  if (!isPngBytes(bytes)) {
    throw new BgRemovalProviderError(
      `The ${providerLabel} service did not return a valid PNG image.`,
      "INVALID_OUTPUT",
      502,
    );
  }

  let metadata;
  try {
    metadata = await sharp(Buffer.from(bytes)).metadata();
  } catch {
    throw new BgRemovalProviderError(
      `The ${providerLabel} service returned an unreadable PNG image.`,
      "INVALID_OUTPUT",
      502,
    );
  }

  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new BgRemovalProviderError(
      `The ${providerLabel} service returned an image with invalid dimensions.`,
      "INVALID_OUTPUT",
      502,
    );
  }

  if (!metadata.hasAlpha) {
    throw new BgRemovalProviderError(
      `The ${providerLabel} service returned an image without a transparent alpha channel.`,
      "INVALID_OUTPUT",
      502,
    );
  }
}

async function callRembgService(
  apiUrl: string,
  model: string,
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
): Promise<Uint8Array> {
  const endpoint = `${apiUrl.replace(/\/+$/, "")}${REMBG_REMOVE_PATH}`;

  const form = new FormData();
  // rembg expects the multipart image field to be named "file".
  form.append("file", toBlob(bytes, mimeType), filename);
  // Always send the model explicitly: rembg's built-in default is not birefnet.
  form.append("model", model);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(env.rembgTimeoutMs),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new BgRemovalProviderError(
        "The rembg background removal service timed out. Please try again with a smaller image.",
        "TIMEOUT",
        504,
      );
    }
    throw new BgRemovalProviderError(
      "Could not reach the rembg background removal service.",
      "PROVIDER_ERROR",
      502,
    );
  }

  if (!response.ok) {
    const rawBody = await response.text().catch(() => "");
    console.error("[bgbae-api][rembg] non-success response", {
      endpoint,
      status: response.status,
      body: rawBody.slice(0, REMBG_ERROR_BODY_MAX_LENGTH),
    });

    throw new BgRemovalProviderError(
      `The rembg service returned an error (HTTP ${response.status}).`,
      "PROVIDER_ERROR",
      response.status >= 500 ? 502 : response.status,
    );
  }

  const out = new Uint8Array(await response.arrayBuffer());
  await assertTransparentPng(out, "rembg");
  return out;
}

/**
 * Knockout API provider (useknockout.com) — Phase 7.
 *
 * Posts the subject image as multipart/form-data to `{KNOCKOUT_API_URL}/remove`
 * with the image under the field `file`, authenticated with a Bearer token. The
 * response is a transparent PNG, validated with Sharp before use. The token is
 * read server-side only and is never logged or returned to a client.
 */
const KNOCKOUT_REMOVE_PATH = "/remove";
const KNOCKOUT_ERROR_BODY_MAX_LENGTH = 500;

/** Maps an upstream Knockout HTTP status to a clear, secret-free message. */
function knockoutErrorMessage(status: number): string {
  switch (status) {
    case 401:
      return "Knockout rejected the API token. Check KNOCKOUT_TOKEN.";
    case 403:
      return "Knockout denied access to this resource.";
    case 402:
      return "Knockout reported that the account quota is exhausted.";
    case 429:
      return "Knockout rate limit reached. Please try again shortly.";
    case 400:
    case 422:
      return "Knockout rejected the request (invalid image or parameters).";
    default:
      return `The Knockout service returned an error (HTTP ${status}).`;
  }
}

async function callKnockoutApi(
  apiUrl: string,
  token: string,
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
): Promise<Uint8Array> {
  const endpoint = `${apiUrl.replace(/\/+$/, "")}${KNOCKOUT_REMOVE_PATH}`;

  const form = new FormData();
  // Knockout expects the multipart image field to be named "file".
  form.append("file", toBlob(bytes, mimeType), filename);
  // Request a transparent PNG when the endpoint supports the format hint.
  form.append("format", "png");

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      // Only the Authorization header is set; fetch generates the multipart
      // Content-Type + boundary for the FormData body automatically.
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(env.knockoutTimeoutMs),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new BgRemovalProviderError(
        "The Knockout background removal service timed out. Please try again with a smaller image.",
        "TIMEOUT",
        504,
      );
    }
    throw new BgRemovalProviderError(
      "Could not reach the Knockout background removal service.",
      "PROVIDER_ERROR",
      502,
    );
  }

  if (!response.ok) {
    // Read a short, secret-free snippet for diagnostics — never the image body
    // and never the request headers (which carry the token).
    const rawBody = await response.text().catch(() => "");
    console.error("[bgbae-api][knockout] non-success response", {
      endpoint,
      status: response.status,
      body: rawBody.slice(0, KNOCKOUT_ERROR_BODY_MAX_LENGTH),
    });

    throw new BgRemovalProviderError(
      knockoutErrorMessage(response.status),
      "PROVIDER_ERROR",
      response.status === 402 || response.status === 429 ? response.status : 502,
    );
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const out = new Uint8Array(await response.arrayBuffer());

  if (!contentType.startsWith("image/") && !isPngBytes(out)) {
    throw new BgRemovalProviderError(
      "Knockout returned an unexpected (non-image) response.",
      "INVALID_OUTPUT",
      502,
    );
  }

  await assertTransparentPng(out, "Knockout");
  return out;
}

export type RemovalResult = {
  pngBytes: Uint8Array;
  provider: ProviderName;
  processingMs: number;
};

export async function processBackgroundRemoval(params: {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
}): Promise<RemovalResult> {
  const capabilities = getBackendCapabilities();
  if (!capabilities.configured || !capabilities.provider) {
    throw new BgRemovalConfigError(
      "Background removal API credentials are not configured on the server yet.",
      capabilities.missingEnvVars,
    );
  }

  const provider = capabilities.provider;
  const start = Date.now();
  let tempAsset: CloudinaryAsset | null = null;

  try {
    if (isCloudinaryConfigured() && provider === "n8n") {
      tempAsset = await uploadImage({
        bytes: params.bytes,
        mimeType: params.mimeType,
        filename: params.filename,
        folder: TEMP_UPLOAD_FOLDER,
      });
    }

    const pngBytes =
      provider === "n8n"
        ? await callN8nWebhook(
            env.n8nWebhookUrl!,
            params.bytes,
            params.mimeType,
            params.filename,
            tempAsset?.secureUrl,
          )
        : provider === "removebg"
          ? await callRemoveBgApi(
              env.removeBgApiKey!,
              params.bytes,
              params.mimeType,
              params.filename,
            )
          : provider === "rembg"
            ? await callRembgService(
                env.rembgApiUrl!,
                env.rembgModel,
                params.bytes,
                params.mimeType,
                params.filename,
              )
            : provider === "knockout"
              ? await callKnockoutApi(
                  env.knockoutApiUrl!,
                  env.knockoutToken!,
                  params.bytes,
                  params.mimeType,
                  params.filename,
                )
              : await callBriaRmbg(env.briaApiToken!, params.bytes);

    return { pngBytes, provider, processingMs: Date.now() - start };
  } finally {
    if (tempAsset) {
      await destroyImage(tempAsset.publicId);
    }
  }
}
