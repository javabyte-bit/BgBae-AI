import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Mock @/lib/client-composite to assert exact orchestration: direct live <canvas>
// painting on every drag frame (zero PNG blob encoding during drag), stale-cache
// invalidation on background swap, color/transparent modes, reset, and export.
const mocks = vi.hoisted(() => ({
  drawSpy: vi.fn((_params: unknown) => ({ width: 1200, height: 900 })),
  renderSpy: vi.fn((_params: unknown) =>
    Promise.resolve({
      blob: new Blob(["preview"], { type: "image/png" }),
      width: 1200,
      height: 900,
      mimeType: "image/png" as const,
    }),
  ),
  preload: vi.fn<(subjectSrc: string, bgSrc: string) => Promise<[unknown, unknown]>>(() =>
    Promise.resolve([{ kind: "subject" }, { kind: "bg" }]),
  ),
  loadImage: vi.fn<(src: string) => Promise<unknown>>((src: string) => Promise.resolve({ src })),
}));

vi.mock("@/lib/client-composite", () => ({
  drawCompositeToCanvas: (params: unknown) => mocks.drawSpy(params),
  renderClientCompositeBlob: (params: unknown) => mocks.renderSpy(params),
  preloadCompositeImages: (s: string, b: string) => mocks.preload(s, b),
  loadHtmlImage: (src: string) => mocks.loadImage(src),
}));

import {
  ReplaceBackgroundEditor,
  type ReplaceCompositeResult,
} from "@/components/bgbae/ReplaceBackgroundEditor";
import { DEFAULT_COMPOSITE_TRANSFORM } from "@/lib/image-validation";

const RESULT: ReplaceCompositeResult = {
  compositeDataUrl: "data:image/png;base64,COMPOSITE",
  subjectPngDataUrl: "data:image/png;base64,SUBJECT",
  width: 1200,
  height: 900,
  mimeType: "image/png",
  outputFormat: "png",
  downloadName: "subject-replaced.png",
  processingMs: 1200,
  compositeMs: 80,
  provider: "bria",
  compositingEngine: "sharp",
};

let objectUrlCounter = 0;
const createObjectURL = vi.fn(() => `blob:mock-${++objectUrlCounter}`);
const revokeObjectURL = vi.fn();

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  Object.defineProperty(URL, "createObjectURL", { writable: true, value: createObjectURL });
  Object.defineProperty(URL, "revokeObjectURL", { writable: true, value: revokeObjectURL });
});

beforeEach(() => {
  objectUrlCounter = 0;
  mocks.drawSpy.mockClear();
  mocks.drawSpy.mockReturnValue({ width: 1200, height: 900 });
  mocks.renderSpy.mockReset();
  mocks.renderSpy.mockResolvedValue({
    blob: new Blob(["preview"], { type: "image/png" }),
    width: 1200,
    height: 900,
    mimeType: "image/png",
  });
  mocks.preload.mockReset();
  mocks.preload.mockImplementation(() => Promise.resolve([{ kind: "subject" }, { kind: "bg" }]));
  mocks.loadImage.mockReset();
  mocks.loadImage.mockImplementation((src: string) => Promise.resolve({ src }));
});

afterEach(() => {
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
});

function renderEditor(props: { onResetAll?: () => void } = {}) {
  return render(
    <ReplaceBackgroundEditor
      result={RESULT}
      originalSubjectUrl="blob:original-subject"
      subjectFilename="subject.jpg"
      backgroundUrl="blob:new-background"
      onResetAll={props.onResetAll ?? (() => {})}
    />,
  );
}

function liveCanvas(): HTMLCanvasElement {
  return screen.getByRole("img", { name: "Final image with replaced background" }) as HTMLCanvasElement;
}

describe("ReplaceBackgroundEditor live editing", () => {
  it("renders all ten Reposition & Style sliders and no Apply button", () => {
    renderEditor();

    const sliders = screen.getAllByRole("slider");
    expect(sliders).toHaveLength(10);

    for (const label of [
      "Subject size",
      "Horizontal position",
      "Vertical position",
      "Rotation",
      "Shadow intensity",
      "Shadow blur",
      "Brightness",
      "Contrast",
      "Tone",
      "Warmth",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }

    expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
  });

  it("paints directly to the live canvas on every slider move without blob encoding", async () => {
    renderEditor();

    const initialImg = screen.getByAltText("Final image with replaced background") as HTMLImageElement;
    expect(initialImg.src).toBe(RESULT.compositeDataUrl);

    const sliders = screen.getAllByRole("slider");
    for (const slider of sliders) {
      fireEvent.keyDown(slider, { key: "ArrowRight" });
    }

    await waitFor(() => expect(mocks.drawSpy).toHaveBeenCalled());
    // Direct canvas painting must NOT invoke PNG blob encoding during dragging.
    expect(mocks.renderSpy).not.toHaveBeenCalled();

    const lastCall = mocks.drawSpy.mock.calls.at(-1)?.[0] as {
      transform: typeof DEFAULT_COMPOSITE_TRANSFORM;
    };
    expect(lastCall.transform).toEqual({
      scale: 0.79,
      offsetX: 1,
      offsetY: 1,
      rotation: 1,
      shadowIntensity: 29,
      shadowBlur: 36,
      brightness: 1,
      contrast: 1,
      tone: 1,
      warmth: 1,
    });

    await waitFor(() => expect(liveCanvas().className).toContain("block"));
  });

  it("updates the canvas repeatedly DURING a continuous drag (no trailing debounce)", async () => {
    renderEditor();

    const slider = screen.getAllByRole("slider")[0]!; // Subject size
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    await act(async () => {
      for (let i = 0; i < 8; i += 1) {
        fireEvent.keyDown(slider, { key: "ArrowRight" });
        await wait(25);
      }
    });

    expect(mocks.drawSpy.mock.calls.length).toBeGreaterThan(2);

    const scales = mocks.drawSpy.mock.calls.map(
      (call) => (call[0] as { transform: { scale: number } }).transform.scale,
    );
    expect(new Set(scales).size).toBeGreaterThan(1);
  });

  it("supports solid background color presets, custom HEX validation, Reset Color, and Transparent mode", async () => {
    renderEditor();

    // Switch to solid color mode.
    fireEvent.click(screen.getByRole("button", { name: "Color" }));

    for (const colorName of ["White", "Black", "Beige", "Pink", "Lavender", "Blue", "Green"]) {
      expect(
        screen.getByRole("button", { name: `Set background color to ${colorName}` }),
      ).toBeInTheDocument();
    }

    // Select Lavender preset.
    fireEvent.click(screen.getByRole("button", { name: "Set background color to Lavender" }));
    await waitFor(() => expect(mocks.drawSpy).toHaveBeenCalled());
    let last = mocks.drawSpy.mock.calls.at(-1)?.[0] as {
      backgroundMode: string;
      backgroundColor: string;
    };
    expect(last.backgroundMode).toBe("color");
    expect(last.backgroundColor).toBe("#E9E3FA");

    // Enter invalid HEX — shows validation error and does not corrupt backgroundColor.
    const hexInput = screen.getByLabelText("Custom background HEX color") as HTMLInputElement;
    fireEvent.change(hexInput, { target: { value: "#zzzz" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/invalid hex/i);

    // Enter valid 3-digit shorthand HEX — normalizes & updates preview live.
    fireEvent.change(hexInput, { target: { value: "#f0a" } });
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => {
      const latest = mocks.drawSpy.mock.calls.at(-1)?.[0] as { backgroundColor: string };
      expect(latest.backgroundColor).toBe("#FF00AA");
    });

    // Reset Color returns to #FFFFFF.
    fireEvent.click(screen.getByRole("button", { name: "Reset Color" }));
    await waitFor(() => {
      const latest = mocks.drawSpy.mock.calls.at(-1)?.[0] as { backgroundColor: string };
      expect(latest.backgroundColor).toBe("#FFFFFF");
    });
    expect(hexInput.value).toBe("#FFFFFF");

    // Switch to Transparent mode.
    fireEvent.click(screen.getByRole("button", { name: "None" }));
    await waitFor(() => {
      const latest = mocks.drawSpy.mock.calls.at(-1)?.[0] as { backgroundMode: string };
      expect(latest.backgroundMode).toBe("transparent");
    });

    // Leaving Color mode after an invalid HEX entry clears the stale error alert.
    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    fireEvent.change(screen.getByLabelText("Custom background HEX color"), {
      target: { value: "#zzzz" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/invalid hex/i);
    fireEvent.click(screen.getByRole("button", { name: "Image" }));
    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Custom background HEX color") as HTMLInputElement).value).toBe(
      "#FFFFFF",
    );
  });

  it("Reset restores all ten defaults, background mode/color, and the original server preview", async () => {
    renderEditor();

    const sliders = screen.getAllByRole("slider");
    for (const slider of sliders) {
      fireEvent.keyDown(slider, { key: "ArrowRight" });
    }
    fireEvent.click(screen.getByRole("button", { name: "Color" }));
    fireEvent.click(screen.getByRole("button", { name: "Set background color to Blue" }));

    await waitFor(() => expect(mocks.drawSpy).toHaveBeenCalled());

    mocks.drawSpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    await waitFor(() => {
      const img = screen.getByAltText("Final image with replaced background") as HTMLImageElement;
      expect(img.src).toBe(RESULT.compositeDataUrl);
    });

    expect(
      screen.getByText(`${Math.round(DEFAULT_COMPOSITE_TRANSFORM.scale * 100)}%`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${DEFAULT_COMPOSITE_TRANSFORM.shadowIntensity}%`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${DEFAULT_COMPOSITE_TRANSFORM.shadowBlur}%`),
    ).toBeInTheDocument();
    // Brightness, Contrast, Tone, and Warmth all return to bare "0".
    expect(screen.getAllByText("0")).toHaveLength(4);
    // Background mode returns to Image.
    expect(screen.getByRole("button", { name: "Image" })).toHaveAttribute("aria-pressed", "true");
    // No further local draw runs once back on the original server composite.
    expect(mocks.drawSpy).not.toHaveBeenCalled();
  });

  it("does not reuse a stale cached layer when the background is swapped", async () => {
    let preloadCalls = 0;
    let releasePreload: (value: [unknown, unknown]) => void = () => {};
    mocks.preload.mockReset();
    mocks.preload.mockImplementation(() => {
      preloadCalls += 1;
      if (preloadCalls === 1) return Promise.resolve([{ mount: true }, { mount: true }]);
      return new Promise<[unknown, unknown]>((resolve) => {
        releasePreload = resolve;
      });
    });

    renderEditor();
    await act(async () => {}); // flush mount preload

    const input = screen.getByLabelText("Choose a new background image") as HTMLInputElement;
    const file = new File(["x"], "new-bg.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });

    await waitFor(() => expect(mocks.loadImage).toHaveBeenCalledWith("blob:mock-1"));
    await waitFor(() => expect(mocks.drawSpy).toHaveBeenCalled());
    const immediate = mocks.drawSpy.mock.calls.at(-1)?.[0] as {
      backgroundImage: { src?: string };
    };
    expect(immediate.backgroundImage).toEqual({ src: "blob:mock-1" });
    expect(immediate.backgroundImage).not.toEqual({ mount: true });

    const before = mocks.drawSpy.mock.calls.length;
    await act(async () => {
      releasePreload([{ decoded: true }, { decoded: true }]);
    });
    await waitFor(() => expect(mocks.drawSpy.mock.calls.length).toBeGreaterThan(before));
    const after = mocks.drawSpy.mock.calls.at(-1)?.[0] as { backgroundImage: unknown };
    expect(after.backgroundImage).toEqual({ decoded: true });
  });

  it("Reset all requires confirmation before it clears the workspace", async () => {
    const onResetAll = vi.fn();
    renderEditor({ onResetAll });

    fireEvent.click(screen.getByRole("button", { name: "Reset all" }));

    const confirm = await screen.findByRole("button", { name: "Start over" });
    expect(onResetAll).not.toHaveBeenCalled();

    fireEvent.click(confirm);
    await waitFor(() => expect(onResetAll).toHaveBeenCalledTimes(1));
  });

  it("Download PNG uses server composite only when unedited in image mode; color/transparent re-render client-side", async () => {
    renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "Download PNG" }));
    expect(mocks.renderSpy).not.toHaveBeenCalled();

    // Switching to transparent mode and downloading PNG MUST re-render client-side.
    fireEvent.click(screen.getByRole("button", { name: "None" }));
    fireEvent.click(screen.getByRole("button", { name: "Download PNG" }));
    await waitFor(() => expect(mocks.renderSpy).toHaveBeenCalled());
    let call = mocks.renderSpy.mock.calls.at(-1)?.[0] as {
      outputFormat: string;
      backgroundMode: string;
    };
    expect(call.outputFormat).toBe("png");
    expect(call.backgroundMode).toBe("transparent");

    fireEvent.click(screen.getByRole("button", { name: "Download JPG" }));
    await waitFor(() => {
      const latest = mocks.renderSpy.mock.calls.at(-1)?.[0] as { outputFormat: string };
      expect(latest.outputFormat).toBe("jpeg");
    });
  });
});
