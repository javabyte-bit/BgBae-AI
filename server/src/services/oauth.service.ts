import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";

import { env } from "../config/env.js";
import { User } from "../models/User.js";
import { OAuthState } from "../models/OAuthState.js";
import { ConflictError, ServiceUnavailableError, isDuplicateKeyError } from "../utils/errors.js";
import { hashPassword } from "../utils/password.js";
import { createOpaqueToken, hashToken } from "../utils/tokens.js";

export type OAuthProvider = "google" | "github";
export type OAuthIntent = "login" | "link";

export type OAuthAttempt = {
  provider: OAuthProvider;
  state: string;
  verifier: string;
  intent: OAuthIntent;
  userId?: string;
  createdAt: number;
};

type SocialIdentity = {
  id: string;
  email: string;
  name: string;
  avatar: string;
};

const emailSchema = z.email();
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_AUTH_URL = "https://github.com/login/oauth/authorize";
const OAUTH_ATTEMPT_TTL_MS = 5 * 60 * 1000;

function unavailable(provider: OAuthProvider): never {
  throw new ServiceUnavailableError(
    `${provider === "google" ? "Google" : "GitHub"} sign-in is not configured on this server.`,
    "OAUTH_NOT_CONFIGURED",
  );
}

function providerCredentials(provider: OAuthProvider): {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
} {
  let credentials: { clientId: string; clientSecret: string; callbackUrl: string };
  if (provider === "google") {
    if (!env.googleClientId || !env.googleClientSecret) unavailable(provider);
    credentials = {
      clientId: env.googleClientId,
      clientSecret: env.googleClientSecret,
      callbackUrl: env.googleCallbackUrl,
    };
  } else {
    if (!env.githubClientId || !env.githubClientSecret) unavailable(provider);
    credentials = {
      clientId: env.githubClientId,
      clientSecret: env.githubClientSecret,
      callbackUrl: env.githubCallbackUrl,
    };
  }

  if (env.isProduction && !credentials.callbackUrl.startsWith("https://")) {
    throw new ServiceUnavailableError("Social sign-in requires an HTTPS callback URL in production.", "OAUTH_HTTPS_REQUIRED");
  }
  return credentials;
}

function secureEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function attemptSignature(payload: string): string {
  return createHmac("sha256", env.jwtAccessSecret).update(payload).digest("base64url");
}

export async function createOAuthAttempt(
  provider: OAuthProvider,
  intent: OAuthIntent,
  userId?: string,
): Promise<{ attempt: OAuthAttempt; cookieValue: string; authorizationUrl: string }> {
  const credentials = providerCredentials(provider);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const attempt: OAuthAttempt = {
    provider,
    state,
    verifier,
    intent,
    ...(userId ? { userId } : {}),
    createdAt: Date.now(),
  };
  const payload = Buffer.from(JSON.stringify(attempt)).toString("base64url");
  const cookieValue = `${payload}.${attemptSignature(payload)}`;
  await OAuthState.create({
    stateHash: hashToken(state),
    provider,
    expiresAt: new Date(attempt.createdAt + OAUTH_ATTEMPT_TTL_MS),
  });
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  const authorization = new URL(provider === "google" ? GOOGLE_AUTH_URL : GITHUB_AUTH_URL);
  authorization.searchParams.set("client_id", credentials.clientId);
  authorization.searchParams.set("redirect_uri", credentials.callbackUrl);
  authorization.searchParams.set("response_type", "code");
  authorization.searchParams.set("scope", provider === "google" ? "openid email profile" : "read:user user:email");
  authorization.searchParams.set("state", state);
  authorization.searchParams.set("code_challenge", challenge);
  authorization.searchParams.set("code_challenge_method", "S256");
  if (provider === "google") authorization.searchParams.set("prompt", "select_account");

  return { attempt, cookieValue, authorizationUrl: authorization.toString() };
}

export async function readOAuthAttempt(
  provider: OAuthProvider,
  cookieValue: unknown,
  returnedState: unknown,
): Promise<OAuthAttempt | null> {
  if (typeof cookieValue !== "string" || typeof returnedState !== "string") return null;
  const separator = cookieValue.lastIndexOf(".");
  if (separator <= 0) return null;
  const payload = cookieValue.slice(0, separator);
  const signature = cookieValue.slice(separator + 1);
  if (!secureEqual(signature, attemptSignature(payload))) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OAuthAttempt;
    if (
      parsed.provider !== provider ||
      (parsed.intent !== "login" && parsed.intent !== "link") ||
      typeof parsed.state !== "string" ||
      typeof parsed.verifier !== "string" ||
      typeof parsed.createdAt !== "number" ||
      Date.now() - parsed.createdAt > OAUTH_ATTEMPT_TTL_MS ||
      parsed.createdAt > Date.now() + 30_000 ||
      !secureEqual(parsed.state, returnedState) ||
      (parsed.intent === "link" && typeof parsed.userId !== "string")
    ) {
      return null;
    }
    const claimed = await OAuthState.findOneAndUpdate(
      {
        provider,
        stateHash: hashToken(parsed.state),
        usedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { $set: { usedAt: new Date() } },
    );
    return claimed ? parsed : null;
  } catch {
    return null;
  }
}

async function postForm<T>(url: string, fields: URLSearchParams): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: fields,
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new ServiceUnavailableError("The identity provider could not complete sign-in.", "OAUTH_PROVIDER_UNAVAILABLE");
  return (await response.json()) as T;
}

async function getJson<T>(url: string, accessToken: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${accessToken}`,
      "x-github-api-version": "2022-11-28",
    },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new ServiceUnavailableError("The identity provider could not complete sign-in.", "OAUTH_PROVIDER_UNAVAILABLE");
  return (await response.json()) as T;
}

async function googleIdentity(code: string, verifier: string): Promise<SocialIdentity> {
  const credentials = providerCredentials("google");
  const tokens = await postForm<{
    id_token?: string;
    access_token?: string;
    error?: string;
  }>(
    GOOGLE_TOKEN_URL,
    new URLSearchParams({
      code,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      redirect_uri: credentials.callbackUrl,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  );

  if (!tokens.id_token) {
    throw new ServiceUnavailableError("Google did not return a valid identity token.", "OAUTH_INVALID_RESPONSE");
  }

  const ticket = await new OAuth2Client(credentials.clientId).verifyIdToken({
    idToken: tokens.id_token,
    audience: credentials.clientId,
  });
  const claims = ticket.getPayload();
  if (
    !claims ||
    claims.iss !== "accounts.google.com" && claims.iss !== "https://accounts.google.com" ||
    claims.aud !== credentials.clientId ||
    !claims.sub ||
    claims.email_verified !== true ||
    !claims.email ||
    !emailSchema.safeParse(claims.email).success
  ) {
    throw new ConflictError("Google must provide an account with a verified email address.", "OAUTH_VERIFIED_EMAIL_REQUIRED");
  }

  return {
    id: claims.sub,
    email: claims.email.trim().toLowerCase(),
    name: claims.name?.trim() || claims.email,
    avatar: claims.picture ?? "",
  };
}

async function githubIdentity(code: string, verifier: string): Promise<SocialIdentity> {
  const credentials = providerCredentials("github");
  const tokens = await postForm<{ access_token?: string; error?: string }>(
    GITHUB_TOKEN_URL,
    new URLSearchParams({
      code,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      redirect_uri: credentials.callbackUrl,
      code_verifier: verifier,
    }),
  );
  if (!tokens.access_token) {
    throw new ServiceUnavailableError("GitHub did not return a valid access token.", "OAUTH_INVALID_RESPONSE");
  }

  const [profile, emails] = await Promise.all([
    getJson<{ id: number; name?: string | null; login: string; avatar_url?: string }>("https://api.github.com/user", tokens.access_token),
    getJson<Array<{ email: string; primary: boolean; verified: boolean }>>(
      "https://api.github.com/user/emails",
      tokens.access_token,
    ),
  ]);
  const email = emails.find((entry) => entry.primary && entry.verified)?.email ??
    emails.find((entry) => entry.verified)?.email;

  if (!email || !emailSchema.safeParse(email).success || !Number.isSafeInteger(profile.id)) {
    throw new ConflictError(
      "GitHub did not provide a verified email. Add and verify an email in GitHub, or use BgBae email sign-in.",
      "GITHUB_VERIFIED_EMAIL_REQUIRED",
    );
  }

  return {
    id: String(profile.id),
    email: email.trim().toLowerCase(),
    name: profile.name?.trim() || profile.login,
    avatar: profile.avatar_url ?? "",
  };
}

/** Exchanges a one-use code and returns only verified provider identity data. */
export function completeOAuth(provider: OAuthProvider, code: string, verifier: string): Promise<SocialIdentity> {
  return provider === "google" ? googleIdentity(code, verifier) : githubIdentity(code, verifier);
}

/** Finds or creates a shared Mongo user, or explicitly attaches an identity. */
export async function upsertSocialIdentity(
  provider: OAuthProvider,
  identity: SocialIdentity,
  linkUserId?: string,
): Promise<string> {
  const identityField = provider === "google" ? "googleId" : "githubId";
  const current = await User.findOne({ [identityField]: identity.id }).select(`+${identityField}`).lean();

  if (linkUserId) {
    const owner = await User.findById(linkUserId).select(`+${identityField}`);
    if (!owner) throw new ConflictError("The BgBae account could not be found. Sign in and try again.", "OAUTH_LINK_ACCOUNT_MISSING");
    if (current && String(current._id) !== String(owner._id)) {
      throw new ConflictError("That provider account is already connected to another BgBae account.", "OAUTH_IDENTITY_IN_USE");
    }
    if (owner[identityField] && owner[identityField] !== identity.id) {
      throw new ConflictError("A different account from this provider is already connected.", "OAUTH_PROVIDER_ALREADY_LINKED");
    }

    const emailOwner = await User.findOne({ email: identity.email }).select("_id").lean();
    if (emailOwner && String(emailOwner._id) !== String(owner._id)) {
      throw new ConflictError("This verified email belongs to another BgBae account. Sign in to that account before connecting it.", "ACCOUNT_LINK_REQUIRED");
    }

    if (!owner[identityField]) {
      try {
        await User.updateOne(
          {
            _id: owner._id,
            $or: [{ [identityField]: { $exists: false } }, { [identityField]: null }],
          },
          {
            $set: {
              [identityField]: identity.id,
              ...(owner.email === identity.email && !owner.emailVerified
                ? { emailVerified: true, emailVerifiedAt: new Date() }
                : {}),
            },
          },
        );
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
        throw new ConflictError("That provider account is already connected to another BgBae account.", "OAUTH_IDENTITY_IN_USE");
      }
    }
    return String(owner._id);
  }

  if (current) return String(current._id);

  const existingEmail = await User.findOne({ email: identity.email }).select("_id").lean();
  if (existingEmail) {
    throw new ConflictError(
      "This email already has a BgBae account. Sign in to that account, then connect this provider from your account menu.",
      "ACCOUNT_LINK_REQUIRED",
    );
  }

  try {
    const passwordHash = await hashPassword(createOpaqueToken());
    const user = await User.create({
      name: identity.name.trim().slice(0, 120) || identity.email,
      email: identity.email,
      passwordHash,
      emailVerified: true,
      emailVerifiedAt: new Date(),
      avatar: identity.avatar.slice(0, 2048),
      [identityField]: identity.id,
    });
    return String(user._id);
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const racedIdentity = await User.findOne({ [identityField]: identity.id }).select("_id").lean();
    if (racedIdentity) return String(racedIdentity._id);
    throw new ConflictError("This email already has a BgBae account. Sign in and explicitly connect the provider.", "ACCOUNT_LINK_REQUIRED");
  }
}
