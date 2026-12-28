/**
 * Phase 5 verification harness.
 *
 * Boots the real Express app against a throwaway in-memory MongoDB and a local
 * stand-in for the n8n background-removal webhook, then drives the full
 * processing pipeline over actual multipart HTTP: upload validation, provider
 * call, credit hold → completion, refunds on provider failure, guest limits and
 * owner-only result access.
 *
 * Run with: npm run verify:phase5
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

import { parseCreditSnapshot } from "../../src/lib/credit-data.ts";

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
): Promise<{ status: number; contentType: string | null; body: any }> {
  const response = await fetch(`${base}${path}`, {
    headers: jar && jar.size > 0 ? { cookie: cookieHeader(jar) } : {},
    redirect: "manual",
  });

  if (jar) storeCookies(jar, response);
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    body: await response.json().catch(() => null),
  };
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

function pngForm(bytes: Buffer, filename = "photo.png", field = "image"): FormData {
  const form = new FormData();
  form.append("mode", "remove-background");
  form.append(field, new Blob([bytes], { type: "image/png" }), filename);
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
  // ---------------------------------------------------------- fake provider --
  // A local stand-in for the n8n webhook: records what it received and returns a
  // real transparent PNG (or a 500 when the "fail" mode is armed).
  let providerMode: "ok" | "fail" = "ok";
  let webhookHits = 0;
  let lastSecret: string | undefined;
  let lastHasImageField = false;
  let lastHasImageUrlField = false;

  const providerPng = await sharp({
    create: { width: 48, height: 48, channels: 4, background: { r: 10, g: 200, b: 90, alpha: 1 } },
  })
    .png()
    .toBuffer();

  const provider: Server = createServer((request, response) => {
    webhookHits += 1;
    lastSecret = request.headers["x-bgbae-secret"] as string | undefined;

    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("latin1");
      lastHasImageField = raw.includes('name="image"');
      lastHasImageUrlField = raw.includes('name="imageUrl"');

      if (providerMode === "fail") {
        response.writeHead(500, { "Content-Type": "text/plain" });
        response.end("provider exploded");
        return;
      }

      response.writeHead(200, { "Content-Type": "image/png" });
      response.end(providerPng);
    });
  });

  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const providerAddress = provider.address();
  const providerPort = typeof providerAddress === "object" && providerAddress ? providerAddress.port : 0;

  const mongod = await MongoMemoryServer.create();

  // Set before importing anything that reads env at load time (config/env.ts).
  process.env["NODE_ENV"] = "test";
  process.env["MONGODB_URI"] = mongod.getUri("bgbae_verify");
  process.env["JWT_ACCESS_SECRET"] = "verify-secret-at-least-32-characters-long-000";
  process.env["CORS_ORIGINS"] = "http://localhost:5173";
  process.env["APP_URL"] = "http://localhost:5173";
  process.env["API_PUBLIC_URL"] = "http://localhost:4000";
  process.env["N8N_WEBHOOK_URL"] = `http://127.0.0.1:${providerPort}/webhook`;
  process.env["N8N_WEBHOOK_SECRET"] = "verify-webhook-secret";
  // Pin provider selection to the default precedence (n8n first) so an ambient
  // BG_REMOVAL_PROVIDER in server/.env (e.g. knockout) cannot leak in here.
  process.env["BG_REMOVAL_PROVIDER"] = "";
  // Keep the harness hermetic: force the email service into log-only mode so a
  // live RESEND_API_KEY in server/.env never makes registration hit the network.
  // dotenv only fills keys that are absent, so an explicit empty string wins.
  process.env["RESEND_API_KEY"] = "";
  delete process.env["REMOVE_BG_API_KEY"];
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
    create: { width: 120, height: 90, channels: 4, background: { r: 220, g: 40, b: 40, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const backgroundJpeg = await sharp({
    create: { width: 240, height: 180, channels: 3, background: { r: 30, g: 120, b: 220 } },
  })
    .jpeg()
    .toBuffer();

  try {
    // ------------------------------------------------------- capabilities ---
    const capabilities = await getJson(base, "/api/processing/capabilities");
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.body.provider, "n8n");
    assert.equal(capabilities.body.configured, true);
    assert.equal(capabilities.body.compositingAvailable, true);
    assert.equal(capabilities.body.cloudinaryConfigured, false);
    assert.ok(
      !JSON.stringify(capabilities.body).includes("verify-webhook-secret"),
      "the webhook secret leaked to the client",
    );
    check("capabilities report the provider without ever exposing provider keys");

    // --------------------------------------------------------------- auth ---
    const email = "process@example.com";
    const password = "sup3r-secret-pw";
    const jar: CookieJar = new Map();

    const register = await postJson(base, "/api/auth/register", { name: "Processer", email, password }, jar);
    assert.equal(register.status, 200, `register status ${register.status}`);
    const user = await User.findOne({ email });
    const userId = String(user!._id);
    check("a signed-in member can register and receives a session");

    const initialCredits = await getJson(base, "/api/credits/summary", jar);
    assert.equal(initialCredits.status, 200);
    assert.match(initialCredits.contentType ?? "", /application\/json/i);
    assert.ok(jar.size > 0, "authenticated request is missing the session cookie jar");
    assert.equal(initialCredits.body.accountType, "member");
    assert.equal(initialCredits.body.freeDailyLimit, 3);
    assert.equal(initialCredits.body.guestDailyLimit, 2);
    assert.equal(initialCredits.body.signupBonusCredits, 0);
    assert.equal(initialCredits.body.dailyFreeRemaining, 3);
    assert.equal(initialCredits.body.availableCredits, 0);
    assert.ok(Number.isFinite(Date.parse(initialCredits.body.nextResetAt)));
    assert.doesNotThrow(() => parseCreditSnapshot(initialCredits.body));
    assert.deepEqual(Object.keys(initialCredits.body).sort(), [
      "accountType",
      "availableCredits",
      "dailyFreeRemaining",
      "dailyFreeUsed",
      "failedImageCreditCost",
      "freeDailyLimit",
      "guestDailyLimit",
      "nextResetAt",
      "ok",
      "recentUsage",
      "resetTimeZone",
      "signupBonusCredits",
      "successfulImageAccountCreditCost",
      "totalAccountCreditsUsed",
      "totalImageCreditsUsed",
    ].sort());
    check("credit summary reports live member limits, zero signup credits, and a verifiable reset");

    // --------------------------------------------------- successful removal --
    const ok1 = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng), jar);
    assert.equal(ok1.status, 200, `expected 200, got ${ok1.status}`);
    assert.equal(ok1.headers.get("content-type"), "image/png");
    assert.equal(ok1.headers.get("x-bgbae-provider"), "n8n");
    assert.equal(ok1.headers.get("x-bgbae-credit-source"), "daily_free");
    const ok1Bytes = Buffer.from(await ok1.arrayBuffer());
    assert.ok(isPng(ok1Bytes), "response body was not a transparent PNG");
    check("a successful removal returns the transparent PNG inline");

    assert.equal(webhookHits, 1, "the provider webhook was not called exactly once");
    assert.equal(lastSecret, "verify-webhook-secret", "the webhook secret header was not sent");
    assert.ok(lastHasImageField, "the provider did not receive the subject image field");
    assert.ok(!lastHasImageUrlField, "an imageUrl was sent even though Cloudinary is unconfigured");
    check("the provider receives the subject image and the shared secret, nothing more");

    const afterFirst = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterFirst.body.credits.availableCredits, 0, "free removal changed the zero paid-credit balance");
    assert.equal(afterFirst.body.credits.dailyFreeUsed, 1);
    check("a successful removal spends the daily-free allowance, not paid credits");

    const afterFirstRemoval = await getJson(base, "/api/credits/summary", jar);
    assert.equal(afterFirstRemoval.body.dailyFreeRemaining, 2);
    assert.equal(afterFirstRemoval.body.availableCredits, 0);
    assert.equal(afterFirstRemoval.body.totalImageCreditsUsed, 1);
    assert.equal(afterFirstRemoval.body.recentUsage[0].status, "succeeded");
    assert.deepEqual(Object.keys(afterFirstRemoval.body.recentUsage[0]).sort(), [
      "createdAt", "filename", "source", "status",
    ].sort());
    assert.doesNotThrow(() => parseCreditSnapshot(afterFirstRemoval.body));
    check("credit summary refreshes after image use and includes recent image history");

    const legacyJob = await ProcessingJob.collection.insertOne({
      userId: user!._id,
      originalImage: { mimeType: "image/png", bytes: 12 },
      status: "succeeded",
    });
    const withLegacyUsage = await getJson(base, "/api/credits/summary", jar);
    const parsedLegacySummary = parseCreditSnapshot(withLegacyUsage.body);
    const legacyUsageEntry = parsedLegacySummary.recentUsage.find((entry) => entry.source === null);
    assert.ok(legacyUsageEntry, "legacy usage entry should be preserved with nullable metadata");
    assert.equal(legacyUsageEntry.filename, "Image operation");
    assert.equal(legacyUsageEntry.createdAt, null);
    await ProcessingJob.collection.deleteOne({ _id: legacyJob.insertedId });
    check("legacy image history with missing optional metadata still satisfies the shared contract");

    // ------------------------------------------------------- upload guards ---
    const badType = new FormData();
    badType.append("mode", "remove-background");
    badType.append("image", new Blob([Buffer.from("this is definitely not an image")], { type: "image/png" }), "fake.png");
    const badTypeRes = await postForm(base, "/api/processing/remove-background", badType, jar);
    assert.equal(badTypeRes.status, 400);
    assert.equal((await badTypeRes.json()).code, "INVALID_TYPE");
    check("a renamed non-image is rejected by magic-byte validation");

    const oversized = new FormData();
    oversized.append("mode", "remove-background");
    oversized.append("image", new Blob([Buffer.alloc(11 * 1024 * 1024, 1)], { type: "image/png" }), "huge.png");
    const oversizedRes = await postForm(base, "/api/processing/remove-background", oversized, jar);
    assert.equal(oversizedRes.status, 400);
    assert.equal((await oversizedRes.json()).code, "FILE_TOO_LARGE");
    check("an upload above 10 MB is rejected before processing");

    const missing = new FormData();
    missing.append("mode", "remove-background");
    const missingRes = await postForm(base, "/api/processing/remove-background", missing, jar);
    assert.equal(missingRes.status, 400);
    assert.equal((await missingRes.json()).code, "MISSING_SUBJECT");
    check("a request with no image is rejected with a clear error");

    // -------------------------------------------------- replace background ---
    const replaceForm = new FormData();
    replaceForm.append("mode", "replace-background");
    replaceForm.append("subject", new Blob([subjectPng], { type: "image/png" }), "subject.png");
    replaceForm.append("background", new Blob([backgroundJpeg], { type: "image/jpeg" }), "bg.jpg");
    replaceForm.append("outputFormat", "png");
    const replaced = await postForm(base, "/api/processing/remove-background", replaceForm, jar);
    assert.equal(replaced.status, 200, `expected 200, got ${replaced.status}`);
    assert.equal(replaced.headers.get("x-bgbae-mode"), "replace-background");
    assert.equal(replaced.headers.get("x-bgbae-compositing-engine"), "sharp");
    assert.ok(isPng(Buffer.from(await replaced.arrayBuffer())), "composite output was not a PNG");
    check("replace-background composites the subject onto the uploaded background via Sharp");

    const partsForm = new FormData();
    partsForm.append("mode", "replace-background");
    partsForm.append("subject", new Blob([subjectPng], { type: "image/png" }), "subject.png");
    partsForm.append("background", new Blob([backgroundJpeg], { type: "image/jpeg" }), "bg.jpg");
    partsForm.append("outputFormat", "jpeg");
    partsForm.append("returnParts", "true");
    const partsRes = await postForm(base, "/api/processing/remove-background", partsForm, jar);
    assert.equal(partsRes.status, 200);
    const partsBody = await partsRes.json();
    assert.ok(partsBody.compositeDataUrl?.startsWith("data:image/jpeg;base64,"), "missing composite data URL");
    assert.ok(partsBody.subjectPngDataUrl?.startsWith("data:image/png;base64,"), "missing subject data URL");
    check("returnParts returns the composite and the isolated subject as data URLs");

    const afterComposites = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterComposites.body.credits.dailyFreeUsed, 3, "daily-free allowance did not track 3 removals");
    check("each successful removal advances the daily-free counter exactly once");

    await addCredits({
      userId,
      amount: 1,
      transactionType: "purchase",
      referenceId: "verify_refund_credit",
      description: "Verification refund fixture",
    });

    // --------------------------------------------------- failure → refund ---
    providerMode = "fail";
    const failed = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "boom.png"), jar);
    assert.equal(failed.status, 502, `expected 502, got ${failed.status}`);
    providerMode = "ok";

    const afterFailure = await getJson(base, "/api/auth/me", jar);
    assert.equal(afterFailure.body.credits.availableCredits, 1, "the held paid credit was not refunded");
    assert.equal(afterFailure.body.credits.dailyFreeUsed, 3, "a failed removal permanently consumed an allowance");
    check("a failed removal refunds the hold and never permanently deducts");

    const failedJob = await ProcessingJob.findOne({ userId, status: "failed" }).lean();
    assert.ok(failedJob?.error, "the failed job did not record an error");
    check("the failed job is closed and records the provider error");

    // -------------------------------------------------------------- history --
    const jobs = await getJson(base, "/api/processing/jobs", jar);
    assert.equal(jobs.status, 200);
    assert.equal(jobs.body.jobs.length, 4, `expected 4 finished jobs, got ${jobs.body.jobs.length}`);
    assert.ok(jobs.body.jobs.every((job: any) => job.status !== "processing"));
    check("GET /api/processing/jobs returns the member's finished jobs");

    const unauthJobs = await getJson(base, "/api/processing/jobs");
    assert.equal(unauthJobs.status, 401);
    check("the processing history requires authentication");

    // ------------------------------------------------------- result access --
    const succeeded = await ProcessingJob.findOne({ userId, status: "succeeded" }).lean();
    const resultRes = await getJson(base, `/api/processing/jobs/${String(succeeded!._id)}/result`, jar);
    assert.equal(resultRes.status, 404);
    assert.equal(resultRes.body.code, "RESULT_NOT_FOUND");
    check("an unstored result (no Cloudinary) is reported as unavailable");

    const stranger = new Map<string, string>();
    await postJson(base, "/api/auth/register", { name: "Stranger", email: "stranger@example.com", password }, stranger);
    const strangerRes = await getJson(base, `/api/processing/jobs/${String(succeeded!._id)}/result`, stranger);
    assert.equal(strangerRes.status, 404, "another member could reach someone else's result");
    check("another member cannot read a job that is not theirs");

    // ------------------------------------------------------ guest allowance --
    const anonymous: CookieJar = new Map();
    const initialGuestCredits = await getJson(base, "/api/credits/summary", anonymous);
    assert.equal(initialGuestCredits.status, 200);
    assert.match(initialGuestCredits.contentType ?? "", /application\/json/i);
    assert.equal(anonymous.size, 0, "guest request unexpectedly has an authenticated session cookie");
    assert.equal(initialGuestCredits.body.accountType, "guest");
    assert.equal(initialGuestCredits.body.guestDailyLimit, 2);
    assert.equal(initialGuestCredits.body.guestDailyRemaining, 2);
    assert.doesNotThrow(() => parseCreditSnapshot(initialGuestCredits.body));
    assert.deepEqual(Object.keys(initialGuestCredits.body).sort(), [
      "accountType",
      "availableCredits",
      "failedImageCreditCost",
      "freeDailyLimit",
      "guestDailyLimit",
      "guestDailyRemaining",
      "guestDailyUsed",
      "nextResetAt",
      "ok",
      "recentUsage",
      "resetTimeZone",
      "signupBonusCredits",
      "successfulImageAccountCreditCost",
      "totalAccountCreditsUsed",
      "totalImageCreditsUsed",
    ].sort());
    check("credit summary reports the live guest allowance without inventing an account balance");
    const guestOne = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "g1.png"), anonymous);
    const guestTwo = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "g2.png"), anonymous);
    const guestThree = await postForm(base, "/api/processing/remove-background", pngForm(subjectPng, "g3.png"), anonymous);

    assert.equal(guestOne.status, 200, `guest 1 -> ${guestOne.status}`);
    assert.equal(guestOne.headers.get("x-bgbae-credit-source"), "guest");
    assert.equal(guestTwo.status, 200, `guest 2 -> ${guestTwo.status}`);
    assert.equal(guestThree.status, 429);
    assert.equal((await guestThree.json()).code, "GUEST_LIMIT");
    check("a signed-out visitor gets 2 free removals per day, then is blocked");

    const finalSummary = await getCreditSummary(userId);
    assert.equal(finalSummary.availableCredits, 1);
    assert.equal(finalSummary.dailyFreeUsed, 3);
    check("the member's ledger is intact after the full run");

    console.log(`\nPhase 5 verification passed: ${passed} checks.`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    await disconnectDatabase().catch(() => undefined);
    await mongod.stop();
  }
}

main().catch((error: unknown) => {
  console.error("\nPhase 5 verification FAILED:");
  console.error(error);
  process.exitCode = 1;
});
