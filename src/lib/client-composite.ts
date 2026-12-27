import {
  applyColorAdjustmentsToPixels,
  computeCompositeShadow,
  DEFAULT_BACKGROUND_COLOR,
  normalizeHexColor,
  type CompositeBackgroundMode,
  type CompositeOutputFormat,
  type CompositeTransform,
} from "./image-validation";

export function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      if (typeof img.decode === "function") {
        img
          .decode()
          .then(() => resolve(img))
          .catch(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => reject(new Error("Could not load image for compositing preview."));
    img.src = src;
  });
}

export interface AdjustedSubjectCache {
  sourceImage: HTMLImageElement;
  workWidth: number;
  workHeight: number;
  brightness: number;
  contrast: number;
  tone: number;
  warmth: number;
  canvas: HTMLCanvasElement;
}

/**
 * Decodes the subject once, applies brightness/contrast/tone/warmth to a copy of its
 * RGB pixels (alpha preserved byte-for-byte), and returns a drawable source for the
 * transform stage. Returns the original image untouched when all four adjustments
 * are neutral, avoiding a needless canvas allocation + pixel pass on drag frames.
 *
 * When `cache` is provided, repeating a render with unchanged color sliders reuses
 * the cached adjusted canvas immediately (0 pixel loops during move/scale/rotate/shadow drags).
 */
export function prepareSubjectSource(
  image: HTMLImageElement,
  width: number,
  height: number,
  brightness: number,
  contrast: number,
  tone = 0,
  warmth = 0,
  cacheRef?: { current: AdjustedSubjectCache | null },
): CanvasImageSource {
  if (!brightness && !contrast && !tone && !warmth) return image;
  if (width <= 0 || height <= 0) return image;

  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));

  const cached = cacheRef?.current;
  if (
    cached &&
    cached.sourceImage === image &&
    cached.workWidth === w &&
    cached.workHeight === h &&
    cached.brightness === brightness &&
    cached.contrast === contrast &&
    cached.tone === tone &&
    cached.warmth === warmth
  ) {
    return cached.canvas;
  }

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return image;
  ctx.drawImage(image, 0, 0, w, h);
  const imageData = ctx.getImageData(0, 0, w, h);
  applyColorAdjustmentsToPixels(imageData.data, { brightness, contrast, tone, warmth });
  ctx.putImageData(imageData, 0, 0);

  if (cacheRef) {
    cacheRef.current = {
      sourceImage: image,
      workWidth: w,
      workHeight: h,
      brightness,
      contrast,
      tone,
      warmth,
      canvas,
    };
  }

  return canvas;
}

export interface ClientCompositeOptions {
  subjectSrc: string;
  backgroundSrc: string;
  /** Optional pre-decoded layers so a drag frame can repaint without re-decoding. */
  subjectImage?: HTMLImageElement | null;
  backgroundImage?: HTMLImageElement | null;
  /** Background layer mode: uploaded image (default), solid color, or transparent. */
  backgroundMode?: CompositeBackgroundMode;
  /** Solid background HEX color used when `backgroundMode === "color"`. */
  backgroundColor?: string;
  /** Canvas base dimensions used when `backgroundMode !== "image"` (no bg image needed). */
  fallbackWidth?: number;
  fallbackHeight?: number;
  /** Optional cache ref for the color-adjusted subject canvas across drag frames. */
  subjectCacheRef?: { current: AdjustedSubjectCache | null };
  transform: CompositeTransform;
  outputFormat: CompositeOutputFormat;
  jpegQuality: number;
  maxDimension?: number;
}

/**
 * Decodes both layers once so callers can pass them back via `subjectImage`
 * / `backgroundImage` and repaint synchronously on every drag frame.
 */
export function preloadCompositeImages(
  subjectSrc: string,
  backgroundSrc: string,
): Promise<[HTMLImageElement, HTMLImageElement]> {
  return Promise.all([loadHtmlImage(subjectSrc), loadHtmlImage(backgroundSrc)]);
}

export interface SubjectGeometry {
  canvasWidth: number;
  canvasHeight: number;
  drawWidth: number;
  drawHeight: number;
  centerX: number;
  centerY: number;
  rotationDeg: number;
}

/**
 * Pure placement geometry for the foreground subject on the fixed background canvas.
 * Single source of truth so the live preview and the export render identically, and
 * so the slider-value → visual-change mapping is verifiable without a real canvas.
 *
 * - `scale` grows/shrinks the subject about its own centre (background untouched).
 * - `offsetX`/`offsetY` are percentages of the canvas, moving the subject's centre.
 * - `rotation` is degrees, clockwise positive (matches the canvas + Sharp).
 */
export function computeSubjectGeometry(params: {
  backgroundWidth: number;
  backgroundHeight: number;
  subjectWidth: number;
  subjectHeight: number;
  transform: CompositeTransform;
  maxDimension?: number;
}): SubjectGeometry {
  const maxDim = params.maxDimension ?? 2400;
  const rawBgW = params.backgroundWidth || 1200;
  const rawBgH = params.backgroundHeight || 900;
  const bgScale = Math.min(1, maxDim / Math.max(rawBgW, rawBgH));
  const canvasWidth = Math.max(1, Math.round(rawBgW * bgScale));
  const canvasHeight = Math.max(1, Math.round(rawBgH * bgScale));

  const rawSubW = params.subjectWidth || 1;
  const rawSubH = params.subjectHeight || 1;
  const baseFitScale = Math.min(canvasWidth / rawSubW, canvasHeight / rawSubH);
  const drawWidth = Math.max(1, rawSubW * baseFitScale * params.transform.scale);
  const drawHeight = Math.max(1, rawSubH * baseFitScale * params.transform.scale);

  const centerX = canvasWidth / 2 + (params.transform.offsetX / 100) * canvasWidth;
  const centerY = canvasHeight / 2 + (params.transform.offsetY / 100) * canvasHeight;

  return {
    canvasWidth,
    canvasHeight,
    drawWidth,
    drawHeight,
    centerX,
    centerY,
    rotationDeg: params.transform.rotation,
  };
}

export interface DrawCompositeParams {
  canvas: HTMLCanvasElement;
  subjectImage: HTMLImageElement;
  backgroundImage?: HTMLImageElement | null;
  backgroundMode?: CompositeBackgroundMode;
  backgroundColor?: string;
  fallbackWidth?: number;
  fallbackHeight?: number;
  subjectCacheRef?: { current: AdjustedSubjectCache | null };
  transform: CompositeTransform;
  outputFormat: CompositeOutputFormat;
  maxDimension?: number;
}

/**
 * Synchronously paints the complete composite onto `canvas`. Shared single source of
 * truth for both the live 60fps preview `<canvas>` and the high-resolution PNG/JPEG
 * exporter so preview and download always agree pixel-for-pixel.
 */
export function drawCompositeToCanvas(params: DrawCompositeParams): {
  width: number;
  height: number;
} {
  const mode: CompositeBackgroundMode = params.backgroundMode ?? "image";
  const bgImg = mode === "image" ? params.backgroundImage ?? null : null;

  const rawBgW = bgImg?.naturalWidth || params.fallbackWidth || 1200;
  const rawBgH = bgImg?.naturalHeight || params.fallbackHeight || 900;
  const rawSubW = params.subjectImage.naturalWidth || 1;
  const rawSubH = params.subjectImage.naturalHeight || 1;

  const geo = computeSubjectGeometry({
    backgroundWidth: rawBgW,
    backgroundHeight: rawBgH,
    subjectWidth: rawSubW,
    subjectHeight: rawSubH,
    transform: params.transform,
    ...(params.maxDimension !== undefined ? { maxDimension: params.maxDimension } : {}),
  });
  const { canvasWidth, canvasHeight, drawWidth, drawHeight, centerX, centerY } = geo;

  // Work at the bounded subject size needed for the target canvas so large 4K+ photos
  // remain responsive during live color adjustments while exports stay sharp.
  const maxWorkDim = params.maxDimension ?? 2400;
  const subWorkScale = Math.min(1, maxWorkDim / Math.max(rawSubW, rawSubH));
  const workSubW = Math.max(1, Math.round(rawSubW * subWorkScale));
  const workSubH = Math.max(1, Math.round(rawSubH * subWorkScale));

  const subjectSource = prepareSubjectSource(
    params.subjectImage,
    workSubW,
    workSubH,
    params.transform.brightness,
    params.transform.contrast,
    params.transform.tone,
    params.transform.warmth,
    params.subjectCacheRef,
  );

  const canvas = params.canvas;
  if (canvas.width !== canvasWidth) canvas.width = canvasWidth;
  if (canvas.height !== canvasHeight) canvas.height = canvasHeight;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context is not available in this browser.");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // Ensure shadow state from a prior draw can never leak onto the background layer.
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;

  // 1. Background layer (fixed, never transformed).
  if (mode === "color") {
    const validColor = normalizeHexColor(params.backgroundColor ?? "") ?? DEFAULT_BACKGROUND_COLOR;
    ctx.fillStyle = validColor;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  } else if (mode === "transparent") {
    if (params.outputFormat === "jpeg") {
      // JPEG does not support alpha transparency — flatten onto solid white.
      ctx.fillStyle = DEFAULT_BACKGROUND_COLOR;
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    } else {
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    }
  } else {
    if (params.outputFormat === "jpeg") {
      ctx.fillStyle = DEFAULT_BACKGROUND_COLOR;
      ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    } else {
      ctx.clearRect(0, 0, canvasWidth, canvasHeight);
    }
    if (bgImg) {
      ctx.drawImage(bgImg, 0, 0, canvasWidth, canvasHeight);
    }
  }

  // 2. Foreground subject + alpha-derived soft drop shadow.
  ctx.save();
  ctx.translate(centerX, centerY);
  if (params.transform.rotation !== 0) {
    ctx.rotate((params.transform.rotation * Math.PI) / 180);
  }

  const shadow = computeCompositeShadow(
    canvasWidth,
    canvasHeight,
    params.transform.shadowIntensity,
    params.transform.shadowBlur,
  );
  if (shadow) {
    ctx.shadowColor = shadow.color;
    ctx.shadowBlur = shadow.blur;
    ctx.shadowOffsetX = shadow.offsetX;
    ctx.shadowOffsetY = shadow.offsetY;
  }

  // Subject is drawn centred on its own centre, so scale and rotation both pivot there.
  ctx.drawImage(subjectSource, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
  ctx.restore();

  return { width: canvasWidth, height: canvasHeight };
}

/**
 * Renders an instant client-side composite using the exact same proportional math
 * as `src/lib/compositing.server.ts` so users can drag Size, Position, Rotation,
 * Shadow, and Color sliders without re-calling the background-removal API.
 */
export async function renderClientCompositeBlob(
  options: ClientCompositeOptions,
): Promise<{ blob: Blob; width: number; height: number; mimeType: "image/png" | "image/jpeg" }> {
  const mode: CompositeBackgroundMode = options.backgroundMode ?? "image";

  const [subjectImg, bgImg] = await Promise.all([
    options.subjectImage
      ? Promise.resolve(options.subjectImage)
      : loadHtmlImage(options.subjectSrc),
    mode === "image"
      ? options.backgroundImage
        ? Promise.resolve(options.backgroundImage)
        : loadHtmlImage(options.backgroundSrc)
      : Promise.resolve(null),
  ]);

  const canvas = document.createElement("canvas");
  const { width: canvasWidth, height: canvasHeight } = drawCompositeToCanvas({
    canvas,
    subjectImage: subjectImg,
    backgroundImage: bgImg,
    backgroundMode: mode,
    ...(options.backgroundColor !== undefined ? { backgroundColor: options.backgroundColor } : {}),
    ...(options.fallbackWidth !== undefined ? { fallbackWidth: options.fallbackWidth } : {}),
    ...(options.fallbackHeight !== undefined ? { fallbackHeight: options.fallbackHeight } : {}),
    ...(options.subjectCacheRef ? { subjectCacheRef: options.subjectCacheRef } : {}),
    transform: options.transform,
    outputFormat: options.outputFormat,
    ...(options.maxDimension !== undefined ? { maxDimension: options.maxDimension } : {}),
  });

  const mimeType: "image/png" | "image/jpeg" =
    options.outputFormat === "jpeg" ? "image/jpeg" : "image/png";
  const quality = Math.max(0.5, Math.min(1, options.jpegQuality / 100));

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Could not export composite image."))),
      mimeType,
      mimeType === "image/jpeg" ? quality : undefined,
    );
  });

  return { blob, width: canvasWidth, height: canvasHeight, mimeType };
}
