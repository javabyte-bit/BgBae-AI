import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCanvas } from "@napi-rs/canvas";

import {
  decodeBlobPixels,
  installRealCanvas,
  makePngDataUrl,
  type RealCanvasHandle,
} from "./canvas-shim";

// These tests intentionally do NOT mock @/lib/client-composite: they drive the REAL
// canvas compositing path and assert ACTUAL pixel changes (not slider state/numbers).

import {
  ReplaceBackgroundEditor,
  type ReplaceCompositeResult,
} from "@/components/bgbae/ReplaceBackgroundEditor";
import { prepareSubjectSource, renderClientCompositeBlob } from "@/lib/client-composite";
import {
  applyBrightnessContrastToPixels,
  DEFAULT_COMPOSITE_TRANSFORM,
} from "@/lib/image-validation";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const BG_W = 400;
const BG_H = 300;
const BG_RGB = [30, 90, 200] as const;

let handle: RealCanvasHandle;
let objectUrlCounter = 0;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  handle = installRealCanvas();
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  objectUrlCounter = 0;
  Object.defineProperty(URL, "createObjectURL", {
    writable: true,
    configurable: true,
    value: () => `blob:mock-${++objectUrlCounter}`,
  });
  Object.defineProperty(URL, "revokeObjectURL", { writable: true, configurable: true, value: () => {} });
  fetchSpy = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }) as unknown as Response);
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  handle.restore();
  vi.unstubAllGlobals();
});

/** A 200×200 transparent-background PNG with a centred 120×120 opaque light-grey square. */
async function makeSubjectDataUrl(): Promise<string> {
  const canvas = createCanvas(200, 200);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, 200, 200);
  ctx.fillStyle = "rgb(200, 200, 200)";
  ctx.fillRect(40, 40, 120, 120);
  const buffer = await canvas.encode("png");
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

async function buildResult(): Promise<ReplaceCompositeResult> {
  const subject = await makeSubjectDataUrl();
  const bg = await makePngDataUrl(BG_W, BG_H, { r: BG_RGB[0], g: BG_RGB[1], b: BG_RGB[2], a: 255 });
  return {
    compositeDataUrl: bg,
    subjectPngDataUrl: subject,
    width: BG_W,
    height: BG_H,
    mimeType: "image/png",
    outputFormat: "png",
    downloadName: "subject-replaced.png",
    processingMs: 10,
    compositeMs: 5,
    provider: "bria",
    compositingEngine: "sharp",
  };
}

interface TestCanvas {
  width: number;
  height: number;
  getContext(t: "2d"): { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } };
}

function lastCanvas(): TestCanvas {
  const canvas = handle.lastCanvas() as unknown as TestCanvas | null;
  if (!canvas) throw new Error("No compositing canvas was produced.");
  return canvas;
}

function compositePixels(): Uint8ClampedArray {
  const c = lastCanvas();
  return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
}

function pixelAt(x: number, y: number): number[] {
  return Array.from(lastCanvas().getContext("2d").getImageData(x, y, 1, 1).data);
}

function sumDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum;
}

async function mountEditor(): Promise<void> {
  const result = await buildResult();
  const bg = await makePngDataUrl(BG_W, BG_H, { r: BG_RGB[0], g: BG_RGB[1], b: BG_RGB[2], a: 255 });
  render(
    <ReplaceBackgroundEditor
      result={result}
      originalSubjectUrl="blob:original-subject"
      subjectFilename="subject.jpg"
      backgroundUrl={bg}
      onResetAll={() => {}}
    />,
  );
}

// Slider order in the Reposition & Style panel.
const SIZE = 0;
const POS_X = 1;
const POS_Y = 2;
const ROTATION = 3;
const SHADOW = 4;
const BRIGHTNESS = 5;
const CONTRAST = 6;

/** Fires key events in separate ticks (no key-up) so each one paints live. */
async function drag(sliderIndex: number, presses: number, key: "ArrowRight" | "ArrowLeft" = "ArrowRight"): Promise<void> {
  const slider = screen.getAllByRole("slider")[sliderIndex]!;
  await act(async () => {
    for (let i = 0; i < presses; i += 1) {
      fireEvent.keyDown(slider, { key });
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
}

describe("ReplaceBackgroundEditor — real-pixel live editing", () => {
  it("subject size changes the rendered pixels", async () => {
    await mountEditor();
    await drag(SIZE, 2);
    const before = compositePixels();
    await drag(SIZE, 25);
    const after = compositePixels();
    expect(sumDiff(before, after)).toBeGreaterThan(100_000);
  });

  it("horizontal position moves the subject", async () => {
    await mountEditor();
    await drag(POS_X, 2);
    const before = compositePixels();
    await drag(POS_X, 30);
    const after = compositePixels();
    expect(sumDiff(before, after)).toBeGreaterThan(100_000);
  });

  it("vertical position moves the subject", async () => {
    await mountEditor();
    await drag(POS_Y, 2);
    const before = compositePixels();
    await drag(POS_Y, 30);
    const after = compositePixels();
    expect(sumDiff(before, after)).toBeGreaterThan(100_000);
  });

  it("rotation changes the subject orientation", async () => {
    await mountEditor();
    await drag(ROTATION, 2);
    const before = compositePixels();
    await drag(ROTATION, 40);
    const after = compositePixels();
    expect(sumDiff(before, after)).toBeGreaterThan(50_000);
  });

  it("shadow intensity visibly changes the shadow", async () => {
    await mountEditor();
    await drag(SHADOW, 1); // first press creates the compositing canvas
    const before = compositePixels();
    await drag(SHADOW, 59);
    const after = compositePixels();
    expect(sumDiff(before, after)).toBeGreaterThan(1_000);
  });

  it("brightness changes the subject RGB (lighter vs darker) and never the background", async () => {
    await mountEditor();
    await drag(BRIGHTNESS, 60, "ArrowLeft"); // -60 → darker
    const dark = pixelAt(200, 150);
    const darkBg = pixelAt(3, 3);
    await drag(BRIGHTNESS, 120); // +60 → brighter
    const bright = pixelAt(200, 150);
    const brightBg = pixelAt(3, 3);

    const sum = (p: number[]) => p[0]! + p[1]! + p[2]!;
    expect(sum(bright)).toBeGreaterThan(sum(dark));

    // Background corner is untouched by a foreground-only adjustment.
    expect(darkBg.slice(0, 3)).toEqual([...BG_RGB]);
    expect(brightBg.slice(0, 3)).toEqual([...BG_RGB]);
  });

  it("contrast changes the subject RGB and never the background", async () => {
    await mountEditor();
    await drag(CONTRAST, 60, "ArrowLeft"); // -60 → flatter
    const flat = pixelAt(200, 150);
    const flatBg = pixelAt(3, 3);
    await drag(CONTRAST, 120); // +60 → punchier
    const punchy = pixelAt(200, 150);
    const punchyBg = pixelAt(3, 3);

    const sum = (p: number[]) => p[0]! + p[1]! + p[2]!;
    expect(sum(punchy)).toBeGreaterThan(sum(flat));

    expect(flatBg.slice(0, 3)).toEqual([...BG_RGB]);
    expect(punchyBg.slice(0, 3)).toEqual([...BG_RGB]);
  });

  it("keeps background pixels unchanged while the subject is transformed", async () => {
    await mountEditor();
    await drag(SIZE, 10);
    await drag(ROTATION, 30);
    await drag(SHADOW, 40);
    await drag(BRIGHTNESS, 40);
    await drag(CONTRAST, 40);
    // Far corner stays exactly the original background colour.
    expect(pixelAt(3, 3).slice(0, 3)).toEqual([...BG_RGB]);
    expect(pixelAt(3, 3)[3]).toBe(255);
  });

  it("updates the preview continuously DURING a drag, before any release", async () => {
    await mountEditor();
    // No keyUp is ever fired: this models holding + moving the slider.
    const snapshots: Uint8ClampedArray[] = [];
    const slider = screen.getAllByRole("slider")[SIZE]!;
    await act(async () => {
      for (let i = 0; i < 12; i += 1) {
        fireEvent.keyDown(slider, { key: "ArrowRight" });
        await new Promise((resolve) => setTimeout(resolve, 16));
        snapshots.push(compositePixels());
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    });

    // A cheap whole-frame checksum; the growing subject makes every frame distinct,
    // proving the preview painted repeatedly mid-drag rather than only on release.
    const checksum = (p: Uint8ClampedArray): number => {
      let h = 0;
      for (let i = 0; i < p.length; i += 53) h = (h * 31 + p[i]!) >>> 0;
      return h;
    };
    const signatures = new Set(snapshots.map(checksum));
    expect(signatures.size).toBeGreaterThan(1);
    expect(sumDiff(snapshots[0]!, snapshots.at(-1)!)).toBeGreaterThan(10_000);
  });

  it("makes no backend request and consumes no credits while editing locally", async () => {
    await mountEditor();
    await drag(SIZE, 10);
    await drag(POS_X, 10);
    await drag(POS_Y, 10);
    await drag(ROTATION, 10);
    await drag(SHADOW, 10);
    await drag(BRIGHTNESS, 10);
    await drag(CONTRAST, 10);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("Reset restores the original preview for all seven controls", async () => {
    await mountEditor();
    await drag(SIZE, 10);
    await drag(BRIGHTNESS, 30);
    await drag(CONTRAST, 30);

    const preview = screen.getByAltText("Final image with replaced background") as HTMLImageElement;
    expect(preview.src.startsWith("blob:")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    const result = await buildResult();
    await act(async () => {});
    // Back to the server-rendered composite (no local edits).
    expect(preview.src).toBe(result.compositeDataUrl);

    // Every control's numeric label is back to its default.
    expect(screen.getByText("78%")).toBeInTheDocument();
    expect(screen.getByText("28%")).toBeInTheDocument();
    expect(screen.getAllByText("0")).toHaveLength(2); // Brightness + Contrast
  });
});

describe("image-processing pipeline — brightness/contrast preserve alpha", () => {
  it("shifts RGB but leaves every alpha byte untouched (transparent pixels excluded)", () => {
    // opaque grey, semi-transparent grey, fully transparent pixel
    const data = new Uint8ClampedArray([100, 100, 100, 255, 200, 200, 200, 128, 50, 50, 50, 0]);
    applyBrightnessContrastToPixels(data, -50, 0); // b = -127.5
    expect(data[3]).toBe(255);
    expect(data[7]).toBe(128);
    expect(data[11]).toBe(0);
    expect(data[0]).toBe(0); // 100 - 127.5 → 0 (clamped)
    // fully transparent pixel keeps its RGB so no colour bleeds under the edge
    expect(data[8]).toBe(50);
  });

  it("applies contrast around mid-grey while preserving alpha", () => {
    const data = new Uint8ClampedArray([100, 100, 100, 255, 200, 200, 200, 128, 50, 50, 50, 0]);
    applyBrightnessContrastToPixels(data, 0, 100); // factor 2
    expect(data[0]).toBe(72); // (100-128)*2 + 128
    expect(data[4]).toBe(255); // (200-128)*2 + 128 → clamped
    expect(data[3]).toBe(255);
    expect(data[7]).toBe(128);
    expect(data[11]).toBe(0);
    expect(data[8]).toBe(50); // transparent pixel untouched
  });

  it("prepareSubjectSource keeps the alpha channel byte-for-byte identical", async () => {
    const src = await makeSubjectDataUrl();
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("could not decode subject"));
      el.src = src;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;

    const source = document.createElement("canvas");
    source.width = w;
    source.height = h;
    const sctx = source.getContext("2d")!;
    sctx.drawImage(img, 0, 0);
    const original = sctx.getImageData(0, 0, w, h).data;

    const prepared = prepareSubjectSource(img, w, h, 60, 60) as HTMLCanvasElement;
    const pctx = prepared.getContext("2d")!;
    const processed = pctx.getImageData(0, 0, w, h).data;

    expect(processed.length).toBe(original.length);
    let rgbChanged = 0;
    for (let i = 0; i < original.length; i += 4) {
      expect(processed[i + 3]).toBe(original[i + 3]); // alpha identical
      if (original[i + 3]! > 0 && processed[i] !== original[i]) rgbChanged += 1;
    }
    expect(rgbChanged).toBeGreaterThan(0); // opaque pixels actually shifted
  });
});

describe("export parity — PNG and JPEG contain the adjustments", () => {
  it("both formats differ from the neutral composite once adjustments are applied", async () => {
    const subject = await makeSubjectDataUrl();
    const bg = await makePngDataUrl(BG_W, BG_H, { r: BG_RGB[0], g: BG_RGB[1], b: BG_RGB[2], a: 255 });

    const neutral = { ...DEFAULT_COMPOSITE_TRANSFORM };
    const adjusted = { ...DEFAULT_COMPOSITE_TRANSFORM, scale: 1.2, brightness: 40, contrast: 40 };

    const base = await renderClientCompositeBlob({
      subjectSrc: subject,
      backgroundSrc: bg,
      transform: neutral,
      outputFormat: "png",
      jpegQuality: 92,
    });
    const png = await renderClientCompositeBlob({
      subjectSrc: subject,
      backgroundSrc: bg,
      transform: adjusted,
      outputFormat: "png",
      jpegQuality: 92,
    });
    const jpeg = await renderClientCompositeBlob({
      subjectSrc: subject,
      backgroundSrc: bg,
      transform: adjusted,
      outputFormat: "jpeg",
      jpegQuality: 92,
    });

    expect(png.mimeType).toBe("image/png");
    expect(jpeg.mimeType).toBe("image/jpeg");

    const basePixels = (await decodeBlobPixels(base.blob)).data;
    const pngPixels = (await decodeBlobPixels(png.blob)).data;
    const jpegPixels = (await decodeBlobPixels(jpeg.blob)).data;

    expect(sumDiff(basePixels, pngPixels)).toBeGreaterThan(100_000);
    expect(sumDiff(basePixels, jpegPixels)).toBeGreaterThan(100_000);
  });
});
