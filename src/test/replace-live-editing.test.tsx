import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real renderer needs a browser canvas; we only assert that the editor wires
// every slider into a client-side re-render (no API calls) with the right transform.
// `renderSpy` records the compositor options; `preload` can be paused to simulate the
// window between swapping a background and that image finishing its decode.
const mocks = vi.hoisted(() => ({
  renderSpy: vi.fn(),
  preload: vi.fn(() => Promise.resolve([{}, {}])),
}));

vi.mock("@/lib/client-composite", () => ({
  renderClientCompositeBlob: (...args: unknown[]) => mocks.renderSpy(...args),
  preloadCompositeImages: () => mocks.preload(),
}));

const renderSpy = mocks.renderSpy;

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

// Radix Slider measures its thumb with ResizeObserver, which jsdom does not provide.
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
  renderSpy.mockReset();
  renderSpy.mockResolvedValue({
    blob: new Blob(["preview"], { type: "image/png" }),
    width: 10,
    height: 10,
    mimeType: "image/png",
  });
  mocks.preload.mockReset();
  mocks.preload.mockImplementation(() => Promise.resolve([{}, {}]));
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

function previewImg(): HTMLImageElement {
  return screen.getByAltText("Final image with replaced background") as HTMLImageElement;
}

describe("ReplaceBackgroundEditor live editing", () => {
  it("renders exactly the seven Reposition & Style sliders and no Apply button", () => {
    renderEditor();

    const sliders = screen.getAllByRole("slider");
    expect(sliders).toHaveLength(7);

    for (const label of [
      "Subject size",
      "Horizontal position",
      "Vertical position",
      "Rotation",
      "Shadow intensity",
      "Brightness",
      "Contrast",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }

    expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
  });

  it("re-renders the composite preview locally when each slider moves (no API call)", async () => {
    renderEditor();

    expect(previewImg().src).toBe(RESULT.compositeDataUrl);

    const sliders = screen.getAllByRole("slider");
    // Nudge every slider: size, X, Y, rotation, shadow, brightness, contrast.
    for (const slider of sliders) {
      fireEvent.keyDown(slider, { key: "ArrowRight" });
    }

    await waitFor(() => expect(renderSpy).toHaveBeenCalled());

    // The latest call must carry the combined transform of all seven sliders,
    // computed entirely client-side against the isolated subject + background.
    const lastCall = renderSpy.mock.calls.at(-1)?.[0] as {
      transform: typeof DEFAULT_COMPOSITE_TRANSFORM;
    };
    expect(lastCall.transform).toEqual({
      scale: 0.79,
      offsetX: 1,
      offsetY: 1,
      rotation: 1,
      shadowIntensity: 29,
      brightness: 1,
      contrast: 1,
    });

    // Preview shows the freshly rendered blob, not the server composite.
    await waitFor(() => expect(previewImg().src).toBe("blob:mock-1"));
  });

  it("updates the preview repeatedly DURING a continuous drag (no trailing debounce)", async () => {
    renderEditor();

    const slider = screen.getAllByRole("slider")[0]!; // Subject size
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    // Simulate holding and dragging: repeated value changes ~25 ms apart. A trailing
    // debounce clears its own timer on every change and would fire only ONCE, after the
    // drag ends; the per-frame scheduler must paint on intermediate frames too.
    await act(async () => {
      for (let i = 0; i < 8; i += 1) {
        fireEvent.keyDown(slider, { key: "ArrowRight" });
        await wait(25);
      }
    });

    expect(renderSpy.mock.calls.length).toBeGreaterThan(2);

    const scales = renderSpy.mock.calls.map(
      (call) => (call[0] as { transform: { scale: number } }).transform.scale,
    );
    // Distinct intermediate scales prove frames rendered mid-drag, not just at the end.
    expect(new Set(scales).size).toBeGreaterThan(1);
  });

  it("Reset restores all seven defaults and the original server preview", async () => {
    renderEditor();

    const sliders = screen.getAllByRole("slider");
    for (const slider of sliders) {
      fireEvent.keyDown(slider, { key: "ArrowRight" });
    }
    await waitFor(() => expect(renderSpy).toHaveBeenCalled());
    await waitFor(() => expect(previewImg().src).toBe("blob:mock-1"));

    renderSpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    await waitFor(() => expect(previewImg().src).toBe(RESULT.compositeDataUrl));

    // Defaults are restored (labels reflect DEFAULT_COMPOSITE_TRANSFORM).
    expect(
      screen.getByText(`${Math.round(DEFAULT_COMPOSITE_TRANSFORM.scale * 100)}%`),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`${DEFAULT_COMPOSITE_TRANSFORM.shadowIntensity}%`),
    ).toBeInTheDocument();
    // Brightness and Contrast both return to a bare "0" (offsets read "0%" / rotation "0°").
    expect(screen.getAllByText("0")).toHaveLength(2);

    // No further client render is triggered once we're back on the server composite.
    expect(renderSpy).not.toHaveBeenCalled();
  });

  it("composites a newly chosen background client-side (no API call, subject preserved)", async () => {
    renderEditor();

    const input = screen.getByLabelText("Choose a new background image") as HTMLInputElement;
    const file = new File(["x"], "new-bg.png", { type: "image/png" });

    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });

    await waitFor(() => expect(renderSpy).toHaveBeenCalled());

    const call = renderSpy.mock.calls.at(-1)?.[0] as {
      backgroundSrc: string;
      subjectSrc: string;
    };
    // The new background blob is used; the original background URL is not.
    expect(call.backgroundSrc).toBe("blob:mock-1");
    expect(call.backgroundSrc).not.toBe("blob:new-background");
    // The already-removed subject is reused (no AI removal repeated).
    expect(call.subjectSrc).toBe(RESULT.subjectPngDataUrl);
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

  it("Download PNG uses the server composite when unedited; Download JPG re-renders client-side", async () => {
    renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "Download PNG" }));
    // Unedited PNG download reuses the server composite — no client render needed.
    expect(renderSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Download JPG" }));
    await waitFor(() => expect(renderSpy).toHaveBeenCalled());
    const call = renderSpy.mock.calls.at(-1)?.[0] as { outputFormat: string };
    expect(call.outputFormat).toBe("jpeg");
  });

  it("does not reuse a stale cached layer when the background is swapped", async () => {
    // First preload (mount) resolves so the original layers ARE cached — the normal
    // steady state. The second preload (after the swap) is held pending so we can
    // inspect the repaint that happens BEFORE the new background has decoded.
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
    await act(async () => {}); // flush the mount preload so the layers are cached

    const input = screen.getByLabelText("Choose a new background image") as HTMLInputElement;
    const file = new File(["x"], "new-bg.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(input, { target: { files: [file] } });
    });

    await waitFor(() => expect(renderSpy).toHaveBeenCalled());
    const immediate = renderSpy.mock.calls.at(-1)?.[0] as {
      backgroundSrc: string;
      backgroundImage: unknown;
    };
    // The swap renders against the NEW src and must NOT fall back to the old cached image
    // (which would still be `{ mount: true }`), otherwise the preview and downloads would
    // keep showing the previous background.
    expect(immediate.backgroundSrc).toBe("blob:mock-1");
    expect(immediate.backgroundImage).toBeNull();

    // Once decoding completes the fresh layer is cached and another repaint is queued.
    const before = renderSpy.mock.calls.length;
    await act(async () => {
      releasePreload([{ decoded: true }, { decoded: true }]);
    });
    await waitFor(() => expect(renderSpy.mock.calls.length).toBeGreaterThan(before));
    const after = renderSpy.mock.calls.at(-1)?.[0] as { backgroundImage: unknown };
    expect(after.backgroundImage).toEqual({ decoded: true });
  });
});
