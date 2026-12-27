import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { computeSubjectGeometry, renderClientCompositeBlob } from "@/lib/client-composite";
import {
  BACKGROUND_COLOR_PRESETS,
  computeCompositeShadow,
  isValidHexColor,
  normalizeHexColor,
  type CompositeTransform,
} from "@/lib/image-validation";

// A background of 1200x900 and a portrait subject of 600x800 keep the expected
// numbers easy to reason about by hand.
const BG = { naturalWidth: 1200, naturalHeight: 900 } as HTMLImageElement;
const SUBJECT = { naturalWidth: 600, naturalHeight: 800 } as HTMLImageElement;

interface ShadowSnapshot {
  color: string;
  blur: number;
  offsetX: number;
  offsetY: number;
}

type Call = { name: string; args: unknown[]; shadow?: ShadowSnapshot };

interface FakeCtx {
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: string;
  fillStyle: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save: () => void;
  restore: () => void;
  translate: (...args: number[]) => void;
  rotate: (...args: number[]) => void;
  clearRect: (...args: number[]) => void;
  fillRect: (...args: number[]) => void;
  drawImage: (...args: unknown[]) => void;
}

interface FakeCanvas {
  canvas: HTMLCanvasElement;
  calls: Call[];
}

function createFakeCanvas(): FakeCanvas {
  const calls: Call[] = [];
  const ctx = {} as FakeCtx;
  ctx.imageSmoothingEnabled = false;
  ctx.imageSmoothingQuality = "low";
  ctx.fillStyle = "";
  ctx.shadowColor = "";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.save = () => calls.push({ name: "save", args: [] });
  ctx.restore = () => calls.push({ name: "restore", args: [] });
  ctx.translate = (...args) => calls.push({ name: "translate", args });
  ctx.rotate = (...args) => calls.push({ name: "rotate", args });
  ctx.clearRect = (...args) => calls.push({ name: "clearRect", args });
  ctx.fillRect = (...args) => calls.push({ name: "fillRect", args });
  ctx.drawImage = (...args) =>
    calls.push({
      name: "drawImage",
      args,
      shadow: {
        color: ctx.shadowColor,
        blur: ctx.shadowBlur,
        offsetX: ctx.shadowOffsetX,
        offsetY: ctx.shadowOffsetY,
      },
    });

  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ctx,
    toBlob: (cb: (b: Blob) => void, type: string) => cb(new Blob(["x"], { type })),
  } as unknown as HTMLCanvasElement;

  return { canvas, calls };
}

let lastFake: FakeCanvas | null = null;
let originalCreateElement: typeof document.createElement;

beforeEach(() => {
  originalCreateElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    if (tag === "canvas") {
      lastFake = createFakeCanvas();
      return lastFake.canvas;
    }
    return originalCreateElement(tag as keyof HTMLElementTagNameMap);
  }) as typeof document.createElement);
});

afterEach(() => {
  vi.restoreAllMocks();
  lastFake = null;
});

function render(transform: CompositeTransform) {
  return renderClientCompositeBlob({
    subjectSrc: "data:image/png;base64,SUBJECT",
    backgroundSrc: "data:image/png;base64,BG",
    subjectImage: SUBJECT,
    backgroundImage: BG,
    transform,
    outputFormat: "png",
    jpegQuality: 92,
  });
}

function callNames(calls: Call[]): string[] {
  return calls.map((c) => c.name);
}

function lastShadowSnapshot(calls: Call[]): ShadowSnapshot {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const call = calls[i]!;
    if (call.name === "drawImage" && call.shadow) return call.shadow;
  }
  throw new Error("no drawImage call recorded");
}

const shadowAlphaOf = (snapshot: ShadowSnapshot): number =>
  Number(String(snapshot.color).match(/[\d.]+\)$/)?.[0].replace(")", ""));

// The three combinations from the bug report.
const TEST_1: CompositeTransform = {
  scale: 1.5,
  offsetX: 50,
  offsetY: 0,
  rotation: 45,
  shadowIntensity: 50,
  shadowBlur: 35,
  brightness: 0,
  contrast: 0,
  tone: 0,
  warmth: 0,
};
const TEST_2: CompositeTransform = {
  scale: 0.7,
  offsetX: -40,
  offsetY: 30,
  rotation: 139,
  shadowIntensity: 90,
  shadowBlur: 35,
  brightness: 0,
  contrast: 0,
  tone: 0,
  warmth: 0,
};
const TEST_3: CompositeTransform = {
  scale: 1.2,
  offsetX: 0,
  offsetY: -40,
  rotation: -90,
  shadowIntensity: 0,
  shadowBlur: 35,
  brightness: 0,
  contrast: 0,
  tone: 0,
  warmth: 0,
};

describe("computeSubjectGeometry — slider value to pixel mapping", () => {
  it("keeps the background canvas fixed regardless of transform", () => {
    const a = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: TEST_1,
    });
    const b = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: TEST_2,
    });
    expect([a.canvasWidth, a.canvasHeight]).toEqual([1200, 900]);
    expect([b.canvasWidth, b.canvasHeight]).toEqual([1200, 900]);
  });

  it("Test 1 (150% / +50% / 0% / 45° / 50%) maps to the expected geometry", () => {
    const g = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: TEST_1,
    });
    // baseFitScale = min(1200/600, 900/800) = 1.125 -> base draw 675 x 900.
    expect(g.drawWidth).toBeCloseTo(675 * 1.5, 5); // 1012.5
    expect(g.drawHeight).toBeCloseTo(900 * 1.5, 5); // 1350
    // Centre moves right by exactly half the canvas for +50%.
    expect(g.centerX).toBeCloseTo(1200 / 2 + 0.5 * 1200, 5); // 1200
    expect(g.centerY).toBeCloseTo(450, 5);
    expect(g.rotationDeg).toBe(45);
  });

  it("Test 2 (70% / -40% / +30% / 139° / 90%) maps to the expected geometry", () => {
    const g = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: TEST_2,
    });
    expect(g.drawWidth).toBeCloseTo(675 * 0.7, 5); // 472.5
    expect(g.drawHeight).toBeCloseTo(900 * 0.7, 5); // 630
    expect(g.centerX).toBeCloseTo(600 - 0.4 * 1200, 5); // 120
    expect(g.centerY).toBeCloseTo(450 + 0.3 * 900, 5); // 720
    expect(g.rotationDeg).toBe(139);
  });

  it("Test 3 (120% / 0% / -40% / -90° / 0%) maps to the expected geometry", () => {
    const g = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: TEST_3,
    });
    expect(g.drawWidth).toBeCloseTo(675 * 1.2, 5); // 810
    expect(g.drawHeight).toBeCloseTo(900 * 1.2, 5); // 1080
    expect(g.centerX).toBeCloseTo(600, 5);
    expect(g.centerY).toBeCloseTo(450 - 0.4 * 900, 5); // 90
    expect(g.rotationDeg).toBe(-90);
  });

  it("scales the subject linearly about its own centre (background untouched)", () => {
    const base = { ...TEST_1, scale: 1, offsetX: 0, offsetY: 0, rotation: 0 };
    const small = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: { ...base, scale: 0.5 },
    });
    const large = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: { ...base, scale: 1.5 },
    });
    expect(large.drawWidth / small.drawWidth).toBeCloseTo(3, 5);
    // The centre (the rotation/scale pivot) does not move when only scale changes.
    expect(small.centerX).toBeCloseTo(large.centerX, 5);
    expect(small.centerY).toBeCloseTo(large.centerY, 5);
  });

  it("moves the subject's centre proportionally to the displayed offset percentage", () => {
    const mid = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: { ...TEST_3, scale: 1, offsetX: 0, offsetY: 0, rotation: 0 },
    });
    const moved = computeSubjectGeometry({
      backgroundWidth: 1200,
      backgroundHeight: 900,
      subjectWidth: 600,
      subjectHeight: 800,
      transform: { ...TEST_3, scale: 1, offsetX: 25, offsetY: -10, rotation: 0 },
    });
    expect(moved.centerX - mid.centerX).toBeCloseTo(0.25 * 1200, 5);
    expect(moved.centerY - mid.centerY).toBeCloseTo(-0.1 * 900, 5);
  });
});

describe("renderClientCompositeBlob — canvas pipeline order and conversions", () => {
  it("draws the background untransformed, then rotates the subject about its centre", async () => {
    await render(TEST_1);
    const calls = lastFake!.calls;

    expect(callNames(calls)).toEqual([
      "clearRect", // png -> transparent start
      "drawImage", // background, full canvas
      "save",
      "translate",
      "rotate",
      "drawImage", // subject, centred
      "restore",
    ]);

    // Background: drawn at (0,0) covering the whole fixed canvas, no transform applied.
    const bgDraw = calls[1]!;
    expect(bgDraw.args[0]).toBe(BG);
    expect(bgDraw.args.slice(1)).toEqual([0, 0, 1200, 900]);

    // Subject pivot = the computed centre; rotation converts degrees -> radians (clockwise).
    expect(calls[3]!.args).toEqual([1200, 450]);
    expect(calls[4]!.args[0]).toBeCloseTo((45 * Math.PI) / 180, 10);

    // Subject drawn centred on its own centre (-w/2, -h/2) so scale/rotation pivot there.
    const subDraw = calls[5]!;
    expect(subDraw.args[0]).toBe(SUBJECT);
    expect(subDraw.args[1]).toBeCloseTo(-1012.5 / 2, 5);
    expect(subDraw.args[2]).toBeCloseTo(-1350 / 2, 5);
    expect(subDraw.args[3]).toBeCloseTo(1012.5, 5);
    expect(subDraw.args[4]).toBeCloseTo(1350, 5);
  });

  it("converts 139° and negative rotations to the correct radians", async () => {
    await render(TEST_2);
    const rot2 = lastFake!.calls.find((c) => c.name === "rotate")!;
    expect(rot2.args[0]).toBeCloseTo((139 * Math.PI) / 180, 10);

    await render(TEST_3);
    const rot3 = lastFake!.calls.find((c) => c.name === "rotate")!;
    expect(rot3.args[0]).toBeCloseTo((-90 * Math.PI) / 180, 10);
  });

  it("omits the rotate call entirely at 0° (original orientation)", async () => {
    await render({ ...TEST_3, scale: 1, offsetX: 0, offsetY: 0, rotation: 0 });
    expect(callNames(lastFake!.calls)).not.toContain("rotate");
  });

  it("applies no shadow at 0% and a stronger shadow as intensity rises", async () => {
    await render(TEST_3); // shadowIntensity 0
    const noShadow = lastShadowSnapshot(lastFake!.calls);
    expect(noShadow.blur).toBe(0);
    expect(noShadow.color).toBe("transparent");

    await render({ ...TEST_3, shadowIntensity: 25, shadowBlur: 15 });
    const subtle = lastShadowSnapshot(lastFake!.calls);

    await render({ ...TEST_3, shadowIntensity: 50, shadowBlur: 45 });
    const visible = lastShadowSnapshot(lastFake!.calls);

    await render({ ...TEST_3, shadowIntensity: 100, shadowBlur: 85 });
    const strong = lastShadowSnapshot(lastFake!.calls);

    // Every shadow parameter grows with intensity/blur — not just the opacity.
    expect(subtle.blur).toBeGreaterThan(0);
    expect(visible.blur).toBeGreaterThan(subtle.blur);
    expect(strong.blur).toBeGreaterThan(visible.blur);
    expect(strong.offsetY).toBeGreaterThan(visible.offsetY);
    expect(visible.offsetY).toBeGreaterThan(subtle.offsetY);
    expect(shadowAlphaOf(visible)).toBeGreaterThan(shadowAlphaOf(subtle));
    expect(shadowAlphaOf(strong)).toBeGreaterThan(shadowAlphaOf(visible));
    // Shadow always falls downward; the background draw never carries a shadow.
    expect(strong.offsetX).toBe(0);
    const backgroundDraw = lastFake!.calls.find((c) => c.name === "drawImage");
    expect(backgroundDraw?.shadow?.blur).toBe(0);
  });

  it("fills solid color and transparent backgrounds properly without drawing bg image", async () => {
    await renderClientCompositeBlob({
      subjectSrc: "data:image/png;base64,SUBJECT",
      backgroundSrc: "data:image/png;base64,BG",
      subjectImage: SUBJECT,
      backgroundImage: BG,
      backgroundMode: "color",
      backgroundColor: "#F5E6D3",
      transform: TEST_3,
      outputFormat: "png",
      jpegQuality: 92,
    });
    expect(callNames(lastFake!.calls)).toEqual([
      "fillRect",
      "save",
      "translate",
      "rotate",
      "drawImage",
      "restore",
    ]);

    await renderClientCompositeBlob({
      subjectSrc: "data:image/png;base64,SUBJECT",
      backgroundSrc: "data:image/png;base64,BG",
      subjectImage: SUBJECT,
      backgroundImage: BG,
      backgroundMode: "transparent",
      transform: TEST_3,
      outputFormat: "png",
      jpegQuality: 92,
    });
    expect(callNames(lastFake!.calls)[0]).toBe("clearRect");

    await renderClientCompositeBlob({
      subjectSrc: "data:image/png;base64,SUBJECT",
      backgroundSrc: "data:image/png;base64,BG",
      subjectImage: SUBJECT,
      backgroundImage: BG,
      backgroundMode: "transparent",
      transform: TEST_3,
      outputFormat: "jpeg",
      jpegQuality: 92,
    });
    expect(callNames(lastFake!.calls)[0]).toBe("fillRect");
  });
});

describe("computeCompositeShadow — intensity mapping", () => {
  const W = 1200;
  const H = 900;

  it("returns null at 0% so no shadow is drawn", () => {
    expect(computeCompositeShadow(W, H, 0)).toBeNull();
  });

  it("increases blur, offset AND opacity monotonically across 25/50/75/100%", () => {
    const p25 = computeCompositeShadow(W, H, 25)!;
    const p50 = computeCompositeShadow(W, H, 50)!;
    const p75 = computeCompositeShadow(W, H, 75)!;
    const p100 = computeCompositeShadow(W, H, 100)!;

    expect(p25.blur).toBeGreaterThan(0);
    expect(p50.blur).toBeGreaterThan(p25.blur);
    expect(p75.blur).toBeGreaterThan(p50.blur);
    expect(p100.blur).toBeGreaterThan(p75.blur);

    expect(p50.offsetY).toBeGreaterThan(p25.offsetY);
    expect(p75.offsetY).toBeGreaterThan(p50.offsetY);
    expect(p100.offsetY).toBeGreaterThan(p75.offsetY);

    expect(p50.opacity).toBeGreaterThan(p25.opacity);
    expect(p75.opacity).toBeGreaterThan(p50.opacity);
    expect(p100.opacity).toBeGreaterThan(p75.opacity);
  });

  it("keeps 25% subtle yet visible and 100% strong but bounded", () => {
    const p25 = computeCompositeShadow(W, H, 25)!;
    const p100 = computeCompositeShadow(W, H, 100)!;
    expect(p25.opacity).toBeGreaterThan(0.15);
    expect(p25.opacity).toBeLessThan(0.3);
    expect(p100.opacity).toBeGreaterThan(0.5);
    expect(p100.opacity).toBeLessThanOrEqual(0.68);
    expect(p100.offsetX).toBe(0);
    expect(p100.offsetY).toBeGreaterThan(0);
  });

  it("scales with the canvas so preview and full-res export look identical", () => {
    const small = computeCompositeShadow(600, 450, 60, 40)!;
    const large = computeCompositeShadow(2400, 1800, 60, 40)!;
    expect(large.blur / small.blur).toBeCloseTo(4, 5);
    expect(large.offsetY / small.offsetY).toBeCloseTo(4, 0); // integer rounding tolerance
    expect(large.opacity).toBeCloseTo(small.opacity, 5);
    expect(large.color).toBe(small.color);
  });

  it("controls shadowBlur independently of shadowIntensity", () => {
    const crisp = computeCompositeShadow(W, H, 60, 0)!;
    const medium = computeCompositeShadow(W, H, 60, 40)!;
    const soft = computeCompositeShadow(W, H, 60, 100)!;

    expect(crisp.blur).toBe(0);
    expect(medium.blur).toBeGreaterThan(crisp.blur);
    expect(soft.blur).toBeGreaterThan(medium.blur);
    expect(crisp.opacity).toBeCloseTo(medium.opacity, 5);
    expect(medium.opacity).toBeCloseTo(soft.opacity, 5);
  });
});

describe("HEX color validation and presets", () => {
  it("normalizes valid 3-digit and 6-digit HEX strings and rejects invalid ones", () => {
    expect(normalizeHexColor("#fff")).toBe("#FFFFFF");
    expect(normalizeHexColor("abc")).toBe("#AABBCC");
    expect(normalizeHexColor("#e35252")).toBe("#E35252");
    expect(normalizeHexColor(" 1a2b3c ")).toBe("#1A2B3C");
    expect(isValidHexColor("#123456")).toBe(true);

    expect(normalizeHexColor("")).toBeNull();
    expect(normalizeHexColor("#12")).toBeNull();
    expect(normalizeHexColor("#gggggg")).toBeNull();
    expect(normalizeHexColor("#1234567")).toBeNull();
    expect(isValidHexColor("coral")).toBe(false);
  });

  it("exposes all seven required background color presets with valid HEX values", () => {
    const labels = BACKGROUND_COLOR_PRESETS.map((p) => p.label);
    expect(labels).toEqual(["White", "Black", "Beige", "Pink", "Lavender", "Blue", "Green"]);
    for (const preset of BACKGROUND_COLOR_PRESETS) {
      expect(normalizeHexColor(preset.hex)).toBe(preset.hex);
    }
  });
});
