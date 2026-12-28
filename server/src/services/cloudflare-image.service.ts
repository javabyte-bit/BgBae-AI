import sharp from "sharp";

import { detectImageSignature } from "../lib/image-validation.js";

export const DEFAULT_CLOUDFLARE_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
const CLOUDFLARE_API_ROOT = "https://api.cloudflare.com/client/v4/accounts";
const REQUEST_TIMEOUT_MS = 90_000;
const MAX_PROMPT_LENGTH = 2048;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;

export type CloudflareImageConfig = {
  accountId?: string;
  apiToken?: string;
  model: string;
};

export type GeneratedImage = {
  bytes: Buffer;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
};

export class CloudflareImageError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly code: string,
    readonly missingEnvVars: string[] = [],
  ) {
    super(message);
    this.name = "CloudflareImageError";
  }
}

function cloudflareMessage(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const errors = (payload as Record<string, unknown>)["errors"];
  if (!Array.isArray(errors)) return "";
  return errors
    .map((entry) => (entry && typeof entry === "object" ? (entry as Record<string, unknown>)["message"] : null))
    .filter((message): message is string => typeof message === "string")
    .join(" ");
}

function parseImageBase64(value: unknown): Buffer {
  if (typeof value !== "string" || value.length === 0 || value.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8) {
    throw new CloudflareImageError("Cloudflare returned no usable image. Please try again.", 502, "AI_INVALID_IMAGE");
  }
  const normalized = value.replace(/\s/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized)) {
    throw new CloudflareImageError("Cloudflare returned an invalid image. Please try again.", 502, "AI_INVALID_IMAGE");
  }
  const bytes = Buffer.from(normalized, "base64");
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
    throw new CloudflareImageError("The generated image is too large to use.", 502, "AI_INVALID_IMAGE");
  }
  return bytes;
}

/** Calls Cloudflare Workers AI, validates the encoded image, and returns image bytes. */
export async function generateCloudflareImage(
  prompt: string,
  config: CloudflareImageConfig,
  fetcher: typeof fetch = fetch,
  externalSignal?: AbortSignal,
): Promise<GeneratedImage> {
  const cleanPrompt = prompt.trim();
  if (cleanPrompt.length < 3 || cleanPrompt.length > MAX_PROMPT_LENGTH) {
    throw new CloudflareImageError("Enter a prompt between 3 and 2,048 characters.", 400, "AI_INVALID_PROMPT");
  }

  const missingEnvVars = [
    ...(!config.accountId ? ["CLOUDFLARE_ACCOUNT_ID"] : []),
    ...(!config.apiToken ? ["CLOUDFLARE_API_TOKEN"] : []),
  ];
  if (missingEnvVars.length > 0) {
    throw new CloudflareImageError(
      "AI background generation needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in the server environment.",
      503,
      "AI_NOT_CONFIGURED",
      missingEnvVars,
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const abortFromCaller = () => controller.abort();
  if (externalSignal?.aborted) controller.abort();
  externalSignal?.addEventListener("abort", abortFromCaller, { once: true });
  let response: Response;
  try {
    response = await fetcher(
      `${CLOUDFLARE_API_ROOT}/${encodeURIComponent(config.accountId!)}/ai/run/${config.model}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: cleanPrompt, steps: 4 }),
        signal: controller.signal,
      },
    );
  } catch (error) {
    clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", abortFromCaller);
    const isAbortError =
      typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
    if (externalSignal?.aborted) {
      throw new CloudflareImageError("Image generation was cancelled.", 499, "AI_CANCELLED");
    }
    if (controller.signal.aborted || isAbortError) {
      throw new CloudflareImageError("Image generation timed out. Please try again.", 504, "AI_TIMEOUT");
    }
    throw new CloudflareImageError("Could not reach Cloudflare Workers AI. Please try again.", 502, "AI_UNAVAILABLE");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    clearTimeout(timeout);
    const isAbortError =
      typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
    if (externalSignal?.aborted) {
      throw new CloudflareImageError("Image generation was cancelled.", 499, "AI_CANCELLED");
    }
    if (controller.signal.aborted || isAbortError) {
      throw new CloudflareImageError("Image generation timed out. Please try again.", 504, "AI_TIMEOUT");
    }
    throw new CloudflareImageError("Cloudflare returned an unreadable response. Please try again.", 502, "AI_INVALID_RESPONSE");
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", abortFromCaller);
  }

  if (!response.ok) {
    if (response.status === 429) {
      throw new CloudflareImageError("Cloudflare is receiving too many generation requests. Please wait and try again.", 429, "AI_PROVIDER_RATE_LIMITED");
    }
    const providerMessage = cloudflareMessage(payload).toLowerCase();
    if (response.status === 402 || /quota|neurons exhausted|insufficient credits/.test(providerMessage)) {
      throw new CloudflareImageError("Cloudflare Workers AI quota is exhausted. Please try again later.", 402, "AI_QUOTA_EXHAUSTED");
    }
    if (response.status === 401 || response.status === 403) {
      throw new CloudflareImageError("Cloudflare rejected the server credentials. Check the Workers AI API token permissions.", 503, "AI_CREDENTIALS_REJECTED");
    }
    throw new CloudflareImageError("Cloudflare could not generate this image. Please try again.", 502, "AI_PROVIDER_ERROR");
  }

  if (payload && typeof payload === "object" && (payload as Record<string, unknown>)["success"] === false) {
    const providerMessage = cloudflareMessage(payload).toLowerCase();
    if (/quota|neurons exhausted|insufficient credits/.test(providerMessage)) {
      throw new CloudflareImageError("Cloudflare Workers AI quota is exhausted. Please try again later.", 402, "AI_QUOTA_EXHAUSTED");
    }
    throw new CloudflareImageError("Cloudflare could not generate this image. Please try again.", 502, "AI_PROVIDER_ERROR");
  }

  const result = payload && typeof payload === "object"
    ? (payload as Record<string, unknown>)["result"]
    : null;
  const imageBase64 = result && typeof result === "object"
    ? (result as Record<string, unknown>)["image"]
    : null;
  const bytes = parseImageBase64(imageBase64);
  const mimeType = detectImageSignature(bytes);
  if (!mimeType) {
    throw new CloudflareImageError("Cloudflare returned an unsupported image format.", 502, "AI_INVALID_IMAGE");
  }

  let metadata: sharp.Metadata;
  try {
    const image = sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: "error" }).timeout({ seconds: 30 });
    metadata = await image.metadata();
    // Metadata alone only checks the header. stats() forces a full decode so a
    // truncated or otherwise damaged provider payload is rejected before it is sent.
    await image.stats();
  } catch {
    throw new CloudflareImageError("Cloudflare returned a damaged image. Please try again.", 502, "AI_INVALID_IMAGE");
  }
  if (!metadata.width || !metadata.height || metadata.width * metadata.height > MAX_IMAGE_PIXELS) {
    throw new CloudflareImageError("Cloudflare returned an image with invalid dimensions.", 502, "AI_INVALID_IMAGE");
  }

  return { bytes, mimeType, width: metadata.width, height: metadata.height };
}
