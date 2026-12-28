import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceSection } from "@/components/bgbae/WorkspaceSection";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

class IntersectionObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

describe("WorkspaceSection — object URL lifetime", () => {
  let nextId = 0;
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let createdImages: Array<{ src: string; naturalWidth: number; naturalHeight: number; onload: (() => void) | null }>;

  beforeEach(() => {
    nextId = 0;
    createdImages = [];
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          configured: true,
          provider: "knockout",
          cloudinaryConfigured: false,
          compositingAvailable: true,
          compositingEngine: "sharp",
          missingEnvVars: [],
        }),
      })),
    );
    createObjectURL = vi.fn(() => `blob:test-${++nextId}`);
    revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      writable: true,
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      writable: true,
      configurable: true,
      value: revokeObjectURL,
    });
    vi.stubGlobal(
      "Image",
      class FakeImage {
        src = "";
        naturalWidth = 600;
        naturalHeight = 450;
        onload: (() => void) | null = null;
        constructor() {
          createdImages.push(this);
        }
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never revokes subject or background blob URLs when image dimensions finish probing", async () => {
    render(<WorkspaceSection externalFile={null} />);

    fireEvent.click(screen.getByRole("tab", { name: /replace background/i }));

    const subjectInput = await screen.findByLabelText("Upload Subject Image");
    const backgroundInput = await screen.findByLabelText("Upload New Background Image");

    fireEvent.change(subjectInput, {
      target: { files: [new File(["s"], "subject.png", { type: "image/png" })] },
    });
    fireEvent.change(backgroundInput, {
      target: { files: [new File(["b"], "background.png", { type: "image/png" })] },
    });

    await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));

    // Simulate browser completing the dimension probe on both images.
    await act(async () => {
      for (const img of createdImages) img.onload?.();
    });

    // Neither active blob URL may be revoked when the wrapper object gets its dimensions.
    expect(revokeObjectURL).not.toHaveBeenCalledWith("blob:test-1");
    expect(revokeObjectURL).not.toHaveBeenCalledWith("blob:test-2");
    expect(screen.getAllByText(/600 × 450 px/)).toHaveLength(2);
  });

  it("keeps backend capability checks without showing a provider status badge", async () => {
    render(<WorkspaceSection externalFile={null} />);

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/processing/capabilities",
        expect.objectContaining({ credentials: "include" }),
      ),
    );
    expect(screen.queryByText(/Live API ready/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Knockout API \+ Sharp compositing/i)).not.toBeInTheDocument();
  });

  it("refreshes credits after a successful image removal", async () => {
    const onCreditsChanged = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/processing/remove-background")) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { "content-type": "image/png", "x-bgbae-provider": "knockout" },
        });
      }
      return new Response(JSON.stringify({
        configured: true,
        provider: "knockout",
        cloudinaryConfigured: false,
        compositingAvailable: true,
        compositingEngine: "sharp",
        missingEnvVars: [],
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <WorkspaceSection
        externalFile={{ file: new File(["image"], "photo.png", { type: "image/png" }), nonce: 1 }}
        onCreditsChanged={onCreditsChanged}
      />,
    );

    await waitFor(() => expect(createdImages).toHaveLength(1));
    await act(async () => { createdImages[0]?.onload?.(); });
    fireEvent.click(await screen.findByRole("button", { name: "Remove background" }));

    await waitFor(() => expect(onCreditsChanged).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/processing/remove-background",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("refreshes credits after a failed image removal so backend refunds are visible", async () => {
    const onCreditsChanged = vi.fn();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/processing/remove-background")) {
        return new Response(JSON.stringify({ ok: false, code: "PROVIDER_ERROR", error: "Provider failed; credits refunded." }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({
        configured: true,
        provider: "knockout",
        cloudinaryConfigured: false,
        compositingAvailable: true,
        compositingEngine: "sharp",
        missingEnvVars: [],
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <WorkspaceSection
        externalFile={{ file: new File(["image"], "photo.png", { type: "image/png" }), nonce: 1 }}
        onCreditsChanged={onCreditsChanged}
      />,
    );

    await waitFor(() => expect(createdImages).toHaveLength(1));
    await act(async () => { createdImages[0]?.onload?.(); });
    fireEvent.click(await screen.findByRole("button", { name: "Remove background" }));

    await waitFor(() => expect(onCreditsChanged).toHaveBeenCalledTimes(1));
  });
});
