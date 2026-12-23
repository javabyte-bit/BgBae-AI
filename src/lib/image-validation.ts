export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
] as const;

export const ALLOWED_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"] as const;

export type ValidationErrorCode = "EMPTY_FILE" | "INVALID_TYPE" | "FILE_TOO_LARGE";

export type FileValidationResult =
  | { ok: true; mimeType: string; extension: string }
  | { ok: false; code: ValidationErrorCode; message: string };

export function getFileExtension(filename: string): string {
  const dotIndex = filename.lastIndexOf(".");
  if (dotIndex === -1) return "";
  return filename.slice(dotIndex).toLowerCase();
}

export function validateImageFileMeta(file: {
  name: string;
  size: number;
  type: string;
}): FileValidationResult {
  if (!file || file.size <= 0) {
    return {
      ok: false,
      code: "EMPTY_FILE",
      message: "This file appears to be empty. Please choose another image.",
    };
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      code: "FILE_TOO_LARGE",
      message: `Image is ${formatBytes(file.size)}. Maximum allowed size is 10 MB.`,
    };
  }

  const normalizedType = file.type.toLowerCase();
  const ext = getFileExtension(file.name);
  const typeAllowed = (ALLOWED_MIME_TYPES as readonly string[]).includes(normalizedType);
  const extAllowed = (ALLOWED_EXTENSIONS as readonly string[]).includes(ext);

  if (!typeAllowed && !extAllowed) {
    return {
      ok: false,
      code: "INVALID_TYPE",
      message: "Unsupported file format. Please upload a JPG, JPEG, PNG, or WebP image.",
    };
  }

  const inferredMime = typeAllowed
    ? normalizedType === "image/jpg"
      ? "image/jpeg"
      : normalizedType
    : ext === ".png"
      ? "image/png"
      : ext === ".webp"
        ? "image/webp"
        : "image/jpeg";

  return {
    ok: true,
    mimeType: inferredMime,
    extension: extAllowed ? ext : inferredMime === "image/png" ? ".png" : inferredMime === "image/webp" ? ".webp" : ".jpg",
  };
}

/**
 * Verifies actual file magic bytes server-side so renamed non-image files are rejected.
 */
export function detectImageSignature(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP: RIFF????WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

export function sanitizeDownloadFilename(originalName: string): string {
  const base = originalName.replace(/\.[^/.]+$/, "").trim();
  const safe = base
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return `${safe || "bgbae-image"}-no-bg.png`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
