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

export type CompositeOutputFormat = "png" | "jpeg";

export interface CompositeTransform {
  /** Proportional fit scale relative to background canvas (0.2 to 1.8). */
  scale: number;
  /** Horizontal offset as percentage of canvas width (-100 to 100). */
  offsetX: number;
  /** Vertical offset as percentage of canvas height (-100 to 100). */
  offsetY: number;
  /** Rotation in degrees (-180 to 180). */
  rotation: number;
  /** Soft drop shadow intensity (0 to 100). */
  shadowIntensity: number;
  /** Foreground RGB brightness shift (-100 darker to 100 brighter). Alpha untouched. */
  brightness: number;
  /** Foreground RGB contrast shift (-100 flat to 100 punchy). Alpha untouched. */
  contrast: number;
}

export const DEFAULT_COMPOSITE_TRANSFORM: CompositeTransform = {
  scale: 0.78,
  offsetX: 0,
  offsetY: 0,
  rotation: 0,
  shadowIntensity: 28,
  brightness: 0,
  contrast: 0,
};

/**
 * In-place RGB brightness/contrast for RGBA pixel buffers. Single source of truth so
 * the live preview, the PNG/JPEG export, and the Sharp server path all agree.
 *
 * - `brightness` (-100..100) is an additive shift of every RGB channel (±255 max).
 * - `contrast` (-100..100) scales the deviation from mid-grey 128: factor `1 + c/100`
 *   (0 = flat grey at -100, 1 = unchanged at 0, 2 = doubled at +100).
 * - The alpha channel is NEVER touched — including on fully transparent pixels, whose
 *   RGB is left alone so no colour can bleed out of otherwise invisible edges.
 */
export function applyBrightnessContrastToPixels(
  data: Uint8ClampedArray | Uint8Array,
  brightness: number,
  contrast: number,
): void {
  const b = (Number.isFinite(brightness) ? Math.max(-100, Math.min(100, brightness)) : 0) * 2.55;
  const c = Number.isFinite(contrast) ? Math.max(-100, Math.min(100, contrast)) : 0;
  if (b === 0 && c === 0) return;
  const factor = 1 + c / 100;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    // Clamp explicitly so the result is identical whether the buffer is a
    // Uint8ClampedArray (canvas/ImageData) or a plain Uint8Array/Buffer (Sharp raw).
    data[i] = Math.max(0, Math.min(255, (data[i]! - 128) * factor + 128 + b));
    data[i + 1] = Math.max(0, Math.min(255, (data[i + 1]! - 128) * factor + 128 + b));
    data[i + 2] = Math.max(0, Math.min(255, (data[i + 2]! - 128) * factor + 128 + b));
  }
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function clampCompositeTransform(
  partial: Partial<CompositeTransform>,
): CompositeTransform {
  return {
    scale: clampNumber(
      partial.scale ?? DEFAULT_COMPOSITE_TRANSFORM.scale,
      0.2,
      1.8,
      DEFAULT_COMPOSITE_TRANSFORM.scale,
    ),
    offsetX: clampNumber(
      partial.offsetX ?? DEFAULT_COMPOSITE_TRANSFORM.offsetX,
      -100,
      100,
      DEFAULT_COMPOSITE_TRANSFORM.offsetX,
    ),
    offsetY: clampNumber(
      partial.offsetY ?? DEFAULT_COMPOSITE_TRANSFORM.offsetY,
      -100,
      100,
      DEFAULT_COMPOSITE_TRANSFORM.offsetY,
    ),
    rotation: clampNumber(
      partial.rotation ?? DEFAULT_COMPOSITE_TRANSFORM.rotation,
      -180,
      180,
      DEFAULT_COMPOSITE_TRANSFORM.rotation,
    ),
    shadowIntensity: clampNumber(
      partial.shadowIntensity ?? DEFAULT_COMPOSITE_TRANSFORM.shadowIntensity,
      0,
      100,
      DEFAULT_COMPOSITE_TRANSFORM.shadowIntensity,
    ),
    brightness: clampNumber(
      partial.brightness ?? DEFAULT_COMPOSITE_TRANSFORM.brightness,
      -100,
      100,
      DEFAULT_COMPOSITE_TRANSFORM.brightness,
    ),
    contrast: clampNumber(
      partial.contrast ?? DEFAULT_COMPOSITE_TRANSFORM.contrast,
      -100,
      100,
      DEFAULT_COMPOSITE_TRANSFORM.contrast,
    ),
  };
}

/** Neutral dark tint used for the drop shadow (a hint of warmth reads more natural). */
export const COMPOSITE_SHADOW_RGB = { r: 18, g: 14, b: 14 } as const;

export interface CompositeShadowParams {
  /** Canvas `shadowBlur` in device pixels (≈ 2× the Gaussian sigma Sharp expects). */
  blur: number;
  offsetX: number;
  offsetY: number;
  /** Peak shadow alpha, 0–1. */
  opacity: number;
  /** Ready-to-use `rgba(...)` fill with the opacity already applied. */
  color: string;
}

/**
 * Single source of truth for the foreground drop shadow so the live preview, the
 * PNG/JPEG export, and the Sharp server render all look identical at a given intensity.
 *
 * Blur, offset AND opacity all scale with intensity — increasing only the opacity
 * (or only the blur) produces a shadow that is either invisible next to the opaque
 * subject or an artificial blur smear. Returns `null` at 0% so no shadow is drawn.
 */
export function computeCompositeShadow(
  canvasWidth: number,
  canvasHeight: number,
  shadowIntensity: number,
): CompositeShadowParams | null {
  const safeIntensity = Number.isFinite(shadowIntensity) ? shadowIntensity : 0;
  const s = Math.max(0, Math.min(100, safeIntensity)) / 100;
  if (s <= 0) return null;

  const ref = Math.max(1, Math.min(canvasWidth || 1, canvasHeight || 1));

  // Soft and tight when subtle, larger and darker as intensity rises (capped so it
  // never turns into a shapeless smear or clips excessively at the canvas edges).
  const blur = Math.max(2, Math.min(ref * 0.12, ref * (0.01 + 0.045 * s)));
  const offsetY = Math.round(ref * (0.004 + 0.028 * s));
  // Gently concave curve: 25% is a soft-but-present shadow, 100% reads clearly
  // strong. A steeper (exponent > 1) curve made the low end vanish against the
  // opaque subject, which is exactly why the slider felt unresponsive.
  const opacity = Math.max(0, Math.min(0.68, 0.62 * Math.pow(s, 0.75)));

  return {
    blur,
    offsetX: 0,
    offsetY,
    opacity,
    color: `rgba(${COMPOSITE_SHADOW_RGB.r}, ${COMPOSITE_SHADOW_RGB.g}, ${COMPOSITE_SHADOW_RGB.b}, ${opacity.toFixed(3)})`,
  };
}

export function parseCompositeTransformFromFormData(formData: FormData): CompositeTransform {
  const num = (key: string): number | undefined => {
    const raw = formData.get(key);
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  };

  return clampCompositeTransform({
    scale: num("scale") ?? DEFAULT_COMPOSITE_TRANSFORM.scale,
    offsetX: num("offsetX") ?? DEFAULT_COMPOSITE_TRANSFORM.offsetX,
    offsetY: num("offsetY") ?? DEFAULT_COMPOSITE_TRANSFORM.offsetY,
    rotation: num("rotation") ?? DEFAULT_COMPOSITE_TRANSFORM.rotation,
    shadowIntensity: num("shadowIntensity") ?? DEFAULT_COMPOSITE_TRANSFORM.shadowIntensity,
    brightness: num("brightness") ?? DEFAULT_COMPOSITE_TRANSFORM.brightness,
    contrast: num("contrast") ?? DEFAULT_COMPOSITE_TRANSFORM.contrast,
  });
}

export function sanitizeCompositeFilename(
  subjectName: string,
  format: CompositeOutputFormat,
): string {
  const base = subjectName.replace(/\.[^/.]+$/, "").trim();
  const safe = base
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  const ext = format === "jpeg" ? "jpg" : "png";
  return `${safe || "bgbae-image"}-replaced.${ext}`;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
