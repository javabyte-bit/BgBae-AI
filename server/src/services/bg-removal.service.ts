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

import { env } from "../config/env.js";
import {
  TEMP_UPLOAD_FOLDER,
  destroyImage,
  isCloudinaryConfigured,
  uploadImage,
  type CloudinaryAsset,
} from "./cloudinary.service.js";

export type ProviderName = "n8n" | "removebg";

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

  const provider: ProviderName | null = n8nUrl ? "n8n" : removeBgKey ? "removebg" : null;
  const missingEnvVars: string[] = [];

  if (!provider) {
    missingEnvVars.push("N8N_WEBHOOK_URL (or REMOVE_BG_API_KEY)");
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
        : await callRemoveBgApi(
            env.removeBgApiKey!,
            params.bytes,
            params.mimeType,
            params.filename,
          );

    return { pngBytes, provider, processingMs: Date.now() - start };
  } finally {
    if (tempAsset) {
      await destroyImage(tempAsset.publicId);
    }
  }
}
