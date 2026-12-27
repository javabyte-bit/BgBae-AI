/**
 * Test-only helper that installs a REAL 2D canvas backend (via @napi-rs/canvas)
 * into the jsdom environment, so the production compositing code path
 * (`drawCompositeToCanvas` and `renderClientCompositeBlob`) can be exercised with
 * actual pixel output instead of a recording stub.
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
  width: number;
  height: number;
  getContext(type: "2d"): Canvas2DContextLike;
}

export interface RealCanvasHandle {
  /** The most recently created canvas (the compositing or preview target). */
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
  const backingByDomCanvas = new WeakMap<HTMLCanvasElement, unknown>();

  const spy = vi.spyOn(document, "createElement").mockImplementation(((
    tag: string,
    options?: unknown,
  ) => {
    const el = originalCreateElement(
      tag as keyof HTMLElementTagNameMap,
      options as ElementCreationOptions,
    );
    if (String(tag).toLowerCase() === "canvas") {
      const domCanvas = el as HTMLCanvasElement;
      const backing = createCanvas(300, 150);
      backingByDomCanvas.set(domCanvas, backing);

      Object.defineProperty(domCanvas, "width", {
        configurable: true,
        get: () => backing.width,
        set: (value: number) => {
          backing.width = value;
        },
      });
      Object.defineProperty(domCanvas, "height", {
        configurable: true,
        get: () => backing.height,
        set: (value: number) => {
          backing.height = value;
        },
      });

      domCanvas.getContext = ((type: string) => {
        if (type === "2d") {
          last = domCanvas as unknown as CanvasLike;
          const nativeCtx = backing.getContext("2d");
          const origDrawImage = nativeCtx.drawImage.bind(nativeCtx);
          nativeCtx.drawImage = ((source: unknown, ...rest: unknown[]) => {
            const unwrapped =
              source && typeof source === "object" && backingByDomCanvas.has(source as HTMLCanvasElement)
                ? backingByDomCanvas.get(source as HTMLCanvasElement)
                : source;
            return (origDrawImage as (...args: unknown[]) => void)(unwrapped, ...rest);
          }) as typeof nativeCtx.drawImage;
          return nativeCtx;
        }
        return null;
      }) as typeof domCanvas.getContext;

      domCanvas.toBlob = ((cb: BlobCallback, mime = "image/png", quality?: number) => {
        const promise =
          mime === "image/jpeg" ? backing.encode("jpeg", quality) : backing.encode("png");
        promise
          .then((buffer) => {
            const blob = new Blob([new Uint8Array(buffer)], { type: mime });
            encodedByBlob.set(blob, buffer);
            cb(blob);
          })
          .catch(() => cb(null));
      }) as typeof domCanvas.toBlob;

      return domCanvas;
    }
    return el;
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
  const bytes =
    stored ??
    Buffer.from(
      await (blob as unknown as { arrayBuffer(): Promise<ArrayBuffer> }).arrayBuffer(),
    );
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
