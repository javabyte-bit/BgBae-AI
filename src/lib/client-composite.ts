import {
  applyBrightnessContrastToPixels,
  computeCompositeShadow,
  type CompositeOutputFormat,
  type CompositeTransform,
} from "./image-validation";

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image for compositing preview."));
    img.src = src;
  });
}

/**
 * Decodes the subject once, applies brightness/contrast to a copy of its RGB pixels
 * (alpha preserved), and returns a drawable source for the transform stage. Returns
 * the original image untouched when both adjustments are neutral, avoiding a needless
 * decode + pixel pass on every drag frame.
 */
export function prepareSubjectSource(
  image: HTMLImageElement,
  width: number,
  height: number,
  brightness: number,
  contrast: number,
): CanvasImageSource {
  if (!brightness && !contrast) return image;
  if (width <= 0 || height <= 0) return image;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return image;
  ctx.drawImage(image, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  applyBrightnessContrastToPixels(imageData.data, brightness, contrast);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

export interface ClientCompositeOptions {
  subjectSrc: string;
  backgroundSrc: string;
  /** Optional pre-decoded layers so a drag frame can repaint without re-decoding. */
  subjectImage?: HTMLImageElement | null;
  backgroundImage?: HTMLImageElement | null;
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

/**
 * Renders an instant client-side composite using the exact same proportional math
 * as `src/lib/compositing.server.ts` so users can drag Size, Position, Rotation,
 * and Shadow sliders without re-calling the background-removal API.
 */
export async function renderClientCompositeBlob(
  options: ClientCompositeOptions,
): Promise<{ blob: Blob; width: number; height: number; mimeType: "image/png" | "image/jpeg" }> {
  const [subjectImg, bgImg] = await Promise.all([
    options.subjectImage
      ? Promise.resolve(options.subjectImage)
      : loadHtmlImage(options.subjectSrc),
    options.backgroundImage
      ? Promise.resolve(options.backgroundImage)
      : loadHtmlImage(options.backgroundSrc),
  ]);

  const geo = computeSubjectGeometry({
    backgroundWidth: bgImg.naturalWidth || 1200,
    backgroundHeight: bgImg.naturalHeight || 900,
    subjectWidth: subjectImg.naturalWidth || 1,
    subjectHeight: subjectImg.naturalHeight || 1,
    transform: options.transform,
    ...(options.maxDimension !== undefined ? { maxDimension: options.maxDimension } : {}),
  });
  const { canvasWidth, canvasHeight, drawWidth, drawHeight, centerX, centerY } = geo;

  // Step 2–3: adjust the subject's own RGB (alpha + transparent edges preserved)
  // BEFORE any scaling/rotation, so the transform and shadow always match the
  // adjusted silhouette. Neutral adjustments skip the pixel pass entirely.
  const subjectSource = prepareSubjectSource(
    subjectImg,
    subjectImg.naturalWidth || 1,
    subjectImg.naturalHeight || 1,
    options.transform.brightness,
    options.transform.contrast,
  );

  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context is not available in this browser.");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (options.outputFormat === "jpeg") {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
  } else {
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  }

  // Draw the uploaded background at full canvas size — it is never transformed.
  ctx.drawImage(bgImg, 0, 0, canvasWidth, canvasHeight);

  ctx.save();
  ctx.translate(centerX, centerY);
  if (options.transform.rotation !== 0) {
    ctx.rotate((options.transform.rotation * Math.PI) / 180);
  }

  // Drop shadow derived from the subject's OWN alpha, so it always matches the
  // rotated/scaled silhouette and sits behind the subject. Blur, offset and opacity
  // all scale with the slider (shared model with the Sharp server) so the effect is
  // clearly progressive. `restore()` clears these properties again afterwards.
  const shadow = computeCompositeShadow(
    canvasWidth,
    canvasHeight,
    options.transform.shadowIntensity,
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
