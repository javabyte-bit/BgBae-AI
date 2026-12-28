/**
 * Phase 6 verification harness — self-hosted rembg provider.
 *
 * Boots the real Express app against a throwaway in-memory MongoDB and a local
 * stand-in for the rembg service (POST /api/remove), then drives the full
 * processing pipeline over actual multipart HTTP. It asserts the behaviours the
 * rembg integration brief calls out: successful processing, the exact multipart
 * field + model sent to rembg, Sharp-based output validation (PNG signature,
 * dimensions, alpha), service-unavailable and timeout handling, credit refunds
 * on every failure, and that a rembg failure NEVER falls back to a paid provider.
 *
 * BG_REMOVAL_PROVIDER=rembg is set, and both n8n and remove.bg are pointed at a
 * "paid" stand-in server that must never be touched.
 *
 * Run with: npm run verify:phase6
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

import { MongoMemoryServer } from "mongodb-memory-server";
import sharp from "sharp";

type CookieJar = Map<string, string>;

function storeCookies(jar: CookieJar, response: Response): void {
  for (const raw of response.headers.getSetCookie()) {
    const pair = raw.split(";")[0] ?? "";
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;

    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);

    if (value === "") jar.delete(name);
    else jar.set(name, value);
  }
}

function cookieHeader(jar: CookieJar): string {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function postJson(
  base: string,
  path: string,
  body: unknown,
  jar?: CookieJar,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(jar && jar.size > 0 ? { cookie: cookieHeader(jar) } : {}),
    },
    body: JSON.stringify(body),
  });

  if (jar) storeCookies(jar, response);
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function getJson(
  base: string,
  path: string,
  jar?: CookieJar,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    headers: jar && jar.size > 0 ? { cookie: cookieHeader(jar) } : {},
    redirect: "manual",
  });

  if (jar) storeCookies(jar, response);
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function postForm(
  base: string,
  path: string,
  form: FormData,
  jar?: CookieJar,
): Promise<Response> {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: jar && jar.size > 0 ? { cookie: cookieHeader(jar) } : {},
    body: form,
  });

  if (jar) storeCookies(jar, response);
  return response;
}

function pngForm(bytes: Buffer, filename = "photo.png"): FormData {
  const form = new FormData();
  form.append("mode", "remove-background");
  form.append("image", new Blob([bytes], { type: "image/png" }), filename);
  return form;
}

function isPng(bytes: Buffer): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  );
}

async function main(): Promise<void> {
  // ------------------------------------------------------------- rembg fake --
  // A local stand-in for the rembg service. It records the multipart body it
  // received (so we can assert the `file` field + explicit model) and can be
  // switched between behaviours to exercise the failure paths.
  type RembgMode = "ok" | "invalid" | "noalpha" | "error" | "slow" | "down";

  let rembgMode: RembgMode = "ok";
  let rembgHits = 0;
  let lastHasFileField = false;
  let lastFilename: string | undefined;
  let lastModelField: string | undefined;

  const alphaPng = await sharp({
    create: { width: 64, height: 64, channels: 4, background: { r: 10, g: 200, b: 90, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const opaquePng = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 200, b: 90 } },
  })
    .png()
    .toBuffer();

  const rembg: Server = createServer((request, response) => {
    rembgHits += 1;

    if (rembgMode === "down") {
      request.socket.destroy();
      return;
    }

    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("latin1");
      lastHasFileField = raw.includes('name="file"');
      lastFilename = /name="file"; filename="([^"]*)"/.exec(raw)?.[1];
      lastModelField = /name="model"\r\n\r\n([^\r\n]*)/.exec(raw)?.[1];

      const respond = (): void => {
        if (response.writableEnded) return;
        switch (rembgMode) {
          case "invalid":
            response.writeHead(200, { "Content-Type": "text/plain" });
            response.end("this is not a png");
            return;
          case "noalpha":
            response.writeHead(200, { "Content-Type": "image/png" });
            response.end(opaquePng);
            return;
          case "error":
            response.writeHead(500, { "Content-Type": "text/plain" });
            response.end("rembg exploded");
            return;
          case "slow":
            // Deliberately outlives REMBG_TIMEOUT_MS so the client aborts.
            setTimeout(() => {
              if (response.writableEnded) return;
              response.writeHead(200, { "Content-Type": "image/png" });
              response.end(alphaPng);
            }, 4_000);
            return;
          default:
            response.writeHead(200, { "Content-Type": "image/png" });
            response.end(alphaPng);
        }
      };

      respond();
    });
  });

  await new Promise<void>((resolve) => rembg.listen(0, "127.0.0.1", resolve));
  const rembgAddress = rembg.address();
  const rembgPort = typeof rembgAddress === "object" && rembgAddress ? rembgAddress.port : 0;

  // -------------------------------------------------------------- paid fake --
  // Stand-in for n8n / remove.bg. With BG_REMOVAL_PROVIDER=rembg it must never
  // be called — that is the "no silent paid fallback" guarantee under test.
  let paidHits = 0;
  const paid: Server = createServer((_request, response) => {
    paidHits += 1;
    response.writeHead(200, { "Content-Type": "image/png" });
    response.end(alphaPng);
  });

  await new Promise<void>((resolve) => paid.listen(0, "127.0.0.1", resolve));
  const paidAddress = paid.address();
  const paidPort = typeof paidAddress === "object" && paidAddress ? paidAddress.port : 0;
  const paidBase = `http://127.0.0.1:${paidPort}`;

  const mongod = await MongoMemoryServer.create();

  // Set before importing anything that reads env at load time (config/env.ts).
  process.env["NODE_ENV"] = "test";
  process.env["MONGODB_URI"] = mongod.getUri("bgbae_verify");
  process.env["JWT_ACCESS_SECRET"] = "verify-secret-at-least-32-characters-long-000";
  process.env["CORS_ORIGINS"] = "http://localhost:5173";
  process.env["APP_URL"] = "http://localhost:5173";
  process.env["API_PUBLIC_URL"] = "http://localhost:4000";
  // Pin the provider to rembg and point it at the local stand-in.
  process.env["BG_REMOVAL_PROVIDER"] = "rembg";
  process.env["REMBG_API_URL"] = `http://127.0.0.1:${rembgPort}`;
  process.env["REMBG_MODEL"] = "birefnet-general-lite";
  // Keep the timeout short so the timeout path is fast to exercise.
  process.env["REMBG_TIMEOUT_MS"] = "1500";
  // Both paid providers are configured but must never be reached.
  process.env["N8N_WEBHOOK_URL"] = `${paidBase}/webhook`;
  process.env["N8N_WEBHOOK_SECRET"] = "verify-webhook-secret";
  process.env["REMOVE_BG_API_KEY"] = "verify-removebg-key";
  // Keep the harness hermetic: force the email service into log-only mode so a
  // live RESEND_API_KEY in server/.env never makes registration hit the network.
  process.env["RESEND_API_KEY"] = "";
  delete process.env["CLOUDINARY_CLOUD_NAME"];
  delete process.env["CLOUDINARY_API_KEY"];
  delete process.env["CLOUDINARY_API_SECRET"];

  const { connectDatabase, disconnectDatabase } = await import("../src/db/connect.js");
  const { createApp } = await import("../src/app.js");
  const { ensureDefaultSettings } = await import("../src/services/settings.service.js");
  const { User } = await import("../src/models/User.js");
  const { ProcessingJob } = await import("../src/models/ProcessingJob.js");
  const { getCreditSummary } = await import("../src/services/credit.service.js");

  await connectDatabase(process.env["MONGODB_URI"]!);
  await ensureDefaultSettings();

  const server = createApp().listen(0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;

  let passed = 0;
  const check = (label: string): void => {
    passed += 1;
    console.log(`  ok  ${label}`);
  };

  const subjectPng = await sharp({
    create: { width: 120, height: 90, channels: 4, background: { r: 220, g: 40, b: 40, alpha: 1 } },
  })
    .png()
    .toBuffer();

  try {
    // ------------------------------------------------------- capabilities ---
    const capabilities = await getJson(base, "/api/processing/capabilities");
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.body.provider, "rembg", "the explicit selector did not pin rembg");
    assert.equal(capabilities.body.configured, true);
    assert.deepEqual(capabilities.body.missingEnvVars, []);
    check("capabilities report the explicitly selected rembg provider");

    // --------------------------------------------------------------- auth ---
    const email = "rembg@example.com";
    const password = "sup3r-secret-pw";
    const jar: CookieJar = new Map();

    const register = await postJson(base, "/api/auth/register", { name: "Rembg", email, password }, jar);
    assert.equal(register.status, 200, `register status ${register.status}`);
    const user = await User.findOne({ email });
    const userId = String(user!._id);
    check("a signed-in member can register and receives a session");

    // --------------------------------------------------- successful removal --
    rembgMode = "ok";
    rembgHits = 0;
    const ok1 = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng), jar);
    assert.equal(ok1.status, 200, `expected 200, got ${ok1.status}`);
    assert.equal(ok1.headers.get("content-type"), "image/png");
    assert.equal(ok1.headers.get("x-bgbae-provider"), "rembg");
    assert.equal(ok1.headers.get("x-bgbae-credit-source"), "daily_free");
    const ok1Bytes = Buffer.from(await ok1.arrayBuffer());
    assert.ok(isPng(ok1Bytes), "response body was not a PNG");
    const ok1Meta = await sharp(ok1Bytes).metadata();
    assert.equal(ok1Meta.hasAlpha, true, "response PNG has no alpha channel");
    assert.ok((ok1Meta.width ?? 0) > 0 && (ok1Meta.height ?? 0) > 0);
    check("a successful rembg removal returns a transparent PNG inline");

    assert.equal(rembgHits, 1, "the rembg service was not called exactly once");
    assert.ok(lastHasFileField, "the rembg service did not receive the 'file' field");
    assert.equal(lastFilename, "photo.png", "the rembg service did not receive the filename");
    assert.equal(lastModelField, "birefnet-general-lite", "the rembg model was not sent explicitly");
    check("rembg receives multipart field 'file' and the explicit birefnet-general-lite model");

    assert.equal(paidHits, 0, "a paid provider was contacted on a rembg success");
    check("a rembg success never touches a paid provider");

    const afterFirst = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterFirst.body.credits.availableCredits, 0, "free removal changed the zero paid-credit balance");
    assert.equal(afterFirst.body.credits.dailyFreeUsed, 1);
    check("a successful removal spends the daily-free allowance, not paid credits");

    // ------------------------------------------------------ invalid output --
    rembgMode = "invalid";
    const invalid = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "bad.png"), jar);
    assert.equal(invalid.status, 502, `expected 502, got ${invalid.status}`);
    assert.equal((await invalid.json()).code, "INVALID_OUTPUT");
    check("a non-image rembg response is rejected as INVALID_OUTPUT");

    // ------------------------------------------- invalid output (no alpha) --
    rembgMode = "noalpha";
    const noalpha = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "flat.png"), jar);
    assert.equal(noalpha.status, 502, `expected 502, got ${noalpha.status}`);
    assert.equal((await noalpha.json()).code, "INVALID_OUTPUT");
    check("a PNG without an alpha channel is rejected as INVALID_OUTPUT");

    // --------------------------------------------------- service unavailable --
    rembgMode = "down";
    const down = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "down.png"), jar);
    assert.equal(down.status, 502, `expected 502, got ${down.status}`);
    assert.equal((await down.json()).code, "PROVIDER_ERROR");
    check("an unreachable rembg service returns PROVIDER_ERROR");

    // ------------------------------------------------------------- timeout --
    rembgMode = "slow";
    const timedOut = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "slow.png"), jar);
    assert.equal(timedOut.status, 504, `expected 504, got ${timedOut.status}`);
    assert.equal((await timedOut.json()).code, "TIMEOUT");
    check("a slow rembg service is reported as TIMEOUT (504)");

    // ------------------------------------- provider error → no paid fallback --
    rembgMode = "error";
    const paidBefore = paidHits;
    const errored = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "err.png"), jar);
    assert.equal(errored.status, 502, `expected 502, got ${errored.status}`);
    assert.equal((await errored.json()).code, "PROVIDER_ERROR");
    assert.equal(paidHits, paidBefore, "a rembg failure silently fell back to a paid provider");
    check("a rembg failure returns an error and never falls back to a paid provider");

    rembgMode = "ok";

    // -------------------------------------------------- refunds & ledger ---
    const afterFailures = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterFailures.body.credits.availableCredits, 0, "a failed removal touched paid credits");
    assert.equal(afterFailures.body.credits.dailyFreeUsed, 1, "a failed removal permanently consumed an allowance");
    check("every failed removal refunds the hold and never permanently deducts");

    const failedJobs = await ProcessingJob.find({ userId, status: "failed" }).lean();
    assert.equal(failedJobs.length, 5, `expected 5 failed jobs, got ${failedJobs.length}`);
    assert.ok(failedJobs.every((job) => typeof job.error === "string" && job.error.length > 0));
    check("each failed job is closed and records the provider error");

    // -------------------------------------------------------------- history --
    const jobs = await getJson(base, "/api/processing/jobs", jar);
    assert.equal(jobs.status, 200);
    assert.equal(jobs.body.jobs.length, 6, `expected 6 finished jobs, got ${jobs.body.jobs.length}`);
    assert.ok(jobs.body.jobs.every((job: any) => job.status !== "processing"));
    const succeeded = jobs.body.jobs.find((job: any) => job.status === "succeeded");
    assert.ok(succeeded, "the successful job was not recorded in history");
    // The stored job only persists `provider` when result storage is configured
    // (Cloudinary is disabled in this harness) — that is the existing contract.
    // The provider is always asserted on the live response header instead.
    check("GET /api/processing/jobs returns the member's finished jobs");

    const finalSummary = await getCreditSummary(userId);
    assert.equal(finalSummary.availableCredits, 0);
    assert.equal(finalSummary.dailyFreeUsed, 1);
    check("the member's ledger is intact after the full run");

    assert.equal(paidHits, 0, "a paid provider was contacted at some point during the run");
    check("no paid provider was ever contacted during the entire run");

    console.log(`\nPhase 6 verification passed: ${passed} checks.`);
  } finally {
    rembgMode = "ok";
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rembg.closeAllConnections?.();
    await new Promise<void>((resolve) => rembg.close(() => resolve()));
    paid.closeAllConnections?.();
    await new Promise<void>((resolve) => paid.close(() => resolve()));
    await disconnectDatabase().catch(() => undefined);
    await mongod.stop();
  }
}

main().catch((error: unknown) => {
  console.error("\nPhase 6 verification FAILED:");
  console.error(error);
  process.exitCode = 1;
});
