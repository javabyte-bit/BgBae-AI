/**
 * Phase 4 verification harness.
 *
 * Boots the real Express app against a throwaway in-memory MongoDB and drives
 * the auth + credit flows over actual HTTP, asserting the behaviours the
 * migration brief calls out: welcome credits once, session cookies, refresh
 * rotation + reuse detection, email verification, password reset, daily-free →
 * paid-credit fallback, refunds on failure, once-only credit grants, and no
 * concurrent double-spend.
 *
 * Run with: npm run verify:phase4
 */
import assert from "node:assert/strict";

import { MongoMemoryServer } from "mongodb-memory-server";

type CookieJar = Map<string, string>;

function storeCookies(jar: CookieJar, response: Response): void {
  for (const raw of response.headers.getSetCookie()) {
    const pair = raw.split(";")[0] ?? "";
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;

    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);

    // A cleared cookie (logout) arrives with an empty value.
    if (value === "") {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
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
  });

  if (jar) storeCookies(jar, response);

  return { status: response.status, body: await response.json().catch(() => null) };
}

async function main(): Promise<void> {
  const mongod = await MongoMemoryServer.create();

  // Set before importing anything that reads env at load time (config/env.ts).
  process.env["NODE_ENV"] = "test";
  process.env["MONGODB_URI"] = mongod.getUri("bgbae_verify");
  process.env["JWT_ACCESS_SECRET"] = "verify-secret-at-least-32-characters-long-000";
  process.env["CORS_ORIGINS"] = "http://localhost:5173";
  process.env["APP_URL"] = "http://localhost:5173";
  process.env["API_PUBLIC_URL"] = "http://localhost:4000";
  // Keep the harness hermetic: force the email service into log-only mode so a
  // live RESEND_API_KEY in server/.env never makes registration hit the network.
  // dotenv only fills keys that are absent, so an explicit empty string wins.
  process.env["RESEND_API_KEY"] = "";

  const { connectDatabase, disconnectDatabase } = await import("../src/db/connect.js");
  const { createApp } = await import("../src/app.js");
  const { ensureDefaultSettings } = await import("../src/services/settings.service.js");
  const { User } = await import("../src/models/User.js");
  const { UserCredits } = await import("../src/models/UserCredits.js");
  const { ProcessingJob } = await import("../src/models/ProcessingJob.js");
  const { CreditTransaction } = await import("../src/models/CreditTransaction.js");
  const { VerificationToken } = await import("../src/models/VerificationToken.js");
  const { todayUtcDateKey } = await import("../src/utils/dates.js");
  const { createOpaqueToken, hashToken } = await import("../src/utils/tokens.js");
  const {
    ensureUserCredits,
    beginJob,
    completeJob,
    failJob,
    addCredits,
    getCreditSummary,
  } = await import("../src/services/credit.service.js");
  const { verifyEmail, resetPassword } = await import("../src/services/auth.service.js");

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

  try {
    // ---------------------------------------------------------------- auth ---
    const email = "verify@example.com";
    const password = "sup3r-secret-pw";
    const jar: CookieJar = new Map();

    const register = await postJson(base, "/api/auth/register", { name: "Verifier", email, password }, jar);
    assert.equal(register.status, 200, `register status ${register.status}`);
    assert.equal(register.body.user.email, email);
    assert.equal(register.body.user.emailVerified, false);
    assert.ok(jar.has("bgbae_access") && jar.has("bgbae_refresh"), "auth cookies not set");
    check("register issues a session with httpOnly access + refresh cookies");

    const user = await User.findOne({ email });
    assert.ok(user, "user not persisted");
    const userId = String(user!._id);

    const summary = await getCreditSummary(userId);
    assert.equal(summary.availableCredits, 8, "welcome credits not granted");
    assert.equal(summary.dailyFreeLimit, 3);
    assert.equal(summary.dailyFreeRemaining, 3);
    check("new account gets exactly 8 welcome credits and 3 daily-free removals");

    assert.equal(await CreditTransaction.countDocuments({ userId, transactionType: "signup_bonus" }), 1);
    await ensureUserCredits(userId); // idempotency
    assert.equal(await CreditTransaction.countDocuments({ userId, transactionType: "signup_bonus" }), 1);
    assert.equal((await getCreditSummary(userId)).availableCredits, 8);
    check("ensure_user is idempotent — welcome credits granted exactly once");

    // Repeated logins must never re-grant the welcome bonus.
    for (let index = 0; index < 3; index += 1) {
      const repeat = await postJson(base, "/api/auth/login", { email, password }, jar);
      assert.equal(repeat.status, 200);
    }
    assert.equal((await getCreditSummary(userId)).availableCredits, 8, "repeated logins re-granted credits");
    assert.equal(await CreditTransaction.countDocuments({ userId, transactionType: "signup_bonus" }), 1);
    check("repeated logins never re-grant the welcome bonus");

    // An existing member's balance must survive logging in again.
    const legacyEmail = "legacy@example.com";
    await postJson(base, "/api/auth/register", { name: "Legacy", email: legacyEmail, password });
    const legacyUser = await User.findOne({ email: legacyEmail });
    const legacyId = String(legacyUser!._id);
    await UserCredits.updateOne({ userId: legacyId }, { $set: { availableCredits: 42 } });
    const legacyLogin = await postJson(base, "/api/auth/login", { email: legacyEmail, password }, jar);
    assert.equal(legacyLogin.status, 200);
    assert.equal((await getCreditSummary(legacyId)).availableCredits, 42, "existing balance was overwritten");
    assert.equal(
      await CreditTransaction.countDocuments({ userId: legacyId, transactionType: "signup_bonus" }),
      1,
    );
    check("an existing member's balance is preserved across logins");

    // Concurrent logins must still grant the bonus exactly once.
    const concurrentEmail = "concurrent@example.com";
    await postJson(base, "/api/auth/register", { name: "Concurrent", email: concurrentEmail, password });
    const concurrentUser = await User.findOne({ email: concurrentEmail });
    const concurrentId = String(concurrentUser!._id);
    await Promise.all(
      Array.from({ length: 5 }, () =>
        postJson(base, "/api/auth/login", { email: concurrentEmail, password }),
      ),
    );
    assert.equal(
      await CreditTransaction.countDocuments({ userId: concurrentId, transactionType: "signup_bonus" }),
      1,
    );
    assert.equal((await getCreditSummary(concurrentId)).availableCredits, 8);
    check("concurrent logins grant the welcome bonus exactly once");

    const wrongPassword = await postJson(base, "/api/auth/login", { email, password: "wrong-password" });
    assert.equal(wrongPassword.status, 401);
    assert.equal(wrongPassword.body.code, "INVALID_CREDENTIALS");
    check("login rejects an incorrect password with a generic 401");

    const login = await postJson(base, "/api/auth/login", { email, password }, jar);
    assert.equal(login.status, 200);
    assert.equal(login.body.user.email, email);
    check("login issues a fresh session");

    const me = await getJson(base, "/api/auth/me", jar);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, email);
    assert.equal(me.body.credits.availableCredits, 8);
    check("GET /api/auth/me returns the session user plus credit summary");

    const oldRefresh = jar.get("bgbae_refresh")!;
    const refresh = await postJson(base, "/api/auth/refresh", {}, jar);
    assert.equal(refresh.status, 200);
    assert.notEqual(jar.get("bgbae_refresh"), oldRefresh, "refresh token was not rotated");
    check("refresh rotates the refresh token");

    const reuse = await fetch(`${base}/api/auth/refresh`, {
      method: "POST",
      headers: { cookie: `bgbae_refresh=${oldRefresh}` },
    });
    assert.equal(reuse.status, 401, "reused refresh token should be rejected");
    check("reusing a rotated refresh token is rejected (reuse detection)");

    const relogin = await postJson(base, "/api/auth/login", { email, password }, jar);
    assert.equal(relogin.status, 200);

    const logout = await postJson(base, "/api/auth/logout", {}, jar);
    assert.equal(logout.status, 200);
    assert.ok(!jar.has("bgbae_access"), "access cookie not cleared on logout");
    const meAfterLogout = await getJson(base, "/api/auth/me", jar);
    assert.equal(meAfterLogout.status, 401);
    check("logout clears the cookies and the session is then unauthenticated");

    // ------------------------------------------------- email verify / reset ---
    const rawVerify = createOpaqueToken();
    await VerificationToken.create({
      userId,
      type: "email_verification",
      tokenHash: hashToken(rawVerify),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await verifyEmail(rawVerify);
    assert.equal((await User.findById(userId).lean())?.emailVerified, true);
    await assert.rejects(() => verifyEmail(rawVerify), "verification token is single-use");
    check("email verification marks the account verified and the token is single-use");

    const rawReset = createOpaqueToken();
    await VerificationToken.create({
      userId,
      type: "password_reset",
      tokenHash: hashToken(rawReset),
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    await resetPassword(rawReset, "brand-new-password-1");
    assert.equal((await postJson(base, "/api/auth/login", { email, password })).status, 401);
    assert.equal(
      (await postJson(base, "/api/auth/login", { email, password: "brand-new-password-1" })).status,
      200,
    );
    check("password reset replaces the password and invalidates the old one");

    // ------------------------------------------------------- credit engine ---
    const creditEmail = "credits@example.com";
    await postJson(base, "/api/auth/register", { name: "Credits", email: creditEmail, password });
    const creditUser = await User.findOne({ email: creditEmail });
    const creditId = String(creditUser!._id);

    for (let index = 0; index < 3; index += 1) {
      const started = await beginJob({
        userId: creditId,
        guestKey: null,
        filename: `photo-${index}.png`,
        mimeType: "image/png",
        bytes: 1024,
      });
      assert.ok(started.ok && started.source === "daily_free", `attempt ${index} not daily_free`);

      assert.equal(
        await completeJob({
          jobId: started.jobId,
          imageUrl: `https://cdn.example.com/${index}.png`,
          publicId: `bgbae/${index}`,
          provider: "n8n",
          processingMs: 120,
        }),
        true,
      );
    }
    check("the first 3 removals of the day are held from the daily-free allowance");

    const completedJob = await ProcessingJob.findOne({ userId: creditId, status: "succeeded" }).lean();
    assert.ok(completedJob?.expiresAt, "completed job has no retention expiry");
    check("completing a job stores the result and a retention expiry");

    const freeUsage = await CreditTransaction.find({ userId: creditId, transactionType: "usage" }).lean();
    assert.equal(freeUsage.length, 3);
    assert.ok(freeUsage.every((entry) => entry.amount === 0));
    check("free daily removals are recorded once each, at zero credit cost");

    const paid = await beginJob({ userId: creditId, guestKey: null, filename: "4.png", mimeType: "image/png", bytes: 10 });
    assert.ok(paid.ok && paid.source === "credits", "4th removal did not fall back to paid credits");
    check("the 4th removal falls back to paid credits");

    const inFlight = await beginJob({ userId: creditId, guestKey: null, filename: "5.png", mimeType: "image/png", bytes: 10 });
    assert.ok(!inFlight.ok && inFlight.reason === "already_processing");
    check("a second request while a job is in flight is rejected");

    assert.equal(await failJob(paid.jobId, "provider error"), true);
    assert.equal((await getCreditSummary(creditId)).availableCredits, 8);
    check("a failed removal refunds the held credit (no permanent deduction)");

    assert.equal(
      await addCredits({
        userId: creditId,
        amount: 10,
        transactionType: "purchase",
        referenceId: "order_verify_1",
        description: "Test pack",
      }),
      true,
    );
    assert.equal(
      await addCredits({
        userId: creditId,
        amount: 10,
        transactionType: "purchase",
        referenceId: "order_verify_1",
        description: "Test pack",
      }),
      false,
    );
    assert.equal((await getCreditSummary(creditId)).availableCredits, 18);
    check("add_credits is once-only per reference and updates the balance a single time");

    // --------------------------------------------------- guest allowance ---
    const guestKey = "guest-verify-key";
    const guestOne = await beginJob({ userId: null, guestKey, filename: "g1.png", mimeType: "image/png", bytes: 10 });
    const guestTwo = await beginJob({ userId: null, guestKey, filename: "g2.png", mimeType: "image/png", bytes: 10 });
    const guestThree = await beginJob({ userId: null, guestKey, filename: "g3.png", mimeType: "image/png", bytes: 10 });
    assert.ok(guestOne.ok && guestTwo.ok, "guest allowance should allow 2 tries");
    assert.ok(!guestThree.ok && guestThree.reason === "guest_limit");
    check("guests get 2 tries per day, then are blocked");

    // ------------------------------------------------------ concurrency ----
    const raceEmail = "race@example.com";
    await postJson(base, "/api/auth/register", { name: "Race", email: raceEmail, password });
    const raceUser = await User.findOne({ email: raceEmail });
    const raceId = String(raceUser!._id);

    // Exactly one paid credit left, daily-free exhausted: a burst must not overspend.
    await UserCredits.updateOne(
      { userId: raceId },
      { $set: { availableCredits: 1, dailyFreeUsed: 3, dailyFreeDate: todayUtcDateKey() } },
    );

    const burst = await Promise.all(
      Array.from({ length: 5 }, (_unused, index) =>
        beginJob({
          userId: raceId,
          guestKey: null,
          filename: `race-${index}.png`,
          mimeType: "image/png",
          bytes: 10,
        }),
      ),
    );

    assert.equal(burst.filter((result) => result.ok).length, 1, "more than one concurrent job was allowed to hold a credit");
    assert.equal((await getCreditSummary(raceId)).availableCredits, 0, "credits went negative or were double-spent");
    assert.equal(await ProcessingJob.countDocuments({ userId: raceId }), 1);
    check("5 concurrent requests cannot spend the same credit (atomic hold)");

    console.log(`\nPhase 4 verification passed: ${passed} checks.`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await disconnectDatabase().catch(() => undefined);
    await mongod.stop();
  }
}

main().catch((error: unknown) => {
  console.error("\nPhase 4 verification FAILED:");
  console.error(error);
  process.exitCode = 1;
});
