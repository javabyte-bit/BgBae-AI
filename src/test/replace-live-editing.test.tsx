import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real renderer needs a browser canvas; we only assert that the editor wires
// every slider into a client-side re-render (no API calls) with the right transform.
const renderSpy = vi.fn();

vi.mock("@/lib/client-composite", () => ({
  renderClientCompositeBlob: (...args: unknown[]) => renderSpy(...args),
  preloadCompositeImages: () => Promise.resolve([{}, {}]),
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
});

afterEach(() => {
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
});

function renderEditor() {
  return render(
    <ReplaceBackgroundEditor
      result={RESULT}
      originalSubjectUrl="blob:original-subject"
      subjectFilename="subject.jpg"
      backgroundUrl="blob:new-background"
      onProcessAgain={() => {}}
      onResetAll={() => {}}
    />,
  );
}

function previewImg(): HTMLImageElement {
  return screen.getByAltText("Final image with replaced background") as HTMLImageElement;
}

describe("ReplaceBackgroundEditor live editing", () => {
  it("renders exactly the five Reposition & Style sliders and no Apply button", () => {
    renderEditor();

    const sliders = screen.getAllByRole("slider");
    expect(sliders).toHaveLength(5);

    for (const label of [
      "Subject size",
      "Horizontal position",
      "Vertical position",
      "Rotation",
      "Shadow intensity",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }

    expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
  });

  it("re-renders the composite preview locally when each slider moves (no API call)", async () => {
    renderEditor();

    expect(previewImg().src).toBe(RESULT.compositeDataUrl);

    const sliders = screen.getAllByRole("slider");
    // Nudge every slider: size, X, Y, rotation, shadow.
    for (const slider of sliders) {
      fireEvent.keyDown(slider, { key: "ArrowRight" });
    }

    await waitFor(() => expect(renderSpy).toHaveBeenCalled());

    // The latest call must carry the combined transform of all five sliders,
    // computed entirely client-side against the isolated subject + background.
    const lastCall = renderSpy.mock.calls.at(-1)?.[0] as { transform: typeof DEFAULT_COMPOSITE_TRANSFORM };
    expect(lastCall.transform).toEqual({
      scale: 0.79,
      offsetX: 1,
      offsetY: 1,
      rotation: 1,
      shadowIntensity: 29,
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

  it("Reset restores all five defaults and the original server preview", async () => {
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
    expect(screen.getByText(`${Math.round(DEFAULT_COMPOSITE_TRANSFORM.scale * 100)}%`)).toBeInTheDocument();
    expect(screen.getByText(`${DEFAULT_COMPOSITE_TRANSFORM.shadowIntensity}%`)).toBeInTheDocument();

    // No further client render is triggered once we're back on the server composite.
    expect(renderSpy).not.toHaveBeenCalled();
  });
});
