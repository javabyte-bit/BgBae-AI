import sharp from "sharp";
import { describe, expect, it } from "vitest";

import {
  compositeSubjectOnBackground,
  CompositingError,
  isSharpAvailable,
} from "@/lib/compositing.server";
import {
  clampCompositeTransform,
  DEFAULT_COMPOSITE_TRANSFORM,
  detectImageSignature,
  parseCompositeTransformFromFormData,
  sanitizeCompositeFilename,
  uint8ToBase64,
} from "@/lib/image-validation";

async function makeSubjectPng(): Promise<Uint8Array> {
  // 200x200 transparent PNG with a solid coral square centered inside
  const subjectSquare = await sharp({
    create: { width: 80, height: 80, channels: 4, background: { r: 227, g: 82, b: 82, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const canvas = await sharp({
    create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: subjectSquare, left: 60, top: 60 }])
    .png()
    .toBuffer();

  return new Uint8Array(canvas);
}

async function makeBackgroundImage(format: "png" | "jpeg", alpha = 1): Promise<Uint8Array> {
  const base = sharp({
    create: {
      width: 400,
      height: 300,
      channels: 4,
      background: { r: 255, g: 242, b: 237, alpha },
    },
  });
  const buf = format === "png" ? await base.png().toBuffer() : await base.jpeg().toBuffer();
  return new Uint8Array(buf);
}

describe("Replace Background helpers", () => {
  it("clamps transform values safely within bounds", () => {
    const clamped = clampCompositeTransform({
      scale: 99,
      offsetX: -500,
      offsetY: Number.NaN,
      rotation: 720,
      shadowIntensity: -10,
    });

    expect(clamped.scale).toBe(1.8);
    expect(clamped.offsetX).toBe(-100);
    expect(clamped.offsetY).toBe(DEFAULT_COMPOSITE_TRANSFORM.offsetY);
    expect(clamped.rotation).toBe(180);
    expect(clamped.shadowIntensity).toBe(0);
  });

  it("parses transform fields from FormData and sanitizes output filenames", () => {
    const form = new FormData();
    form.append("scale", "1.2");
    form.append("offsetX", "15");
    form.append("offsetY", "-10");
    form.append("rotation", "25");
    form.append("shadowIntensity", "60");
    form.append("shadowBlur", "50");
    form.append("brightness", "-30");
    form.append("contrast", "45");
    form.append("tone", "-20");
    form.append("warmth", "35");

    const parsed = parseCompositeTransformFromFormData(form);
    expect(parsed).toEqual({
      scale: 1.2,
      offsetX: 15,
      offsetY: -10,
      rotation: 25,
      shadowIntensity: 60,
      shadowBlur: 50,
      brightness: -30,
      contrast: 45,
      tone: -20,
      warmth: 35,
    });

    expect(sanitizeCompositeFilename("My Product!! (2).webp", "png")).toBe(
      "My-Product-2-replaced.png",
    );
    expect(sanitizeCompositeFilename("My Product!! (2).webp", "jpeg")).toBe(
      "My-Product-2-replaced.jpg",
    );
  });

  it("encodes Uint8Array to base64 accurately", () => {
    const bytes = new Uint8Array([72, 101, 108, 108, 111]); // "Hello"
    expect(uint8ToBase64(bytes)).toBe("SGVsbG8=");
  });
});

describe("Sharp server-side compositing engine", () => {
  it("reports Sharp as available in Node runtime", async () => {
    expect(await isSharpAvailable()).toBe(true);
  });

  it("composites a transparent PNG subject onto an opaque JPEG background as PNG", async () => {
    const subject = await makeSubjectPng();
    const bg = await makeBackgroundImage("jpeg");

    const result = await compositeSubjectOnBackground({
      subjectPngBytes: subject,
      backgroundBytes: bg,
      outputFormat: "png",
      transform: DEFAULT_COMPOSITE_TRANSFORM,
    });

    expect(result.engine).toBe("sharp");
    expect(result.mimeType).toBe("image/png");
    expect(result.width).toBe(400);
    expect(result.height).toBe(300);
    expect(detectImageSignature(result.bytes)).toBe("image/png");

    // Verify center pixel is coral subject color (not background cream)
    const { data, info } = await sharp(result.bytes)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const centerIdx = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
    expect(data[centerIdx]!).toBeGreaterThan(180); // R
    expect(data[centerIdx + 1]!).toBeLessThan(120); // G
    expect(data[centerIdx + 2]!).toBeLessThan(120); // B
  });

  it("preserves JPEG export, handles rotation, shadow, and extreme off-edge clipping safely", async () => {
    const subject = await makeSubjectPng();
    const bg = await makeBackgroundImage("png", 1);

    const result = await compositeSubjectOnBackground({
      subjectPngBytes: subject,
      backgroundBytes: bg,
      outputFormat: "jpeg",
      jpegQuality: 88,
      transform: {
        scale: 1.5,
        offsetX: 48, // partially off right edge
        offsetY: -40, // partially off top edge
        rotation: 33,
        shadowIntensity: 80,
      },
    });

    expect(result.mimeType).toBe("image/jpeg");
    expect(result.hasAlpha).toBe(false);
    expect(detectImageSignature(result.bytes)).toBe("image/jpeg");
    expect(result.width).toBe(400);
    expect(result.height).toBe(300);
  });

  it("preserves alpha transparency when PNG background has alpha", async () => {
    const subject = await makeSubjectPng();
    const bg = await makeBackgroundImage("png", 0); // fully transparent bg

    const result = await compositeSubjectOnBackground({
      subjectPngBytes: subject,
      backgroundBytes: bg,
      outputFormat: "png",
      transform: { scale: 0.5, offsetX: 0, offsetY: 0, rotation: 0, shadowIntensity: 0 },
    });

    expect(result.hasAlpha).toBe(true);
    const meta = await sharp(result.bytes).metadata();
    expect(meta.hasAlpha).toBe(true);
  });

  it("rejects corrupted background bytes with a clean CompositingError", async () => {
    const subject = await makeSubjectPng();
    const garbage = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    await expect(
      compositeSubjectOnBackground({
        subjectPngBytes: subject,
        backgroundBytes: garbage,
      }),
    ).rejects.toBeInstanceOf(CompositingError);
  });

  it("actually darkens the pixels beneath the subject as shadow intensity rises", async () => {
    const subject = await makeSubjectPng();
    const bg = await makeBackgroundImage("png", 1);

    // Mean luminance of a band just below the subject square — only the drop shadow
    // (not the opaque subject) can fall there, so any change is real rendered shadow.
    const shadowBandLuminance = async (shadowIntensity: number): Promise<number> => {
      const result = await compositeSubjectOnBackground({
        subjectPngBytes: subject,
        backgroundBytes: bg,
        outputFormat: "png",
        transform: { scale: 1, offsetX: 0, offsetY: 0, rotation: 0, shadowIntensity },
      });
      const { data, info } = await sharp(result.bytes).raw().toBuffer({ resolveWithObject: true });
      let sum = 0;
      let count = 0;
      for (let y = 212; y < 222; y += 1) {
        for (let x = 160; x < 240; x += 1) {
          const idx = (y * info.width + x) * info.channels;
          sum += 0.299 * data[idx]! + 0.587 * data[idx + 1]! + 0.114 * data[idx + 2]!;
          count += 1;
        }
      }
      return sum / count;
    };

    const none = await shadowBandLuminance(0);
    const subtle = await shadowBandLuminance(25);
    const visible = await shadowBandLuminance(50);
    const strong = await shadowBandLuminance(75);
    const strongest = await shadowBandLuminance(100);

    // 0% leaves the raw background; every higher level measurably darkens it further.
    expect(subtle).toBeLessThan(none - 5);
    expect(visible).toBeLessThan(subtle - 5);
    expect(strong).toBeLessThan(visible - 5);
    expect(strongest).toBeLessThan(strong - 5);
  });

  it("handles shadowBlur: 0, tone, and warmth safely on Sharp", async () => {
    const subject = await makeSubjectPng();
    const bg = await makeBackgroundImage("png", 1);

    const sharpShadow = await compositeSubjectOnBackground({
      subjectPngBytes: subject,
      backgroundBytes: bg,
      outputFormat: "png",
      transform: {
        ...DEFAULT_COMPOSITE_TRANSFORM,
        shadowIntensity: 60,
        shadowBlur: 0,
        tone: 40,
        warmth: 50,
      },
    });

    expect(sharpShadow.mimeType).toBe("image/png");
    expect(detectImageSignature(sharpShadow.bytes)).toBe("image/png");
  });
});
