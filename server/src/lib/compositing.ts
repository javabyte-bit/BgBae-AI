/**
 * Server-side image compositing engine backed by Sharp (libvips).
 *
 * Ported from the original TanStack implementation
 * (`src/lib/compositing.server.ts`). The runtime-detection dance that existed to
 * survive a Cloudflare Workers build is unnecessary here: the Express API only
 * ever runs on Node.js, so Sharp is imported directly.
 */

import sharp from "sharp";

import {
  applyColorAdjustmentsToPixels,
  clampCompositeTransform,
  COMPOSITE_SHADOW_RGB,
  computeCompositeShadow,
  type CompositeOutputFormat,
  type CompositeTransform,
} from "./image-validation.js";

export const MAX_COMPOSITE_DIMENSION = 4096;
export const MAX_INPUT_PIXELS = 40_000_000; // 40 MP decompression-bomb guard
export const DEFAULT_JPEG_QUALITY = 92;

export type CompositingErrorCode =
  | "RUNTIME_UNSUPPORTED"
  | "INVALID_IMAGE"
  | "COMPOSITING_FAILED";

export class CompositingError extends Error {
  readonly code: CompositingErrorCode;
  readonly statusCode: number;

  constructor(message: string, code: CompositingErrorCode, statusCode = 500) {
    super(message);
    this.name = "CompositingError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function isSharpAvailable(): boolean {
  return true;
}

/**
 * Clips a foreground layer to the visible region of a canvas so Sharp's
 * `.composite()` never throws when a user shifts/rotates a subject past an edge.
 */
async function clipLayerToCanvas(
  layerBuffer: Buffer,
  canvasWidth: number,
  canvasHeight: number,
  desiredLeft: number,
  desiredTop: number,
): Promise<{ input: Buffer; left: number; top: number } | null> {
  const meta = await sharp(layerBuffer).metadata();
  const lw = meta.width ?? 0;
  const lh = meta.height ?? 0;
  if (lw <= 0 || lh <= 0) return null;

  const srcX = Math.max(0, -desiredLeft);
  const srcY = Math.max(0, -desiredTop);
  const dstX = Math.max(0, desiredLeft);
  const dstY = Math.max(0, desiredTop);

  const visibleW = Math.min(lw - srcX, canvasWidth - dstX);
  const visibleH = Math.min(lh - srcY, canvasHeight - dstY);

  if (visibleW <= 0 || visibleH <= 0) return null;

  if (srcX === 0 && srcY === 0 && visibleW === lw && visibleH === lh) {
    return { input: layerBuffer, left: dstX, top: dstY };
  }

  const clipped = await sharp(layerBuffer)
    .extract({
      left: Math.round(srcX),
      top: Math.round(srcY),
      width: Math.round(visibleW),
      height: Math.round(visibleH),
    })
    .png()
    .toBuffer();

  return { input: clipped, left: Math.round(dstX), top: Math.round(dstY) };
}

export interface CompositeParams {
  subjectPngBytes: Uint8Array;
  backgroundBytes: Uint8Array;
  transform?: Partial<CompositeTransform>;
  outputFormat?: CompositeOutputFormat;
  jpegQuality?: number;
}

export interface CompositeResult {
  bytes: Uint8Array;
  mimeType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  hasAlpha: boolean;
  compositeMs: number;
  engine: "sharp";
}

export async function compositeSubjectOnBackground(
  params: CompositeParams,
): Promise<CompositeResult> {
  const start = Date.now();
  const transform = clampCompositeTransform(params.transform ?? {});
  const outputFormat: CompositeOutputFormat =
    params.outputFormat === "jpeg" ? "jpeg" : "png";
  const jpegQuality = Math.max(
    50,
    Math.min(100, Math.round(params.jpegQuality ?? DEFAULT_JPEG_QUALITY)),
  );

  const bgBuffer: Buffer = Buffer.from(
    params.backgroundBytes.buffer,
    params.backgroundBytes.byteOffset,
    params.backgroundBytes.byteLength,
  );
  const subjectBuffer: Buffer = Buffer.from(
    params.subjectPngBytes.buffer,
    params.subjectPngBytes.byteOffset,
    params.subjectPngBytes.byteLength,
  );

  try {
    // 1. Decode & validate background image (EXIF auto-orient + bounded size)
    let bgMeta;
    try {
      bgMeta = await sharp(bgBuffer, {
        limitInputPixels: MAX_INPUT_PIXELS,
        failOn: "error",
      })
        .rotate()
        .metadata();
    } catch {
      throw new CompositingError(
        "The uploaded background image could not be decoded. Please upload a valid JPG, PNG, or WebP file.",
        "INVALID_IMAGE",
        400,
      );
    }

    if (!bgMeta.width || !bgMeta.height) {
      throw new CompositingError(
        "The background image has invalid dimensions.",
        "INVALID_IMAGE",
        400,
      );
    }

    const normalizedBg = await sharp(bgBuffer, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    })
      .rotate()
      .resize({
        width: MAX_COMPOSITE_DIMENSION,
        height: MAX_COMPOSITE_DIMENSION,
        fit: "inside",
        withoutEnlargement: true,
      })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const canvasWidth = normalizedBg.info.width;
    const canvasHeight = normalizedBg.info.height;
    const bgHadAlpha = Boolean(bgMeta.hasAlpha);

    // 2. Decode & verify transparent subject PNG
    let subjectMeta;
    try {
      subjectMeta = await sharp(subjectBuffer, {
        limitInputPixels: MAX_INPUT_PIXELS,
        failOn: "error",
      }).metadata();
    } catch {
      throw new CompositingError(
        "The transparent subject image returned by the provider could not be decoded.",
        "COMPOSITING_FAILED",
        502,
      );
    }

    const rawSubW = subjectMeta.width ?? 0;
    const rawSubH = subjectMeta.height ?? 0;
    if (rawSubW <= 0 || rawSubH <= 0) {
      throw new CompositingError(
        "The background-removed subject image has invalid dimensions.",
        "COMPOSITING_FAILED",
        502,
      );
    }

    // 3. Scale proportionally to fit background canvas without cropping or distortion
    const baseFitScale = Math.min(canvasWidth / rawSubW, canvasHeight / rawSubH);
    const targetW = Math.max(1, Math.round(rawSubW * baseFitScale * transform.scale));
    const targetH = Math.max(1, Math.round(rawSubH * baseFitScale * transform.scale));

    // 3a. Apply brightness/contrast/tone/warmth to subject RGB channels (alpha preserved)
    //     BEFORE scaling/rotation, matching the client preview and export pipeline.
    let subjectSource: Buffer = subjectBuffer;
    let subjectRaw: { width: number; height: number; channels: 1 | 2 | 3 | 4 } | null = null;
    if (
      transform.brightness !== 0 ||
      transform.contrast !== 0 ||
      transform.tone !== 0 ||
      transform.warmth !== 0
    ) {
      const decoded = await sharp(subjectBuffer, {
        limitInputPixels: MAX_INPUT_PIXELS,
        failOn: "error",
      })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      applyColorAdjustmentsToPixels(decoded.data, {
        brightness: transform.brightness,
        contrast: transform.contrast,
        tone: transform.tone,
        warmth: transform.warmth,
      });
      subjectSource = decoded.data;
      subjectRaw = {
        width: decoded.info.width,
        height: decoded.info.height,
        channels: 4,
      };
    }

    let subjectPipeline = sharp(subjectSource, {
      ...(subjectRaw ? { raw: subjectRaw } : {}),
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    })
      .ensureAlpha()
      .resize({
        width: targetW,
        height: targetH,
        fit: "inside",
        withoutEnlargement: false,
      });

    if (transform.rotation !== 0) {
      subjectPipeline = subjectPipeline.rotate(transform.rotation, {
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      });
    }

    const transformedSubject = await subjectPipeline.png().toBuffer({
      resolveWithObject: true,
    });

    const subW = transformedSubject.info.width;
    const subH = transformedSubject.info.height;

    // 4. Compute centered + offset placement on canvas
    const desiredLeft = Math.round(
      (canvasWidth - subW) / 2 + (transform.offsetX / 100) * canvasWidth,
    );
    const desiredTop = Math.round(
      (canvasHeight - subH) / 2 + (transform.offsetY / 100) * canvasHeight,
    );

    const compositeLayers: Array<{ input: Buffer; left: number; top: number }> = [];

    // 5. Optional soft drop shadow built directly from subject alpha channel.
    //    Shares the exact intensity + blur model with the client preview/export.
    const shadow = computeCompositeShadow(
      canvasWidth,
      canvasHeight,
      transform.shadowIntensity,
      transform.shadowBlur,
    );
    if (shadow) {
      const blurSigma = shadow.blur <= 0.6 ? 0 : Math.max(0.5, Math.min(48, shadow.blur / 2));
      const pad = Math.ceil(blurSigma * 3 + Math.abs(shadow.offsetY));
      const alphaChannel = await sharp(transformedSubject.data)
        .ensureAlpha()
        .extractChannel("alpha")
        .toBuffer();

      let shadowAlphaPipeline = sharp(alphaChannel)
        .linear(shadow.opacity, 0)
        .extend({
          top: pad,
          bottom: pad,
          left: pad,
          right: pad,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        });
      if (blurSigma > 0) {
        shadowAlphaPipeline = shadowAlphaPipeline.blur(blurSigma);
      }
      const dimmedAlpha = await shadowAlphaPipeline.toBuffer();

      const shadowWidth = subW + pad * 2;
      const shadowHeight = subH + pad * 2;

      const shadowRgb = await sharp({
        create: {
          width: shadowWidth,
          height: shadowHeight,
          channels: 3,
          background: { ...COMPOSITE_SHADOW_RGB },
        },
      })
        .joinChannel(dimmedAlpha)
        .png()
        .toBuffer();

      const clippedShadow = await clipLayerToCanvas(
        shadowRgb,
        canvasWidth,
        canvasHeight,
        desiredLeft - pad,
        desiredTop - pad + shadow.offsetY,
      );
      if (clippedShadow) compositeLayers.push(clippedShadow);
    }

    const clippedSubject = await clipLayerToCanvas(
      transformedSubject.data,
      canvasWidth,
      canvasHeight,
      desiredLeft,
      desiredTop,
    );
    if (clippedSubject) compositeLayers.push(clippedSubject);

    // 6. Composite onto background and encode final output
    const outputPipeline = sharp(normalizedBg.data, {
      raw: {
        width: canvasWidth,
        height: canvasHeight,
        channels: normalizedBg.info.channels,
      },
    }).composite(compositeLayers);

    let outBuffer: Buffer;
    let mimeType: "image/png" | "image/jpeg";
    let hasAlpha = false;

    if (outputFormat === "jpeg") {
      outBuffer = await outputPipeline
        .flatten({ background: "#FFFFFF" })
        .jpeg({ quality: jpegQuality, mozjpeg: true })
        .toBuffer();
      mimeType = "image/jpeg";
      hasAlpha = false;
    } else {
      outBuffer = await outputPipeline.png({ compressionLevel: 6 }).toBuffer();
      mimeType = "image/png";
      hasAlpha = bgHadAlpha;
    }

    return {
      bytes: new Uint8Array(outBuffer),
      mimeType,
      width: canvasWidth,
      height: canvasHeight,
      hasAlpha,
      compositeMs: Date.now() - start,
      engine: "sharp",
    };
  } catch (error) {
    if (error instanceof CompositingError) throw error;
    console.error("[BgBae][Sharp] Compositing failed:", error);
    throw new CompositingError(
      "Could not combine the subject and background images. Please verify both files are valid images and try again.",
      "COMPOSITING_FAILED",
      500,
    );
  }
}
