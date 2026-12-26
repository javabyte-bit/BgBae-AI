/**
 * Test-only helper that installs a REAL 2D canvas backend (via @napi-rs/canvas)
 * into the jsdom environment, so the production compositing code path
 * (`renderClientCompositeBlob`) can be exercised with actual pixel output
 * instead of a recording stub.
 *
 * jsdom ships no canvas implementation, so without this every canvas call is a
 * no-op and pixel behaviour can never be asserted.
 */
import { createCanvas, Image as NapiImage, loadImage } from "@napi-rs/canvas";
import { vi } from "vitest";

interface Canvas2DContextLike {
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
}

// jsdom's Blob implements neither `arrayBuffer()` nor `bytes()` (as of jsdom 20),
// so we stash the encoded bytes alongside each emitted Blob and read them back in
// `decodeBlobPixels` instead of calling a Blob method that does not exist.
const encodedByBlob = new WeakMap<Blob, Buffer>();

interface CanvasLike {
  getContext(type: "2d"): Canvas2DContextLike;
}

export interface RealCanvasHandle {
  /** The most recently created canvas (the compositing target). */
  lastCanvas(): CanvasLike | null;
  restore(): void;
}

/** Creates a solid-colour PNG data URL of the given size (a=0 keeps it transparent). */
export async function makePngDataUrl(
  width: number,
  height: number,
  color: { r: number; g: number; b: number; a: number },
): Promise<string> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a / 255})`;
  ctx.fillRect(0, 0, width, height);
  const buffer = await canvas.encode("png");
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

export function installRealCanvas(): RealCanvasHandle {
  const originalCreateElement = document.createElement.bind(document);
  let last: CanvasLike | null = null;

  const spy = vi.spyOn(document, "createElement").mockImplementation(((
    tag: string,
    options?: unknown,
  ) => {
    if (String(tag).toLowerCase() === "canvas") {
      const canvas = createCanvas(1, 1) as unknown as CanvasLike & {
        encode(format: "png" | "jpeg", quality?: number): Promise<Buffer>;
        toBlob(
          cb: (b: Blob | null) => void,
          mime?: string,
          quality?: number,
        ): void;
      };
      // @napi-rs/canvas' own Blob lacks `arrayBuffer`, so emit a real jsdom Blob
      // (encoded via the native encoder) to match the browser contract exactly.
      canvas.toBlob = (cb, mime = "image/png", quality) => {
        const format = mime === "image/jpeg" ? "jpeg" : "png";
        canvas
          .encode(format, quality)
          .then((buffer) => {
            const blob = new Blob([buffer], { type: mime });
            encodedByBlob.set(blob, buffer);
            cb(blob);
          })
          .catch(() => cb(null));
      };
      last = canvas;
      return canvas as unknown as HTMLCanvasElement;
    }
    return originalCreateElement(
      tag as keyof HTMLElementTagNameMap,
      options as ElementCreationOptions,
    );
  }) as typeof document.createElement);

  // `new Image()` must decode data URLs (via onload) for the preload loader.
  vi.stubGlobal("Image", NapiImage);

  return {
    lastCanvas: () => last,
    restore: () => {
      spy.mockRestore();
      vi.unstubAllGlobals();
    },
  };
}

/** Reads RGBA pixels out of the last created canvas. */
export function readCanvasPixels(
  handle: RealCanvasHandle,
  x: number,
  y: number,
  w: number,
  h: number,
): Uint8ClampedArray {
  const canvas = handle.lastCanvas();
  if (!canvas) throw new Error("No canvas was created.");
  return canvas.getContext("2d").getImageData(x, y, w, h).data;
}

/** Decodes a PNG/JPEG Blob into raw RGBA pixels using @napi-rs/canvas. */
export async function decodeBlobPixels(blob: Blob): Promise<{
  width: number;
  height: number;
  data: Uint8ClampedArray;
}> {
  const stored = encodedByBlob.get(blob);
  const bytes = stored ?? Buffer.from(await (blob as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer());
  const img = await loadImage(Buffer.from(bytes));
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, img.width, img.height);
  return { width: img.width, height: img.height, data: imageData.data };
}

/** Mean absolute RGBA difference between two equally sized pixel buffers. */
export function pixelDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}
