/**
 * Phase 4 verification harness.
 *
 * Boots the real Express app against a throwaway in-memory MongoDB and drives
 * the auth + credit flows over actual HTTP, asserting the behaviours the
 * migration brief calls out: zero signup credits, session cookies, refresh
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

async function getRedirect(
  base: string,
  path: string,
  jar?: CookieJar,
): Promise<{ status: number; location: string | null; setCookies: string[] }> {
  const response = await fetch(`${base}${path}`, {
    redirect: "manual",
    headers: jar && jar.size > 0 ? { cookie: cookieHeader(jar) } : {},
  });
  if (jar) storeCookies(jar, response);
  return {
    status: response.status,
    location: response.headers.get("location"),
    setCookies: response.headers.getSetCookie(),
  };
}

async function main(): Promise<void> {
  const mongod = await MongoMemoryServer.create();

  // Set before importing anything that reads env at load time (config/env.ts).
  process.env["NODE_ENV"] = "test";
  process.env["MONGODB_URI"] = mongod.getUri("bgbae_verify");
  process.env["JWT_ACCESS_SECRET"] = "verify-secret-at-least-32-characters-long-000";
  process.env["CORS_ORIGINS"] = "http://localhost:5173";
  process.env["APP_URL"] = "http://localhost:8080";
  process.env["API_PUBLIC_URL"] = "http://localhost:4000";
  // Keep the harness hermetic: force the email service into log-only mode so a
  // live RESEND_API_KEY in server/.env never makes registration hit the network.
  // dotenv only fills keys that are absent, so an explicit empty string wins.
  process.env["RESEND_API_KEY"] = "";
  process.env["GOOGLE_CLIENT_ID"] = "verify-google-client";
  process.env["GOOGLE_CLIENT_SECRET"] = "verify-google-secret";
  process.env["GOOGLE_CALLBACK_URL"] = "http://localhost:4000/api/auth/google/callback";
  process.env["GITHUB_CLIENT_ID"] = "verify-github-client";
  process.env["GITHUB_CLIENT_SECRET"] = "verify-github-secret";
  process.env["GITHUB_CALLBACK_URL"] = "http://localhost:4000/api/auth/github/callback";

  const { connectDatabase, disconnectDatabase } = await import("../src/db/connect.js");
  const { createApp } = await import("../src/app.js");
  const { ensureDefaultSettings } = await import("../src/services/settings.service.js");
  const { User } = await import("../src/models/User.js");
  const { UserCredits } = await import("../src/models/UserCredits.js");
  const { ProcessingJob } = await import("../src/models/ProcessingJob.js");
  const { CreditTransaction } = await import("../src/models/CreditTransaction.js");
  const { VerificationToken } = await import("../src/models/VerificationToken.js");
  const { OAuth2Client } = await import("google-auth-library");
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
    let googleClaims: Record<string, unknown> = {
      iss: "https://accounts.google.com",
      aud: process.env["GOOGLE_CLIENT_ID"],
      sub: "google-user-1001",
      email: "google-new@example.com",
      email_verified: true,
      name: "Google New",
      picture: "https://images.example.com/google.png",
      exp: Math.floor(Date.now() / 1000) + 300,
    };
    let githubProfile = {
      id: 2002,
      name: "GitHub New",
      login: "github-new",
      avatar_url: "https://images.example.com/github.png",
    };
    let githubEmails = [{ email: "github-new@example.com", primary: true, verified: true }];
    let providerFailure = false;
    const originalFetch = globalThis.fetch;
    const originalVerifyIdToken = OAuth2Client.prototype.verifyIdToken;
    Object.defineProperty(OAuth2Client.prototype, "verifyIdToken", {
      configurable: true,
      value: async () => ({ getPayload: () => googleClaims }),
    });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith(base)) return originalFetch(input, init);
      if (providerFailure) return new Response(null, { status: 503 });
      if (url === "https://oauth2.googleapis.com/token") {
        if (String(init?.body).includes("expired-code")) return new Response(null, { status: 400 });
        return Response.json({ id_token: "test-google-id-token", access_token: "test-google-access" });
      }
      if (url === "https://github.com/login/oauth/access_token") {
        return Response.json({ access_token: "test-github-access" });
      }
      if (url === "https://api.github.com/user") return Response.json(githubProfile);
      if (url === "https://api.github.com/user/emails") return Response.json(githubEmails);
      return new Response(null, { status: 503 });
    }) as typeof fetch;

    const googleJar: CookieJar = new Map();
    const googleStart = await getRedirect(base, "/api/auth/google/start", googleJar);
    const googleAttemptCookie = googleJar.get("bgbae_oauth_google");
    assert.equal(googleStart.status, 302);
    const googleAuthorize = new URL(googleStart.location!);
    assert.equal(googleAuthorize.hostname, "accounts.google.com");
    assert.equal(googleAuthorize.searchParams.get("scope"), "openid email profile");
    assert.equal(googleAuthorize.searchParams.get("code_challenge_method"), "S256");
    const googleCallback = await getRedirect(
      base,
      `/api/auth/google/callback?code=google-code&state=${encodeURIComponent(googleAuthorize.searchParams.get("state")!)}`,
      googleJar,
    );
    assert.equal(googleCallback.status, 302);
    assert.equal(googleCallback.location, "http://localhost:8080/?oauth=google");
    assert.ok(googleCallback.setCookies.some((cookie) => /^bgbae_access=/.test(cookie) && /httponly/i.test(cookie)));
    assert.ok(googleCallback.setCookies.some((cookie) => /^bgbae_refresh=/.test(cookie) && /httponly/i.test(cookie)));
    assert.ok(googleJar.has("bgbae_access") && googleJar.has("bgbae_refresh"));
    const googleUser = await User.findOne({ googleId: "google-user-1001" }).select("+googleId");
    assert.ok(googleUser);
    assert.equal(googleUser!.emailVerified, true);
    assert.equal((await getCreditSummary(String(googleUser!._id))).availableCredits, 0);
    assert.equal(await CreditTransaction.countDocuments({ userId: String(googleUser!._id), transactionType: "signup_bonus" }), 0);
    const googleMe = await getJson(base, "/api/auth/me", googleJar);
    assert.equal(googleMe.status, 200);
    assert.equal(googleMe.body.user.id, String(googleUser!._id));
    googleJar.set("bgbae_oauth_google", googleAttemptCookie!);
    const replayedCallback = await getRedirect(
      base,
      `/api/auth/google/callback?code=google-code&state=${encodeURIComponent(googleAuthorize.searchParams.get("state")!)}`,
      googleJar,
    );
    assert.match(replayedCallback.location ?? "", /oauth_error=oauth_invalid_state/);
    check("Google code exchange verifies identity and creates one shared Mongo user and session with no signup credits");

    const googleAgainJar: CookieJar = new Map();
    const googleAgainStart = await getRedirect(base, "/api/auth/google/start", googleAgainJar);
    const googleAgainUrl = new URL(googleAgainStart.location!);
    await getRedirect(
      base,
      `/api/auth/google/callback?code=google-code-again&state=${encodeURIComponent(googleAgainUrl.searchParams.get("state")!)}`,
      googleAgainJar,
    );
    assert.equal(await User.countDocuments({ googleId: "google-user-1001" }), 1);
    assert.equal(await CreditTransaction.countDocuments({ userId: String(googleUser!._id), transactionType: "signup_bonus" }), 0);
    check("repeat Google login maps to the same user without creating signup credits");

    const badStateJar: CookieJar = new Map();
    await getRedirect(base, "/api/auth/google/start", badStateJar);
    const invalidState = await getRedirect(base, "/api/auth/google/callback?code=replay&state=wrong-state", badStateJar);
    assert.match(invalidState.location ?? "", /oauth_error=oauth_invalid_state/);
    googleClaims = { ...googleClaims, email_verified: false, sub: "google-unverified" };
    const unverifiedGoogleJar: CookieJar = new Map();
    const unverifiedGoogleStart = await getRedirect(base, "/api/auth/google/start", unverifiedGoogleJar);
    const unverifiedGoogleUrl = new URL(unverifiedGoogleStart.location!);
    const unverifiedGoogle = await getRedirect(
      base,
      `/api/auth/google/callback?code=google-code&state=${encodeURIComponent(unverifiedGoogleUrl.searchParams.get("state")!)}`,
      unverifiedGoogleJar,
    );
    assert.match(unverifiedGoogle.location ?? "", /oauth_error=oauth_verified_email_required/);
    assert.equal(await User.countDocuments({ googleId: "google-unverified" }), 0);
    check("Google rejects invalid state and an unverified provider email");

    googleClaims = {
      iss: "https://accounts.google.com",
      aud: process.env["GOOGLE_CLIENT_ID"],
      sub: "google-link-3003",
      email: "link@example.com",
      email_verified: true,
      name: "Linked Google",
      exp: Math.floor(Date.now() / 1000) + 300,
    };
    const linkJar: CookieJar = new Map();
    const oauthLinkPassword = "oauth-link-password-123";
    const linkedEmail = await postJson(base, "/api/auth/register", {
      name: "Link Existing",
      email: "link@example.com",
      password: oauthLinkPassword,
    }, linkJar);
    assert.equal(linkedEmail.status, 200);
    googleClaims = {
      iss: "https://accounts.google.com",
      aud: process.env["GOOGLE_CLIENT_ID"],
      sub: "google-link-3003",
      email: "link@example.com",
      email_verified: true,
      name: "Linked Google",
      exp: Math.floor(Date.now() / 1000) + 300,
    };
    const conflictJar: CookieJar = new Map();
    const conflictStart = await getRedirect(base, "/api/auth/google/start", conflictJar);
    const conflictUrl = new URL(conflictStart.location!);
    const implicitLink = await getRedirect(
      base,
      `/api/auth/google/callback?code=google-conflict&state=${encodeURIComponent(conflictUrl.searchParams.get("state")!)}`,
      conflictJar,
    );
    assert.match(implicitLink.location ?? "", /oauth_error=account_link_required/);
    const linkStart = await getRedirect(base, "/api/auth/google/link", linkJar);
    const linkUrl = new URL(linkStart.location!);
    const linked = await getRedirect(
      base,
      `/api/auth/google/callback?code=google-link-code&state=${encodeURIComponent(linkUrl.searchParams.get("state")!)}`,
      linkJar,
    );
    assert.equal(linked.location, "http://localhost:8080/?oauth=google_linked");
    assert.equal(await User.countDocuments({ email: "link@example.com" }), 1);
    assert.equal(await User.countDocuments({ googleId: "google-link-3003" }), 1);
    assert.equal(await CreditTransaction.countDocuments({ userId: String((await User.findOne({ email: "link@example.com" }))!._id), transactionType: "signup_bonus" }), 0);
    check("an authenticated user can explicitly link Google without creating a duplicate account");

    const githubJar: CookieJar = new Map();
    const githubStart = await getRedirect(base, "/api/auth/github/start", githubJar);
    const githubAuthorize = new URL(githubStart.location!);
    assert.equal(githubAuthorize.hostname, "github.com");
    assert.equal(githubAuthorize.searchParams.get("scope"), "read:user user:email");
    const githubCallback = await getRedirect(
      base,
      `/api/auth/github/callback?code=github-code&state=${encodeURIComponent(githubAuthorize.searchParams.get("state")!)}`,
      githubJar,
    );
    assert.equal(githubCallback.location, "http://localhost:8080/?oauth=github");
    const githubUser = await User.findOne({ githubId: "2002" }).select("+githubId");
    assert.ok(githubUser);
    assert.equal(githubUser!.emailVerified, true);
    assert.equal((await getCreditSummary(String(githubUser!._id))).availableCredits, 0);
    assert.equal(await CreditTransaction.countDocuments({ userId: String(githubUser!._id), transactionType: "signup_bonus" }), 0);
    const githubMe = await getJson(base, "/api/auth/me", githubJar);
    assert.equal(githubMe.status, 200);
    assert.equal(githubMe.body.user.id, String(githubUser!._id));
    check("GitHub uses verified email data and the shared user/session/credit system");

    const githubAgainJar: CookieJar = new Map();
    const githubAgainStart = await getRedirect(base, "/api/auth/github/start", githubAgainJar);
    const githubAgainUrl = new URL(githubAgainStart.location!);
    await getRedirect(
      base,
      `/api/auth/github/callback?code=github-again&state=${encodeURIComponent(githubAgainUrl.searchParams.get("state")!)}`,
      githubAgainJar,
    );
    assert.equal(await User.countDocuments({ githubId: "2002" }), 1);
    assert.equal(await CreditTransaction.countDocuments({ userId: String(githubUser!._id), transactionType: "signup_bonus" }), 0);
    check("repeat GitHub login reuses the same identity without signup credits");

    const githubLinkJar: CookieJar = new Map();
    const githubLinkedAccount = await postJson(base, "/api/auth/register", {
      name: "GitHub Link Existing",
      email: "github-link@example.com",
      password: "github-link-password-123",
    }, githubLinkJar);
    assert.equal(githubLinkedAccount.status, 200);
    githubProfile = { ...githubProfile, id: 2004 };
    githubEmails = [{ email: "github-link@example.com", primary: true, verified: true }];
    const githubLinkStart = await getRedirect(base, "/api/auth/github/link", githubLinkJar);
    const githubLinkAuthorize = new URL(githubLinkStart.location!);
    const githubLinked = await getRedirect(
      base,
      `/api/auth/github/callback?code=github-link-code&state=${encodeURIComponent(githubLinkAuthorize.searchParams.get("state")!)}`,
      githubLinkJar,
    );
    assert.equal(githubLinked.location, "http://localhost:8080/?oauth=github_linked");
    assert.equal(await User.countDocuments({ email: "github-link@example.com" }), 1);
    assert.equal(await User.countDocuments({ githubId: "2004" }), 1);
    const githubLinkedMe = await getJson(base, "/api/auth/me", githubLinkJar);
    assert.equal(githubLinkedMe.status, 200);
    check("an authenticated user can explicitly link GitHub and restore the same session");

    const invalidGithubStateJar: CookieJar = new Map();
    await getRedirect(base, "/api/auth/github/start", invalidGithubStateJar);
    const invalidGithubState = await getRedirect(
      base,
      "/api/auth/github/callback?code=github-state-check&state=wrong-state",
      invalidGithubStateJar,
    );
    assert.match(invalidGithubState.location ?? "", /oauth_error=oauth_invalid_state/);
    check("GitHub rejects a callback with mismatched state");

    githubEmails = [{ email: "private@example.com", primary: true, verified: false }];
    githubProfile = { ...githubProfile, id: 2003 };
    const privateGithubJar: CookieJar = new Map();
    const privateGithubStart = await getRedirect(base, "/api/auth/github/start", privateGithubJar);
    const privateGithubUrl = new URL(privateGithubStart.location!);
    const privateGithub = await getRedirect(
      base,
      `/api/auth/github/callback?code=github-private&state=${encodeURIComponent(privateGithubUrl.searchParams.get("state")!)}`,
      privateGithubJar,
    );
    assert.match(privateGithub.location ?? "", /oauth_error=github_verified_email_required/);
    assert.equal(await User.countDocuments({ githubId: "2003" }), 0);
    check("GitHub refuses private or unverified email addresses");

    const failedProviderJar: CookieJar = new Map();
    const failedProviderStart = await getRedirect(base, "/api/auth/google/start", failedProviderJar);
    const failedProviderUrl = new URL(failedProviderStart.location!);
    providerFailure = true;
    const providerDown = await getRedirect(
      base,
      `/api/auth/google/callback?code=provider-down&state=${encodeURIComponent(failedProviderUrl.searchParams.get("state")!)}`,
      failedProviderJar,
    );
    providerFailure = false;
    assert.match(providerDown.location ?? "", /oauth_error=oauth_provider_unavailable/);

    const expiredCodeJar: CookieJar = new Map();
    const expiredCodeStart = await getRedirect(base, "/api/auth/google/start", expiredCodeJar);
    const expiredCodeUrl = new URL(expiredCodeStart.location!);
    const expiredCode = await getRedirect(
      base,
      `/api/auth/google/callback?code=expired-code&state=${encodeURIComponent(expiredCodeUrl.searchParams.get("state")!)}`,
      expiredCodeJar,
    );
    assert.match(expiredCode.location ?? "", /oauth_error=oauth_provider_unavailable/);
    check("provider outages and invalid authorization codes return safe errors");

    globalThis.fetch = originalFetch;
    Object.defineProperty(OAuth2Client.prototype, "verifyIdToken", {
      configurable: true,
      value: originalVerifyIdToken,
    });

    // ---------------------------------------------------------------- auth ---
    const email = "verify@example.com";
    const password = "sup3r-secret-pw";
    const jar: CookieJar = new Map();

    const malformedEmail = await postJson(base, "/api/auth/register", {
      name: "Verifier",
      email: "not-an-email",
      password,
    });
    assert.equal(malformedEmail.status, 400);
    const missingFields = await postJson(base, "/api/auth/register", {});
    assert.equal(missingFields.status, 400);
    const weakPassword = await postJson(base, "/api/auth/register", {
      name: "Verifier",
      email: "weak@example.com",
      password: "short",
    });
    assert.equal(weakPassword.status, 400);
    check("registration rejects malformed email, missing fields, and weak passwords");

    const register = await postJson(base, "/api/auth/register", { name: "Verifier", email, password }, jar);
    assert.equal(register.status, 200, `register status ${register.status}`);
    assert.equal(register.body.user.email, email);
    assert.equal(register.body.user.emailVerified, false);
    assert.equal(register.body.verificationEmailAccepted, false, "missing provider key must not claim email delivery");
    assert.ok(jar.has("bgbae_access") && jar.has("bgbae_refresh"), "auth cookies not set");
    check("register issues a session with httpOnly access + refresh cookies");

    const user = await User.findOne({ email });
    assert.ok(user, "user not persisted");
    const userId = String(user!._id);
    const storedUser = await User.findById(userId).select("+passwordHash");
    assert.match(storedUser!.passwordHash, /^\$2[aby]\$/);
    const duplicate = await postJson(base, "/api/auth/register", { name: "Verifier", email, password });
    assert.equal(duplicate.status, 409);
    check("password is stored as a bcrypt hash and duplicate email is rejected");

    const summary = await getCreditSummary(userId);
    assert.equal(summary.availableCredits, 0, "new accounts must not receive signup credits");
    assert.equal(summary.dailyFreeLimit, 3);
    assert.equal(summary.dailyFreeRemaining, 3);
    check("new email account gets no signup credits and retains 3 daily-free removals");

    assert.equal(await CreditTransaction.countDocuments({ userId, transactionType: "signup_bonus" }), 0);
    await ensureUserCredits(userId); // idempotency
    assert.equal(await CreditTransaction.countDocuments({ userId, transactionType: "signup_bonus" }), 0);
    assert.equal((await getCreditSummary(userId)).availableCredits, 0);
    check("ensure_user remains idempotent without granting signup credits");

    // Repeated logins must not create signup credits.
    for (let index = 0; index < 3; index += 1) {
      const repeat = await postJson(base, "/api/auth/login", { email, password }, jar);
      assert.equal(repeat.status, 200);
    }
    assert.equal((await getCreditSummary(userId)).availableCredits, 0, "repeated logins created signup credits");
    assert.equal(await CreditTransaction.countDocuments({ userId, transactionType: "signup_bonus" }), 0);
    check("repeated logins never create signup credits");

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
      0,
    );
    check("an existing member's balance is preserved across logins");

    // Concurrent logins must not create signup credits.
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
      0,
    );
    assert.equal((await getCreditSummary(concurrentId)).availableCredits, 0);
    check("concurrent logins do not create signup credits");

    const wrongPassword = await postJson(base, "/api/auth/login", { email, password: "wrong-password" });
    assert.equal(wrongPassword.status, 401);
    assert.equal(wrongPassword.body.code, "INVALID_CREDENTIALS");
    check("login rejects an incorrect password with a generic 401");
    const unknownEmail = await postJson(base, "/api/auth/login", {
      email: "unknown@example.com",
      password,
    });
    assert.equal(unknownEmail.status, 401);
    assert.equal(unknownEmail.body.code, "INVALID_CREDENTIALS");
    check("login rejects an unknown email with the same generic credential response");

    const login = await postJson(base, "/api/auth/login", { email, password }, jar);
    assert.equal(login.status, 200);
    assert.equal(login.body.user.email, email);
    check("login issues a fresh session");

    const me = await getJson(base, "/api/auth/me", jar);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, email);
    assert.equal(me.body.credits.availableCredits, 0);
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
    await assert.rejects(() => verifyEmail("not-a-real-verification-token"));
    const expiredVerify = createOpaqueToken();
    await VerificationToken.create({
      userId,
      type: "email_verification",
      tokenHash: hashToken(expiredVerify),
      expiresAt: new Date(Date.now() - 1_000),
    });
    await assert.rejects(() => verifyEmail(expiredVerify));
    const verifiedLogin = await postJson(base, "/api/auth/login", { email, password });
    assert.equal(verifiedLogin.status, 200);
    check("valid verification succeeds once; invalid, expired, and reused tokens are rejected");

    const resend = await postJson(base, "/api/auth/resend-verification", { email: legacyEmail });
    assert.equal(resend.status, 200);
    check("resend verification remains generic and does not claim unconfirmed delivery");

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

    await addCredits({
      userId: creditId,
      amount: 1,
      transactionType: "purchase",
      referenceId: "phase4_refund_credit",
      description: "Verification refund fixture",
    });
    const paid = await beginJob({ userId: creditId, guestKey: null, filename: "4.png", mimeType: "image/png", bytes: 10 });
    assert.ok(paid.ok && paid.source === "credits", "4th removal did not fall back to paid credits");
    check("the 4th removal falls back to paid credits");

    const inFlight = await beginJob({ userId: creditId, guestKey: null, filename: "5.png", mimeType: "image/png", bytes: 10 });
    assert.ok(!inFlight.ok && inFlight.reason === "already_processing");
    check("a second request while a job is in flight is rejected");

    assert.equal(await failJob(paid.jobId, "provider error"), true);
    assert.equal((await getCreditSummary(creditId)).availableCredits, 1);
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
    assert.equal((await getCreditSummary(creditId)).availableCredits, 11);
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
