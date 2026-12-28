import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AIBackgroundGenerator } from "@/components/bgbae/AIBackgroundGenerator";

describe("AIBackgroundGenerator", () => {
  it("generates a preview and passes the image to Apply Background without another API request", async () => {
    const pngData = Buffer.from("generated background bytes").toString("base64");
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      ok: true,
      mimeType: "image/png",
      width: 640,
      height: 480,
      imageDataUrl: `data:image/png;base64,${pngData}`,
      imageSafety: { status: "unverified", userSafeMessage: "Image was not classifier checked." },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetcher);
    const onApplyBackground = vi.fn(async (_file: File) => undefined);

    render(<AIBackgroundGenerator canApplyBackground onApplyBackground={onApplyBackground} />);

    fireEvent.change(screen.getByLabelText("Describe your background"), {
      target: { value: "Warm ivory studio backdrop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate background" }));

    const preview = await screen.findByAltText("AI generated background: Warm ivory studio backdrop");
    expect(preview).toHaveAttribute("width", "640");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const requestInit = fetcher.mock.calls[0]?.[1];
    expect(requestInit?.method).toBe("POST");
    expect(new Headers(requestInit?.headers).get("Idempotency-Key")).toMatch(/^[\w-]{16,80}$/);

    fireEvent.click(screen.getByRole("button", { name: "Apply Background" }));
    await waitFor(() => expect(onApplyBackground).toHaveBeenCalledTimes(1));
    const generatedFile = onApplyBackground.mock.calls[0]?.[0];
    expect(generatedFile).toBeInstanceOf(File);
    expect(generatedFile).toMatchObject({ type: "image/png", name: "bgbae-generated-background.png" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps Apply Background disabled until a cutout is available", async () => {
    const pngData = Buffer.from("generated background bytes").toString("base64");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      ok: true,
      mimeType: "image/png",
      width: 2,
      height: 2,
      imageDataUrl: `data:image/png;base64,${pngData}`,
      imageSafety: { status: "unverified", userSafeMessage: "Image was not classifier checked." },
    }), { status: 200, headers: { "content-type": "application/json" } })));
    const onApplyBackground = vi.fn(async (_file: File) => undefined);

    render(<AIBackgroundGenerator canApplyBackground={false} onApplyBackground={onApplyBackground} />);
    fireEvent.change(screen.getByLabelText("Describe your background"), {
      target: { value: "A clean product backdrop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate background" }));

    const applyButton = await screen.findByRole("button", { name: "Apply Background" });
    expect(applyButton).toBeDisabled();
    expect(screen.getByText(/first create a cutout/i)).toBeInTheDocument();
    expect(onApplyBackground).not.toHaveBeenCalled();
  });
});
