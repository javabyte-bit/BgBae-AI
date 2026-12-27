import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCanvas } from "@napi-rs/canvas";

import {
  decodeBlobPixels,
  installRealCanvas,
  makePngDataUrl,
  type RealCanvasHandle,
} from "./canvas-shim";

// These tests drive the REAL @napi-rs/canvas compositing path through the DOM
// preview <canvas> and assert ACTUAL pixel changes for every single control.

import {
  ReplaceBackgroundEditor,
  type ReplaceCompositeResult,
} from "@/components/bgbae/ReplaceBackgroundEditor";
import { prepareSubjectSource, renderClientCompositeBlob } from "@/lib/client-composite";
import {
  applyBrightnessContrastToPixels,
  applyColorAdjustmentsToPixels,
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
  fetchSpy = vi.fn(
    async () =>
      ({ ok: true, status: 200, json: async () => ({}), text: async () => "" }) as unknown as Response,
  );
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

function previewCanvas(): HTMLCanvasElement {
  return screen.getByRole("img", { name: "Final image with replaced background" }) as HTMLCanvasElement;
}

function compositePixels(): Uint8ClampedArray {
  const c = previewCanvas();
  const ctx = c.getContext("2d")!;
  return ctx.getImageData(0, 0, c.width, c.height).data;
}

function pixelAt(x: number, y: number): number[] {
  const c = previewCanvas();
  return Array.from(c.getContext("2d")!.getImageData(x, y, 1, 1).data);
}

function sumDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += Math.abs(a[i]! - b[i]!);
  return sum;
}

async function mountEditor(): Promise<ReplaceCompositeResult> {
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
  return result;
}

// Slider order in the Reposition & Style panel.
const SIZE = 0;
const POS_X = 1;
const POS_Y = 2;
const ROTATION = 3;
const SHADOW = 4;
const SHADOW_BLUR = 5;
const BRIGHTNESS = 6;
const CONTRAST = 7;
const TONE = 8;
const WARMTH = 9;

async function drag(
  sliderIndex: number,
  presses: number,
  key: "ArrowRight" | "ArrowLeft" = "ArrowRight",
): Promise<void> {
  const slider = screen.getAllByRole("slider")[sliderIndex]!;
  await act(async () => {
    for (let i = 0; i < presses; i += 1) {
      fireEvent.keyDown(slider, { key });
      await new Promise((resolve) => setTimeout(resolve, 6));
    }
    await new Promise((resolve) => setTimeout(resolve, 45));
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
    await drag(SHADOW, 1);
    const before = compositePixels();
    await drag(SHADOW, 59);
    const after = compositePixels();
    expect(sumDiff(before, after)).toBeGreaterThan(1_000);
  });

  it("shadow blur changes the shadow spread independently of intensity", async () => {
    await mountEditor();
    await drag(SHADOW, 55); // strong visible shadow
    await drag(SHADOW_BLUR, 35, "ArrowLeft"); // blur → 0 (crisp)
    const crisp = compositePixels();
    await drag(SHADOW_BLUR, 90, "ArrowRight"); // blur → 90 (soft)
    const soft = compositePixels();
    expect(sumDiff(crisp, soft)).toBeGreaterThan(1_000);
  });

  it("brightness changes the subject RGB and never the background", async () => {
    await mountEditor();
    await drag(BRIGHTNESS, 60, "ArrowLeft");
    const dark = pixelAt(200, 150);
    const darkBg = pixelAt(3, 3);
    await drag(BRIGHTNESS, 120);
    const bright = pixelAt(200, 150);
    const brightBg = pixelAt(3, 3);

    const sum = (p: number[]) => p[0]! + p[1]! + p[2]!;
    expect(sum(bright)).toBeGreaterThan(sum(dark));
    expect(darkBg.slice(0, 3)).toEqual([...BG_RGB]);
    expect(brightBg.slice(0, 3)).toEqual([...BG_RGB]);
  });

  it("contrast changes the subject RGB and never the background", async () => {
    await mountEditor();
    await drag(CONTRAST, 60, "ArrowLeft");
    const flat = pixelAt(200, 150);
    const flatBg = pixelAt(3, 3);
    await drag(CONTRAST, 120);
    const punchy = pixelAt(200, 150);
    const punchyBg = pixelAt(3, 3);

    const sum = (p: number[]) => p[0]! + p[1]! + p[2]!;
    expect(sum(punchy)).toBeGreaterThan(sum(flat));
    expect(flatBg.slice(0, 3)).toEqual([...BG_RGB]);
    expect(punchyBg.slice(0, 3)).toEqual([...BG_RGB]);
  });

  it("tone shifts subject green ↔ magenta without touching the background", async () => {
    await mountEditor();
    await drag(TONE, 60, "ArrowLeft"); // greener
    const green = pixelAt(200, 150);
    const greenBg = pixelAt(3, 3);
    await drag(TONE, 120); // magenta
    const magenta = pixelAt(200, 150);
    const magentaBg = pixelAt(3, 3);

    expect(green[1]!).toBeGreaterThan(magenta[1]!); // higher green channel at negative tone
    expect(magenta[0]!).toBeGreaterThan(green[0]!); // higher red channel at positive tone
    expect(greenBg.slice(0, 3)).toEqual([...BG_RGB]);
    expect(magentaBg.slice(0, 3)).toEqual([...BG_RGB]);
  });

  it("warmth shifts subject cool blue ↔ warm amber without touching the background", async () => {
    await mountEditor();
    await drag(WARMTH, 60, "ArrowLeft"); // cooler
    const cool = pixelAt(200, 150);
    const coolBg = pixelAt(3, 3);
    await drag(WARMTH, 120); // warmer
    const warm = pixelAt(200, 150);
    const warmBg = pixelAt(3, 3);

    expect(warm[0]!).toBeGreaterThan(cool[0]!); // more red when warm
    expect(cool[2]!).toBeGreaterThan(warm[2]!); // more blue when cool
    expect(coolBg.slice(0, 3)).toEqual([...BG_RGB]);
    expect(warmBg.slice(0, 3)).toEqual([...BG_RGB]);
  });

  it("solid background color changes background pixels while keeping the foreground untouched", async () => {
    await mountEditor();
    await drag(SIZE, 1);
    const subjectBefore = pixelAt(200, 150);

    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    fireEvent.click(screen.getByRole("button", { name: "Set background color to Black" }));
    await waitFor(() => expect(pixelAt(3, 3).slice(0, 3)).toEqual([0, 0, 0]));
    expect(pixelAt(200, 150)).toEqual(subjectBefore);

    const hexInput = screen.getByLabelText("Custom background HEX color");
    fireEvent.change(hexInput, { target: { value: "#33AA66" } });
    await waitFor(() => expect(pixelAt(3, 3).slice(0, 3)).toEqual([0x33, 0xaa, 0x66]));
    expect(pixelAt(200, 150)).toEqual(subjectBefore);
  });

  it("keeps background pixels unchanged while all foreground sliders move", async () => {
    await mountEditor();
    await drag(SIZE, 10);
    await drag(ROTATION, 30);
    await drag(SHADOW, 40);
    await drag(SHADOW_BLUR, 20);
    await drag(BRIGHTNESS, 30);
    await drag(CONTRAST, 30);
    await drag(TONE, 25);
    await drag(WARMTH, 25);
    expect(pixelAt(3, 3).slice(0, 3)).toEqual([...BG_RGB]);
    expect(pixelAt(3, 3)[3]).toBe(255);
  });

  it("updates the canvas continuously DURING a drag, before any release", async () => {
    await mountEditor();
    const snapshots: Uint8ClampedArray[] = [];
    const slider = screen.getAllByRole("slider")[SIZE]!;
    await act(async () => {
      for (let i = 0; i < 12; i += 1) {
        fireEvent.keyDown(slider, { key: "ArrowRight" });
        await new Promise((resolve) => setTimeout(resolve, 16));
        snapshots.push(compositePixels());
      }
      await new Promise((resolve) => setTimeout(resolve, 45));
    });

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
    await drag(SIZE, 5);
    await drag(POS_X, 5);
    await drag(POS_Y, 5);
    await drag(ROTATION, 5);
    await drag(SHADOW, 5);
    await drag(SHADOW_BLUR, 5);
    await drag(BRIGHTNESS, 5);
    await drag(CONTRAST, 5);
    await drag(TONE, 5);
    await drag(WARMTH, 5);
    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    fireEvent.click(screen.getByRole("button", { name: "Set background color to Pink" }));
    fireEvent.click(screen.getByRole("button", { name: "None" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("Reset restores the original preview for all ten controls and background mode", async () => {
    const result = await mountEditor();
    await drag(SIZE, 10);
    await drag(TONE, 25);
    await drag(WARMTH, 25);
    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    fireEvent.click(screen.getByRole("button", { name: "Set background color to Green" }));

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    await act(async () => {});
    const restoredImg = screen.getByAltText("Final image with replaced background") as HTMLImageElement;
    expect(restoredImg.src).toBe(result.compositeDataUrl);
    expect(screen.getByText("78%")).toBeInTheDocument();
    expect(screen.getByText("28%")).toBeInTheDocument();
    expect(screen.getByText("35%")).toBeInTheDocument();
    expect(screen.getAllByText("0")).toHaveLength(4);
  });
});

describe("image-processing pipeline — color adjustments preserve alpha", () => {
  it("shifts RGB for brightness/contrast/tone/warmth while leaving alpha untouched", () => {
    const data = new Uint8ClampedArray([100, 100, 100, 255, 200, 200, 200, 128, 50, 50, 50, 0]);
    applyColorAdjustmentsToPixels(data, { brightness: 10, contrast: 20, tone: 50, warmth: 50 });
    expect(data[3]).toBe(255);
    expect(data[7]).toBe(128);
    expect(data[11]).toBe(0);
    // Transparent pixel RGB stays untouched.
    expect(data[8]).toBe(50);
    expect(data[9]).toBe(50);
    expect(data[10]).toBe(50);
    // Opaque pixel warmed and shifted toward magenta.
    expect(data[0]!).toBeGreaterThan(data[2]!);
  });

  it("backwards-compatible brightness/contrast wrapper preserves alpha", () => {
    const data = new Uint8ClampedArray([100, 100, 100, 255, 200, 200, 200, 128, 50, 50, 50, 0]);
    applyBrightnessContrastToPixels(data, 0, 100);
    expect(data[0]).toBe(72);
    expect(data[4]).toBe(255);
    expect(data[3]).toBe(255);
    expect(data[7]).toBe(128);
    expect(data[11]).toBe(0);
    expect(data[8]).toBe(50);
  });

  it("prepareSubjectSource keeps alpha byte-for-byte identical across all 4 color controls", async () => {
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

    const prepared = prepareSubjectSource(img, w, h, 30, 30, 40, -40) as HTMLCanvasElement;
    const pctx = prepared.getContext("2d")!;
    const processed = pctx.getImageData(0, 0, w, h).data;

    expect(processed.length).toBe(original.length);
    let rgbChanged = 0;
    for (let i = 0; i < original.length; i += 4) {
      expect(processed[i + 3]).toBe(original[i + 3]);
      if (original[i + 3]! > 0 && processed[i] !== original[i]) rgbChanged += 1;
    }
    expect(rgbChanged).toBeGreaterThan(0);
  });
});

describe("export parity — PNG and JPEG contain all adjustments and backgrounds", () => {
  it("PNG preserves transparency when backgroundMode is transparent; JPEG uses white", async () => {
    const subject = await makeSubjectDataUrl();
    const bg = await makePngDataUrl(BG_W, BG_H, { r: BG_RGB[0], g: BG_RGB[1], b: BG_RGB[2], a: 255 });

    const png = await renderClientCompositeBlob({
      subjectSrc: subject,
      backgroundSrc: bg,
      backgroundMode: "transparent",
      fallbackWidth: BG_W,
      fallbackHeight: BG_H,
      transform: DEFAULT_COMPOSITE_TRANSFORM,
      outputFormat: "png",
      jpegQuality: 92,
    });
    const jpeg = await renderClientCompositeBlob({
      subjectSrc: subject,
      backgroundSrc: bg,
      backgroundMode: "transparent",
      fallbackWidth: BG_W,
      fallbackHeight: BG_H,
      transform: DEFAULT_COMPOSITE_TRANSFORM,
      outputFormat: "jpeg",
      jpegQuality: 92,
    });

    const pngCorner = (await decodeBlobPixels(png.blob)).data.slice(0, 4);
    const jpegCorner = (await decodeBlobPixels(jpeg.blob)).data.slice(0, 4);

    // Transparent corner in PNG (alpha === 0).
    expect(pngCorner[3]).toBe(0);
    // Solid white corner in JPEG (alpha === 255, RGB ~ 255).
    expect(jpegCorner[3]).toBe(255);
    expect(jpegCorner[0]!).toBeGreaterThan(250);
    expect(jpegCorner[1]!).toBeGreaterThan(250);
    expect(jpegCorner[2]!).toBeGreaterThan(250);
  });

  it("both PNG and JPEG differ from the neutral composite once adjustments are applied", async () => {
    const subject = await makeSubjectDataUrl();
    const bg = await makePngDataUrl(BG_W, BG_H, { r: BG_RGB[0], g: BG_RGB[1], b: BG_RGB[2], a: 255 });

    const neutral = { ...DEFAULT_COMPOSITE_TRANSFORM };
    const adjusted = {
      ...DEFAULT_COMPOSITE_TRANSFORM,
      scale: 1.2,
      shadowBlur: 75,
      brightness: 30,
      contrast: 30,
      tone: 40,
      warmth: -40,
    };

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
