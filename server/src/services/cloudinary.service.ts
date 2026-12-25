/**
 * Cloudinary storage for processed images.
 *
 * The original TanStack app talked to Cloudinary over its REST API with a
 * hand-rolled SHA-1 signature. That approach is kept here (no SDK dependency)
 * and extended with a permanent `uploadResult` used to persist each finished
 * image, plus the signed upload/destroy pair the background-removal flow needs.
 */

import { createHash } from "node:crypto";

import { env } from "../config/env.js";

export const TEMP_UPLOAD_FOLDER = "bgbae-temp";
export const RESULT_FOLDER = "bgbae-results";

export type CloudinaryAsset = {
  publicId: string;
  secureUrl: string;
};

export function isCloudinaryConfigured(): boolean {
  return Boolean(env.cloudinaryCloudName && env.cloudinaryApiKey && env.cloudinaryApiSecret);
}

function sha1Hex(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

function cloudinaryEndpoint(resource: "image/upload" | "image/destroy"): string | null {
  if (!isCloudinaryConfigured()) return null;
  return `https://api.cloudinary.com/v1_1/${env.cloudinaryCloudName}/${resource}`;
}

/** Signs and uploads bytes; returns `null` (never throws) when unconfigured or on failure. */
export async function uploadImage(params: {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
  folder: string;
}): Promise<CloudinaryAsset | null> {
  const endpoint = cloudinaryEndpoint("image/upload");
  const apiSecret = env.cloudinaryApiSecret;
  if (!endpoint || !apiSecret || !env.cloudinaryApiKey) return null;

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = sha1Hex(`folder=${params.folder}&timestamp=${timestamp}${apiSecret}`);

  const form = new FormData();
  form.append("file", new Blob([toArrayBuffer(params.bytes)], { type: params.mimeType }), params.filename);
  form.append("api_key", env.cloudinaryApiKey);
  form.append("timestamp", timestamp);
  form.append("folder", params.folder);
  form.append("signature", signature);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(25_000),
    });

    if (!response.ok) {
      console.warn(`[Cloudinary] Upload failed (HTTP ${response.status}); continuing without storage.`);
      return null;
    }

    const json = (await response.json()) as { public_id?: string; secure_url?: string };
    if (!json.public_id || !json.secure_url) return null;

    return { publicId: json.public_id, secureUrl: json.secure_url };
  } catch (error) {
    console.warn("[Cloudinary] Upload error:", error);
    return null;
  }
}

/** Best-effort delete; never throws so it is safe to call from a `finally` block. */
export async function destroyImage(publicId: string): Promise<void> {
  const endpoint = cloudinaryEndpoint("image/destroy");
  const apiSecret = env.cloudinaryApiSecret;
  if (!endpoint || !apiSecret || !env.cloudinaryApiKey) return;

  try {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = sha1Hex(`public_id=${publicId}&timestamp=${timestamp}${apiSecret}`);

    const form = new FormData();
    form.append("public_id", publicId);
    form.append("api_key", env.cloudinaryApiKey);
    form.append("timestamp", timestamp);
    form.append("signature", signature);

    await fetch(endpoint, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.warn("[Cloudinary] Cleanup warning:", error);
  }
}

/** Copies an incoming Uint8Array into a standalone ArrayBuffer for the fetch body. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}
