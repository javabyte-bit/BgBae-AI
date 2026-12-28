/**
 * Phase 7 verification harness — Knockout API (useknockout.com) provider.
 *
 * Boots the real Express app against a throwaway in-memory MongoDB and a local
 * stand-in for the Knockout API (POST /remove), then drives the full processing
 * pipeline over real multipart HTTP. The external API is fully mocked — no real
 * Knockout credits are consumed.
 *
 * Covered: successful processing, the exact multipart field ("file") + Bearer
 * token, PNG/alpha handling, invalid token, quota/rate-limit, timeout, network
 * failure, invalid output, refunds on failure, exact single credit deduction,
 * and — critically — that a selected Knockout never falls back to another
 * provider (n8n / rembg stand-ins are wired up as canaries and must stay at 0).
 *
 * Run with: npm run verify:phase7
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
  const TOKEN = "kno_test_token_do_not_leak";

  // ---------------------------------------------------------- knockout fake --
  // Local stand-in for the Knockout API. Records the multipart body + auth
  // header it received and can be switched between behaviours.
  type Mode =
    | "ok"
    | "invalid"
    | "noalpha"
    | "unauthorized"
    | "forbidden"
    | "quota"
    | "ratelimit"
    | "servererror"
    | "slow"
    | "down";

  let mode: Mode = "ok";
  let knockoutHits = 0;
  let lastAuthorization: string | undefined;
  let lastRequestContentType: string | undefined;
  let lastHasFileField = false;
  let lastFilename: string | undefined;
  let lastFormatField: string | undefined;

  const alphaPng = await sharp({
    create: { width: 64, height: 64, channels: 4, background: { r: 20, g: 120, b: 240, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const opaquePng = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 240 } },
  })
    .png()
    .toBuffer();

  const sendJson = (response: import("node:http").ServerResponse, status: number, detail: string): void => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ detail }));
  };

  const knockout: Server = createServer((request, response) => {
    knockoutHits += 1;
    lastAuthorization = request.headers["authorization"] as string | undefined;
    lastRequestContentType = request.headers["content-type"] as string | undefined;

    if (mode === "down") {
      request.socket.destroy();
      return;
    }

    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("latin1");
      lastHasFileField = raw.includes('name="file"');
      lastFilename = /name="file"; filename="([^"]*)"/.exec(raw)?.[1];
      lastFormatField = /name="format"\r\n\r\n([^\r\n]*)/.exec(raw)?.[1];

      const respond = (): void => {
        if (response.writableEnded) return;
        switch (mode) {
          case "invalid":
            response.writeHead(200, { "Content-Type": "text/plain" });
            response.end("this is not an image");
            return;
          case "noalpha":
            response.writeHead(200, { "Content-Type": "image/png" });
            response.end(opaquePng);
            return;
          case "unauthorized":
            sendJson(response, 401, "Invalid or missing API token");
            return;
          case "forbidden":
            sendJson(response, 403, "Forbidden");
            return;
          case "quota":
            sendJson(response, 402, "Quota exhausted");
            return;
          case "ratelimit":
            sendJson(response, 429, "Too many requests");
            return;
          case "servererror":
            sendJson(response, 500, "Internal error");
            return;
          case "slow":
            // Deliberately outlives KNOCKOUT_TIMEOUT_MS so the client aborts.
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

  await new Promise<void>((resolve) => knockout.listen(0, "127.0.0.1", resolve));
  const knockoutAddress = knockout.address();
  const knockoutPort = typeof knockoutAddress === "object" && knockoutAddress ? knockoutAddress.port : 0;

  // -------------------------------------------------------------- canaries --
  // Stand-ins for the other providers. With BG_REMOVAL_PROVIDER=knockout these
  // must never be contacted — that is the "no silent fallback" guarantee.
  let canaryHits = 0;
  const canary: Server = createServer((_request, response) => {
    canaryHits += 1;
    response.writeHead(200, { "Content-Type": "image/png" });
    response.end(alphaPng);
  });

  await new Promise<void>((resolve) => canary.listen(0, "127.0.0.1", resolve));
  const canaryAddress = canary.address();
  const canaryPort = typeof canaryAddress === "object" && canaryAddress ? canaryAddress.port : 0;
  const canaryBase = `http://127.0.0.1:${canaryPort}`;

  const mongod = await MongoMemoryServer.create();

  // Set before importing anything that reads env at load time (config/env.ts).
  process.env["NODE_ENV"] = "test";
  process.env["MONGODB_URI"] = mongod.getUri("bgbae_verify7");
  process.env["JWT_ACCESS_SECRET"] = "verify-secret-at-least-32-characters-long-000";
  process.env["CORS_ORIGINS"] = "http://localhost:5173";
  process.env["APP_URL"] = "http://localhost:5173";
  process.env["API_PUBLIC_URL"] = "http://localhost:4000";
  // Pin the provider to Knockout and point it at the local stand-in.
  process.env["BG_REMOVAL_PROVIDER"] = "knockout";
  process.env["KNOCKOUT_API_URL"] = `http://127.0.0.1:${knockoutPort}`;
  process.env["KNOCKOUT_TOKEN"] = TOKEN;
  process.env["KNOCKOUT_TIMEOUT_MS"] = "1500";
  // Fallback canaries: n8n and rembg would be reachable if a fallback happened.
  process.env["N8N_WEBHOOK_URL"] = `${canaryBase}/n8n`;
  process.env["N8N_WEBHOOK_SECRET"] = "verify-webhook-secret";
  process.env["REMBG_API_URL"] = canaryBase;
  process.env["REMOVE_BG_API_KEY"] = "";
  // Keep the harness hermetic: never hit the email network.
  process.env["RESEND_API_KEY"] = "";
  delete process.env["CLOUDINARY_CLOUD_NAME"];
  delete process.env["CLOUDINARY_API_KEY"];
  delete process.env["CLOUDINARY_API_SECRET"];

  const { connectDatabase, disconnectDatabase } = await import("../src/db/connect.js");
  const { createApp } = await import("../src/app.js");
  const { ensureDefaultSettings } = await import("../src/services/settings.service.js");
  const { User } = await import("../src/models/User.js");
  const { ProcessingJob } = await import("../src/models/ProcessingJob.js");
  const { addCredits, getCreditSummary } = await import("../src/services/credit.service.js");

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
    create: { width: 120, height: 90, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 1 } },
  })
    .png()
    .toBuffer();

  try {
    // ------------------------------------------------------- capabilities ---
    const capabilities = await getJson(base, "/api/processing/capabilities");
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.body.provider, "knockout", "the selector did not pin knockout");
    assert.equal(capabilities.body.configured, true);
    assert.deepEqual(capabilities.body.missingEnvVars, []);
    const capabilitiesRaw = JSON.stringify(capabilities.body);
    assert.ok(!capabilitiesRaw.includes(TOKEN), "the capabilities response leaked the API token");
    check("capabilities report knockout and never expose the API token");

    // --------------------------------------------------------------- auth ---
    const email = "knockout@example.com";
    const password = "sup3r-secret-pw";
    const jar: CookieJar = new Map();

    const register = await postJson(base, "/api/auth/register", { name: "Knockout", email, password }, jar);
    assert.equal(register.status, 200, `register status ${register.status}`);
    const user = await User.findOne({ email });
    const userId = String(user!._id);
    check("a signed-in member can register and receives a session");

    // --------------------------------------------------- successful removal --
    mode = "ok";
    knockoutHits = 0;
    const ok1 = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng), jar);
    assert.equal(ok1.status, 200, `expected 200, got ${ok1.status}`);
    assert.equal(ok1.headers.get("content-type"), "image/png");
    assert.equal(ok1.headers.get("x-bgbae-provider"), "knockout");
    assert.equal(ok1.headers.get("x-bgbae-credit-source"), "daily_free");
    const ok1Bytes = Buffer.from(await ok1.arrayBuffer());
    assert.ok(isPng(ok1Bytes), "response body was not a PNG");
    const ok1Meta = await sharp(ok1Bytes).metadata();
    assert.equal(ok1Meta.hasAlpha, true, "response PNG has no alpha channel");
    assert.ok((ok1Meta.width ?? 0) > 0 && (ok1Meta.height ?? 0) > 0);
    check("a successful knockout removal returns a transparent PNG inline");

    // Multipart field, filename and format hint.
    assert.equal(knockoutHits, 1, "the knockout API was not called exactly once");
    assert.ok(lastHasFileField, "the knockout API did not receive the 'file' field");
    assert.equal(lastFilename, "photo.png", "the knockout API did not receive the filename");
    assert.equal(lastFormatField, "png", "the knockout API did not receive the png format hint");
    check("knockout receives the multipart file field, filename and png format hint");

    // Bearer auth + client-generated multipart boundary.
    assert.equal(lastAuthorization, `Bearer ${TOKEN}`, "the Bearer authorization header was wrong");
    assert.ok(
      (lastRequestContentType ?? "").toLowerCase().startsWith("multipart/form-data") &&
        (lastRequestContentType ?? "").includes("boundary="),
      `expected a client-generated multipart boundary, got: ${lastRequestContentType}`,
    );
    check("knockout receives Bearer auth and a client-generated multipart boundary");

    // No fallback on success.
    assert.equal(canaryHits, 0, "a fallback provider was contacted on a knockout success");
    check("a knockout success never touches a fallback provider");

    // Exactly one deduction.
    const afterFirst = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterFirst.body.credits.availableCredits, 0);
    assert.equal(afterFirst.body.credits.dailyFreeUsed, 1);
    check("a successful removal deducts exactly once (daily-free), not paid credits");

    // ------------------------------------------------------ invalid output --
    mode = "invalid";
    const invalid = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "bad.png"), jar);
    assert.equal(invalid.status, 502, `expected 502, got ${invalid.status}`);
    assert.equal((await invalid.json()).code, "INVALID_OUTPUT");
    check("a non-image knockout response is rejected as INVALID_OUTPUT");

    mode = "noalpha";
    const noalpha = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "flat.png"), jar);
    assert.equal(noalpha.status, 502, `expected 502, got ${noalpha.status}`);
    assert.equal((await noalpha.json()).code, "INVALID_OUTPUT");
    check("a PNG without an alpha channel is rejected as INVALID_OUTPUT");

    // ------------------------------------------------------ invalid token ---
    mode = "unauthorized";
    const unauthorized = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "401.png"), jar);
    assert.equal(unauthorized.status, 502, `expected 502, got ${unauthorized.status}`);
    const unauthorizedBody = await unauthorized.json();
    assert.equal(unauthorizedBody.code, "PROVIDER_ERROR");
    assert.match(unauthorizedBody.error, /API token/i);
    assert.ok(!JSON.stringify(unauthorizedBody).includes(TOKEN), "the error body leaked the token");
    check("an invalid API token is reported clearly and never leaks the token");

    mode = "forbidden";
    const forbidden = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "403.png"), jar);
    assert.equal(forbidden.status, 502, `expected 502, got ${forbidden.status}`);
    assert.equal((await forbidden.json()).code, "PROVIDER_ERROR");
    check("a forbidden (403) response is reported as PROVIDER_ERROR");

    // ------------------------------------------------- quota / rate limit ---
    mode = "quota";
    const quota = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "quota.png"), jar);
    assert.equal(quota.status, 402, `expected 402, got ${quota.status}`);
    assert.match((await quota.json()).error, /quota/i);
    check("an exhausted quota (402) is surfaced with a clear message");

    mode = "ratelimit";
    const ratelimit = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "429.png"), jar);
    assert.equal(ratelimit.status, 429, `expected 429, got ${ratelimit.status}`);
    assert.match((await ratelimit.json()).error, /rate limit/i);
    check("a rate-limit (429) is surfaced with a clear message");

    mode = "servererror";
    const serverError = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "500.png"), jar);
    assert.equal(serverError.status, 502, `expected 502, got ${serverError.status}`);
    assert.equal((await serverError.json()).code, "PROVIDER_ERROR");
    check("an upstream 500 is normalised to a 502 PROVIDER_ERROR");

    // ------------------------------------------------------------- timeout --
    mode = "slow";
    const timedOut = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "slow.png"), jar);
    assert.equal(timedOut.status, 504, `expected 504, got ${timedOut.status}`);
    assert.equal((await timedOut.json()).code, "TIMEOUT");
    check("a slow knockout response is reported as TIMEOUT (504)");

    // ----------------------------------------------------- network failure --
    mode = "down";
    const down = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "down.png"), jar);
    assert.equal(down.status, 502, `expected 502, got ${down.status}`);
    assert.equal((await down.json()).code, "PROVIDER_ERROR");
    check("an unreachable knockout service returns PROVIDER_ERROR");

    // ------------------------------------- failures never fall back / refund --
    assert.equal(canaryHits, 0, "a knockout failure silently fell back to another provider");
    check("no knockout failure ever falls back to another provider");

    mode = "ok";
    const afterFailures = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterFailures.body.credits.availableCredits, 0, "a failed removal touched paid credits");
    assert.equal(afterFailures.body.credits.dailyFreeUsed, 1, "a failed removal permanently consumed an allowance");
    check("every failed removal refunds the hold and never permanently deducts");

    const failedJobs = await ProcessingJob.find({ userId, status: "failed" }).lean();
    assert.equal(failedJobs.length, 9, `expected 9 failed jobs, got ${failedJobs.length}`);
    assert.ok(failedJobs.every((job) => typeof job.error === "string" && job.error.length > 0));
    check("each failed job is closed and records the provider error");

    // --------------------------- exact single deduction on the paid tier ----
    // Daily-free allowance is 3; the first success used 1, so two more are free
    // and the next one must deduct exactly one paid credit.
    const ok2 = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "free2.png"), jar);
    const ok3 = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "free3.png"), jar);
    assert.equal(ok2.status, 200);
    assert.equal(ok3.status, 200);
    await addCredits({
      userId,
      amount: 1,
      transactionType: "purchase",
      referenceId: "verify_paid_tier_credit",
      description: "Verification paid-tier fixture",
    });
    const beforePaid = await getJson(base, "/api/auth/me", jar);
    assert.equal(beforePaid.body.credits.dailyFreeUsed, 3);
    assert.equal(beforePaid.body.credits.availableCredits, 1);

    const ok4 = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "paid1.png"), jar);
    assert.equal(ok4.status, 200);
    assert.equal(ok4.headers.get("x-bgbae-credit-source"), "credits");
    const afterPaid = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterPaid.body.credits.availableCredits, 0, "the paid removal did not deduct exactly one credit");
    assert.equal(afterPaid.body.credits.dailyFreeUsed, 3);
    check("successful processing deducts credits exactly once (exhausts free tier, then -1 paid)");

    // -------------------------------------------------------------- history --
    const jobs = await getJson(base, "/api/processing/jobs", jar);
    assert.equal(jobs.status, 200);
    assert.equal(jobs.body.jobs.length, 13, `expected 13 finished jobs, got ${jobs.body.jobs.length}`);
    assert.ok(jobs.body.jobs.every((job: any) => job.status !== "processing"));
    assert.equal(jobs.body.jobs.filter((job: any) => job.status === "succeeded").length, 4);
    check("GET /api/processing/jobs returns the member's finished jobs");

    assert.equal(canaryHits, 0, "a fallback provider was contacted at some point during the run");
    check("no fallback provider was contacted during the entire run");

    const finalSummary = await getCreditSummary(userId);
    assert.equal(finalSummary.availableCredits, 0);
    assert.equal(finalSummary.dailyFreeUsed, 3);
    check("the member's ledger is intact after the full run");

    console.log(`\nPhase 7 verification passed: ${passed} checks.`);
  } finally {
    mode = "ok";
    await new Promise<void>((resolve) => server.close(() => resolve()));
    knockout.closeAllConnections?.();
    await new Promise<void>((resolve) => knockout.close(() => resolve()));
    canary.closeAllConnections?.();
    await new Promise<void>((resolve) => canary.close(() => resolve()));
    await disconnectDatabase().catch(() => undefined);
    await mongod.stop();
  }
}

main().catch((error: unknown) => {
  console.error("\nPhase 7 verification FAILED:");
  console.error(error);
  process.exitCode = 1;
});
