/**
 * Server-only background removal orchestrator.
 * NEVER import this module from client components.
 *
 * Architecture:
 *   React frontend -> /api/remove-background -> (optional temp Cloudinary)
 *     -> n8n webhook (primary) OR remove.bg API (fallback)
 *     -> transparent PNG bytes -> preview & download
 *
 * All temporary Cloudinary uploads are destroyed inside `finally {}`.
 */

export type ProviderName = "n8n" | "removebg";

export interface BackendCapabilities {
  configured: boolean;
  provider: ProviderName | null;
  cloudinaryConfigured: boolean;
  supabaseConfigured: boolean;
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

function getEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : undefined;
}

export function getBackendCapabilities(): BackendCapabilities {
  const n8nUrl = getEnv("N8N_WEBHOOK_URL");
  const removeBgKey = getEnv("REMOVE_BG_API_KEY");
  const cloudinaryConfigured = Boolean(
    getEnv("CLOUDINARY_CLOUD_NAME") &&
      getEnv("CLOUDINARY_API_KEY") &&
      getEnv("CLOUDINARY_API_SECRET"),
  );
  const supabaseConfigured = Boolean(
    getEnv("SUPABASE_URL") && getEnv("SUPABASE_SERVICE_ROLE_KEY"),
  );

  const provider: ProviderName | null = n8nUrl ? "n8n" : removeBgKey ? "removebg" : null;
  const missingEnvVars: string[] = [];

  if (!provider) {
    missingEnvVars.push("N8N_WEBHOOK_URL (or REMOVE_BG_API_KEY)");
  }

  return {
    configured: provider !== null,
    provider,
    cloudinaryConfigured,
    supabaseConfigured,
    missingEnvVars,
  };
}

async function sha1Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-1", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

interface TempCloudinaryAsset {
  publicId: string;
  secureUrl: string;
}

async function uploadTempToCloudinary(
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
): Promise<TempCloudinaryAsset | null> {
  const cloudName = getEnv("CLOUDINARY_CLOUD_NAME");
  const apiKey = getEnv("CLOUDINARY_API_KEY");
  const apiSecret = getEnv("CLOUDINARY_API_SECRET");

  if (!cloudName || !apiKey || !apiSecret) return null;

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const folder = "bgbae-temp";
  const signPayload = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
  const signature = await sha1Hex(signPayload);

  const form = new FormData();
  form.append(
    "file",
    new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: mimeType,
    }),
    filename,
  );
  form.append("api_key", apiKey);
  form.append("timestamp", timestamp);
  form.append("folder", folder);
  form.append("signature", signature);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(25_000),
  });

  if (!res.ok) {
    console.warn(`[Cloudinary] Temp upload failed (${res.status}); continuing with direct upload.`);
    return null;
  }

  const json = (await res.json()) as { public_id?: string; secure_url?: string };
  if (!json.public_id || !json.secure_url) return null;

  return { publicId: json.public_id, secureUrl: json.secure_url };
}

async function destroyTempCloudinaryAsset(publicId: string): Promise<void> {
  const cloudName = getEnv("CLOUDINARY_CLOUD_NAME");
  const apiKey = getEnv("CLOUDINARY_API_KEY");
  const apiSecret = getEnv("CLOUDINARY_API_SECRET");
  if (!cloudName || !apiKey || !apiSecret) return;

  try {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = await sha1Hex(`public_id=${publicId}&timestamp=${timestamp}${apiSecret}`);
    const form = new FormData();
    form.append("public_id", publicId);
    form.append("api_key", apiKey);
    form.append("timestamp", timestamp);
    form.append("signature", signature);

    await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.warn("[Cloudinary] Cleanup warning:", error);
  }
}

function decodeBase64ToBytes(raw: string): Uint8Array {
  const stripped = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim();
  const binary = atob(stripped);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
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

async function callN8nWebhook(
  webhookUrl: string,
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
  tempImageUrl?: string,
): Promise<Uint8Array> {
  const secret = getEnv("N8N_WEBHOOK_SECRET");
  const headers = new Headers();
  if (secret) {
    headers.set("X-BgBae-Secret", secret);
  }

  const form = new FormData();
  form.append(
    "image",
    new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: mimeType,
    }),
    filename,
  );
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
    if (error instanceof DOMException && error.name === "TimeoutError") {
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
        throw new BgRemovalProviderError("The webhook returned an invalid resultUrl.", "INVALID_OUTPUT", 502);
      }
      if (parsedUrl.protocol !== "https:") {
        throw new BgRemovalProviderError("Result URL from webhook must use HTTPS.", "INVALID_OUTPUT", 502);
      }
      const imgRes = await fetch(parsedUrl.toString(), { signal: AbortSignal.timeout(25_000) });
      if (!imgRes.ok) {
        throw new BgRemovalProviderError("Failed to download processed image from webhook resultUrl.", "PROVIDER_ERROR", 502);
      }
      const buf = new Uint8Array(await imgRes.arrayBuffer());
      if (!isPngBytes(buf)) {
        throw new BgRemovalProviderError("Downloaded webhook image is not a valid PNG.", "INVALID_OUTPUT", 502);
      }
      return buf;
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
  form.append(
    "image_file",
    new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: mimeType,
    }),
    filename,
  );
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
    if (error instanceof DOMException && error.name === "TimeoutError") {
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
    throw new BgRemovalProviderError("Provider returned an invalid PNG response.", "INVALID_OUTPUT", 502);
  }
  return out;
}

export async function processBackgroundRemoval(params: {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
}): Promise<{ pngBytes: Uint8Array; provider: ProviderName; processingMs: number }> {
  const capabilities = getBackendCapabilities();
  if (!capabilities.configured || !capabilities.provider) {
    throw new BgRemovalConfigError(
      "Background removal API credentials are not configured on the server yet.",
      capabilities.missingEnvVars,
    );
  }

  const start = Date.now();
  let tempAsset: TempCloudinaryAsset | null = null;

  try {
    if (capabilities.cloudinaryConfigured && capabilities.provider === "n8n") {
      tempAsset = await uploadTempToCloudinary(params.bytes, params.mimeType, params.filename);
    }

    const pngBytes =
      capabilities.provider === "n8n"
        ? await callN8nWebhook(
            getEnv("N8N_WEBHOOK_URL")!,
            params.bytes,
            params.mimeType,
            params.filename,
            tempAsset?.secureUrl,
          )
        : await callRemoveBgApi(
            getEnv("REMOVE_BG_API_KEY")!,
            params.bytes,
            params.mimeType,
            params.filename,
          );

    return {
      pngBytes,
      provider: capabilities.provider,
      processingMs: Date.now() - start,
    };
  } finally {
    if (tempAsset) {
      await destroyTempCloudinaryAsset(tempAsset.publicId);
    }
  }
}
