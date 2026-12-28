import { createRequire } from "node:module";
import { createServer } from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requireFromServer = createRequire(path.resolve(process.cwd(), "server", "package.json"));
const express = requireFromServer("express");

const testState = vi.hoisted(() => ({ authenticated: true }));
const reserveMock = vi.hoisted(() => vi.fn(async () => async () => undefined));
const generateMock = vi.hoisted(() => vi.fn(async () => ({
  bytes: Buffer.from("test png bytes"),
  mimeType: "image/png",
  width: 512,
  height: 512,
})));
const moderateMock = vi.hoisted(() => vi.fn((prompt) => ({
  status: prompt.includes("blocked-word") ? "blocked" : "allowed",
  ...(prompt.includes("blocked-word") ? {
    reasonCode: "SEXUAL_EXPLICIT",
    userSafeMessage: "This description cannot be used. Please try a different idea.",
  } : { userSafeMessage: null }),
})));

vi.mock("../../server/src/config/env.js", () => ({
  env: {
    cloudflareAccountId: "mock-account",
    cloudflareApiToken: "mock-token",
    cloudflareImageModel: "@cf/black-forest-labs/flux-1-schnell",
    jwtAccessSecret: "a-test-secret-that-is-not-a-real-credential-1234567890",
    isProduction: true,
  },
}));
vi.mock("../../server/src/middleware/auth.js", () => ({
  requireAuth: (request, _response, next) => {
    if (!testState.authenticated) {
      next(new AppError("Authentication required.", 401, "UNAUTHENTICATED"));
      return;
    }
    request.user = { id: "trusted-server-user", email: "test@example.test", role: "user", emailVerified: true };
    next();
  },
}));
vi.mock("../../server/src/services/ai-generation-protection.service.js", () => ({
  AiGenerationProtectionError: class AiGenerationProtectionError extends Error {
    constructor(statusCode, code, message, retryAfterSeconds) { super(message); this.statusCode = statusCode; this.code = code; this.retryAfterSeconds = retryAfterSeconds; }
  },
  reserveAiGeneration: reserveMock,
}));
vi.mock("../../server/src/services/cloudflare-image.service.js", () => ({
  CloudflareImageError: class CloudflareImageError extends Error {
    constructor(message, statusCode, code, missingEnvVars = []) { super(message); this.statusCode = statusCode; this.code = code; this.missingEnvVars = missingEnvVars; }
  },
  generateCloudflareImage: generateMock,
}));
vi.mock("../../server/src/services/prompt-moderation.service.js", () => ({ moderateImagePrompt: moderateMock }));

const { aiRouter } = await import("../../server/src/routes/ai.js");
const { errorHandler } = await import("../../server/src/middleware/error-handler.js");
const { AppError } = await import("../../server/src/utils/errors.js");
const { AiGenerationProtectionError } = await import("../../server/src/services/ai-generation-protection.service.js");

describe("POST /api/ai/backgrounds/generate safety boundary", () => {
  let server;
  let baseUrl;

  beforeEach(async () => {
    testState.authenticated = true;
    reserveMock.mockReset().mockImplementation(async () => async () => undefined);
    generateMock.mockReset().mockImplementation(async () => ({
      bytes: Buffer.from("test png bytes"), mimeType: "image/png", width: 512, height: 512,
    }));
    moderateMock.mockReset().mockImplementation((prompt) => prompt.includes("blocked-word")
      ? { status: "blocked", reasonCode: "SEXUAL_EXPLICIT", userSafeMessage: "This description cannot be used. Please try a different idea." }
      : { status: "allowed", userSafeMessage: null });

    const app = express();
    app.use(express.json({ limit: "1mb" }));
    app.get("/__test/internal-error", (_request, _response, next) => next(new Error("private internal details")));
    app.use("/api/ai", aiRouter);
    app.use(errorHandler);
    server = createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind a port");
    baseUrl = `http://127.0.0.1:${address.port}/api/ai/backgrounds/generate`;
  });

  afterEach(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  async function send(prompt, headers = { "Idempotency-Key": "test-request-00000001" }) {
    return fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(prompt && typeof prompt === "object" ? prompt : { prompt }),
    });
  }

  it("moderates on the server and never calls Cloudflare for blocked prompts", async () => {
    const response = await send("a blocked-word request");
    expect(response.status).toBe(422);
    expect((await response.json()).code).toBe("AI_PROMPT_BLOCKED");
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("uses trusted authenticated identity and returns an explicit unverified image status", async () => {
    const response = await send({ prompt: "Warm ivory product photography" }, { "Idempotency-Key": "test-request-00000001", "X-User-Id": "attacker-selected-user" });
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload.imageSafety).toMatchObject({ status: "unverified", reasonCode: "NO_LOCAL_IMAGE_CLASSIFIER" });
    expect(generateMock).toHaveBeenCalledWith(
      "Warm ivory product photography",
      expect.objectContaining({ accountId: "mock-account" }),
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(reserveMock).toHaveBeenCalledWith(expect.objectContaining({ userId: "trusted-server-user" }));
  });

  it("rejects unauthenticated requests before moderation or provider work", async () => {
    testState.authenticated = false;
    const response = await send("Warm ivory product photography");
    expect(response.status).toBe(401);
    expect(moderateMock).not.toHaveBeenCalled();
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("rejects oversize prompts and unsupported dimensions before generation", async () => {
    const tooLong = await send("x".repeat(2049));
    expect(tooLong.status).toBe(400);
    const dimensions = await send({ prompt: "Warm ivory product photography", width: 4096, height: 4096 }, { "Idempotency-Key": "test-request-00000002" });
    expect(dimensions.status).toBe(400);
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("requires an idempotency key and does not send malformed JSON to moderation", async () => {
    const missingKey = await send("Warm ivory product photography", {});
    expect(missingKey.status).toBe(400);

    const malformed = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "test-request-00000003" },
      body: "{not-json",
    });
    expect(malformed.status).toBe(400);
    expect(moderateMock).not.toHaveBeenCalled();
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("does not return stack traces or internal exception messages", async () => {
    const internalUrl = baseUrl.replace("/api/ai/backgrounds/generate", "/__test/internal-error");
    const response = await fetch(internalUrl);
    const payload = await response.json();
    expect(response.status).toBe(500);
    expect(payload.stack).toBeUndefined();
    expect(payload.error).not.toContain("private internal details");
  });

  it("fails closed if moderation fails", async () => {
    moderateMock.mockImplementationOnce(() => { throw new Error("private classifier internals"); });
    const response = await send("Warm ivory product photography", { "Idempotency-Key": "test-request-00000004" });
    const payload = await response.json();
    expect(response.status).toBe(503);
    expect(payload.error).not.toContain("private classifier internals");
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("returns safe errors for rate limits, duplicate requests and concurrency rejection", async () => {
    reserveMock.mockRejectedValueOnce(new AiGenerationProtectionError(429, "AI_RATE_LIMITED", "Wait", 120));
    const limited = await send("Warm ivory product photography", { "Idempotency-Key": "test-request-00000005" });
    expect(limited.status).toBe(429);
    expect(generateMock).not.toHaveBeenCalled();

    reserveMock.mockRejectedValueOnce(new AiGenerationProtectionError(409, "AI_DUPLICATE_REQUEST", "Duplicate"));
    const duplicate = await send("Warm ivory product photography", { "Idempotency-Key": "test-request-00000006" });
    expect(duplicate.status).toBe(409);
    expect(generateMock).not.toHaveBeenCalled();

    reserveMock.mockRejectedValueOnce(new AiGenerationProtectionError(429, "AI_CONCURRENT_REQUEST", "Busy"));
    const concurrent = await send("Warm ivory product photography", { "Idempotency-Key": "test-request-00000007" });
    expect(concurrent.status).toBe(429);
    expect(generateMock).not.toHaveBeenCalled();
  });
});
