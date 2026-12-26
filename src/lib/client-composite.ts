import type { CompositeOutputFormat, CompositeTransform } from "./image-validation";

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image for compositing preview."));
    img.src = src;
  });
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

  const maxDim = options.maxDimension ?? 2400;
  const rawBgW = bgImg.naturalWidth || 1200;
  const rawBgH = bgImg.naturalHeight || 900;
  const bgScale = Math.min(1, maxDim / Math.max(rawBgW, rawBgH));
  const canvasW = Math.max(1, Math.round(rawBgW * bgScale));
  const canvasH = Math.max(1, Math.round(rawBgH * bgScale));

  const canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context is not available in this browser.");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (options.outputFormat === "jpeg") {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvasW, canvasH);
  } else {
    ctx.clearRect(0, 0, canvasW, canvasH);
  }

  // Draw uploaded background
  ctx.drawImage(bgImg, 0, 0, canvasW, canvasH);

  // Proportional subject fit (matches server Sharp math)
  const rawSubW = subjectImg.naturalWidth || 1;
  const rawSubH = subjectImg.naturalHeight || 1;
  const baseFitScale = Math.min(canvasW / rawSubW, canvasH / rawSubH);
  const drawW = Math.max(1, rawSubW * baseFitScale * options.transform.scale);
  const drawH = Math.max(1, rawSubH * baseFitScale * options.transform.scale);

  const centerX = canvasW / 2 + (options.transform.offsetX / 100) * canvasW;
  const centerY = canvasH / 2 + (options.transform.offsetY / 100) * canvasH;

  ctx.save();
  ctx.translate(centerX, centerY);
  if (options.transform.rotation !== 0) {
    ctx.rotate((options.transform.rotation * Math.PI) / 180);
  }

  if (options.transform.shadowIntensity > 0) {
    const blur = Math.max(4, Math.min(40, Math.min(canvasW, canvasH) * 0.025));
    const opacity = (options.transform.shadowIntensity / 100) * 0.58;
    ctx.shadowColor = `rgba(24, 18, 18, ${opacity.toFixed(3)})`;
    ctx.shadowBlur = blur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.round(Math.min(canvasW, canvasH) * 0.014);
  }

  ctx.drawImage(subjectImg, -drawW / 2, -drawH / 2, drawW, drawH);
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

  return { blob, width: canvasW, height: canvasH, mimeType };
}
