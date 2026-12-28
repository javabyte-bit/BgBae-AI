import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import {
  CloudflareImageError,
  DEFAULT_CLOUDFLARE_IMAGE_MODEL,
  generateCloudflareImage,
} from "../../server/src/services/cloudflare-image.service.js";

const config = {
  accountId: "test-account-id",
  apiToken: "test-token-value",
  model: DEFAULT_CLOUDFLARE_IMAGE_MODEL,
};

async function imageBase64(): Promise<string> {
  const bytes = await sharp({
    create: { width: 2, height: 3, channels: 3, background: "#e35252" },
  }).png().toBuffer();
  return bytes.toString("base64");
}

function responseFetcher(payload: unknown, status = 200): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  })) as unknown as typeof fetch;
}

describe("Cloudflare FLUX background image service", () => {
  it("sends the authenticated FLUX request and validates the returned image", async () => {
    const image = await imageBase64();
    const fetcher = responseFetcher({ success: true, result: { image } });

    const generated = await generateCloudflareImage("Warm studio background", config, fetcher);

    expect(generated).toMatchObject({ mimeType: "image/png", width: 2, height: 3 });
    expect(generated.bytes.length).toBeGreaterThan(0);
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.cloudflare.com/client/v4/accounts/test-account-id/ai/run/@cf/black-forest-labs/flux-1-schnell",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer test-token-value",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: "Warm studio background", steps: 4 }),
      }),
    );
  });

  it("returns missing configuration names without making a provider request", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;

    await expect(generateCloudflareImage("A clean backdrop", { model: DEFAULT_CLOUDFLARE_IMAGE_MODEL }, fetcher))
      .rejects.toMatchObject({
        statusCode: 503,
        code: "AI_NOT_CONFIGURED",
        missingEnvVars: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
      });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects short prompts before calling Cloudflare", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;

    await expect(generateCloudflareImage(" x ", config, fetcher)).rejects.toMatchObject({
      statusCode: 400,
      code: "AI_INVALID_PROMPT",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("maps provider rate limits and exhausted quotas to clear errors", async () => {
    await expect(generateCloudflareImage("A studio background", config, responseFetcher({}, 429)))
      .rejects.toMatchObject({ statusCode: 429, code: "AI_PROVIDER_RATE_LIMITED" });
    await expect(generateCloudflareImage(
      "A studio background",
      config,
      responseFetcher({ errors: [{ message: "Workers AI quota exceeded" }] }, 400),
    )).rejects.toMatchObject({ statusCode: 402, code: "AI_QUOTA_EXHAUSTED" });
  });

  it("does not reveal provider credential errors or raw provider details", async () => {
    await expect(generateCloudflareImage(
      "A studio background",
      config,
      responseFetcher({ errors: [{ message: "Authorization Bearer test-token-value was rejected" }] }, 401),
    )).rejects.toMatchObject({
      statusCode: 503,
      code: "AI_CREDENTIALS_REJECTED",
      message: "Cloudflare rejected the server credentials. Check the Workers AI API token permissions.",
    });
  });

  it("rejects malformed image payloads and non-image bytes", async () => {
    await expect(generateCloudflareImage("A studio background", config, responseFetcher({ result: {} })))
      .rejects.toMatchObject({ code: "AI_INVALID_IMAGE" });
    await expect(generateCloudflareImage("A studio background", config, responseFetcher({ result: { image: Buffer.from("not an image").toString("base64") } })))
      .rejects.toBeInstanceOf(CloudflareImageError);
    const damagedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
    await expect(generateCloudflareImage("A studio background", config, responseFetcher({ result: { image: damagedPng.toString("base64") } })))
      .rejects.toMatchObject({ code: "AI_INVALID_IMAGE" });
  });

  it("rejects oversized image payloads before decoding", async () => {
    await expect(generateCloudflareImage(
      "A studio background",
      config,
      responseFetcher({ result: { image: "A".repeat(22_400_000) } }),
    )).rejects.toMatchObject({ code: "AI_INVALID_IMAGE" });
  });

  it("maps aborted provider requests to a timeout", async () => {
    const fetcher = vi.fn(async () => {
      throw new DOMException("Aborted", "AbortError");
    }) as unknown as typeof fetch;

    await expect(generateCloudflareImage("A studio background", config, fetcher))
      .rejects.toMatchObject({ statusCode: 504, code: "AI_TIMEOUT" });
  });

  it("propagates caller cancellation to the provider request", async () => {
    const externalController = new AbortController();
    const fetcher = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      setTimeout(() => externalController.abort(), 0);
    })) as unknown as typeof fetch;

    await expect(generateCloudflareImage("A studio background", config, fetcher, externalController.signal))
      .rejects.toMatchObject({ statusCode: 499, code: "AI_CANCELLED" });
  });
});
