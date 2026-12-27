import express, { type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";

import { env } from "../config/env.js";
import { getAuthUser, requireAuth } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import {
  completeOAuth,
  createOAuthAttempt,
  readOAuthAttempt,
  upsertSocialIdentity,
  type OAuthProvider,
} from "../services/oauth.service.js";
import {
  getUserById,
  issueSocialSession,
  loginUser,
  logout,
  refreshSession,
  registerUser,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  verifyEmail,
  type SessionMeta,
  type SessionTokens,
  type PublicUser,
} from "../services/auth.service.js";
import { getCreditSummary } from "../services/credit.service.js";
import { REFRESH_COOKIE_NAME, clearAuthCookies, setAuthCookies } from "../utils/cookies.js";
import { AppError, BadRequestError, UnauthorizedError } from "../utils/errors.js";
import { ACCESS_COOKIE_NAME } from "../utils/cookies.js";
import { verifyAccessToken } from "../utils/jwt.js";

const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .max(128, "Password must be at most 128 characters.");

const registerSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(120, "Name is too long."),
  email: z.email("Enter a valid email address."),
  password: passwordSchema,
});

const loginSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Password is required."),
});

const emailOnlySchema = z.object({
  email: z.email("Enter a valid email address."),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, "Reset token is required."),
  password: passwordSchema,
});

export const authRouter = express.Router();

/**
 * Brute-force protection for the credential endpoints. Only *unsuccessful*
 * requests count toward the limit, so a legitimate sign-in is never throttled
 * while repeated wrong passwords / duplicate signups are. It is mounted AFTER
 * payload validation on purpose: malformed bodies (400s) are rejected by Zod
 * before they can consume a real sign-in's attempt budget, so a typo in a form
 * never locks a genuine member out.
 */
const authAttemptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: {
    ok: false,
    code: "TOO_MANY_ATTEMPTS",
    error: "Too many attempts. Please wait a few minutes and try again.",
  },
});

const oauthAttemptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

function sessionMeta(request: Request): SessionMeta {
  return {
    userAgent: request.get("user-agent") ?? undefined,
    ip: request.ip ?? undefined,
  };
}

/** Refresh token lives in an httpOnly cookie; API clients may send it in the body. */
function readRefreshToken(request: Request): string | null {
  const cookie = request.cookies?.[REFRESH_COOKIE_NAME];

  if (typeof cookie === "string" && cookie.length > 0) return cookie;

  const body = request.body as { refreshToken?: unknown } | undefined;

  if (body && typeof body.refreshToken === "string" && body.refreshToken.length > 0) {
    return body.refreshToken;
  }

  return null;
}

function respondWithSession(
  response: Response,
  result: { user: PublicUser; tokens: SessionTokens; verificationEmailAccepted?: boolean },
): void {
  setAuthCookies(response, {
    accessToken: result.tokens.accessToken,
    accessTokenMaxAgeMs: result.tokens.accessTokenMaxAgeMs,
    refreshToken: result.tokens.refreshToken,
    refreshTokenMaxAgeMs: result.tokens.refreshTokenMaxAgeMs,
  });

  response.status(200).json({
    ok: true,
    user: result.user,
    accessToken: result.tokens.accessToken,
    expiresInMs: result.tokens.accessTokenMaxAgeMs,
    ...(result.verificationEmailAccepted === undefined
      ? {}
      : { verificationEmailAccepted: result.verificationEmailAccepted }),
  });
}

authRouter.post(
  "/register",
  validateBody(registerSchema),
  authAttemptLimiter,
  async (request, response) => {
    const body = request.body as z.infer<typeof registerSchema>;
    const result = await registerUser(body, sessionMeta(request));
    respondWithSession(response, result);
  },
);

authRouter.post(
  "/login",
  validateBody(loginSchema),
  authAttemptLimiter,
  async (request, response) => {
    const body = request.body as z.infer<typeof loginSchema>;
    const result = await loginUser(body, sessionMeta(request));
    respondWithSession(response, result);
  },
);

authRouter.post("/refresh", async (request, response) => {
  const token = readRefreshToken(request);

  if (!token) {
    throw new UnauthorizedError("No active session.", "NO_REFRESH_TOKEN");
  }

  const result = await refreshSession(token, sessionMeta(request));
  respondWithSession(response, result);
});

authRouter.post("/logout", async (request, response) => {
  await logout(readRefreshToken(request));
  clearAuthCookies(response);
  response.json({ ok: true });
});

authRouter.get("/me", requireAuth, async (request, response) => {
  const authUser = getAuthUser(request);

  const [user, credits] = await Promise.all([
    getUserById(authUser.id),
    getCreditSummary(authUser.id),
  ]);

  if (!user) {
    throw new UnauthorizedError("Your account is no longer available.", "ACCOUNT_NOT_FOUND");
  }

  response.json({ ok: true, user, credits });
});

// Landing page for the link inside the verification email, so it redirects
// back into the app instead of showing raw JSON.
authRouter.get("/verify-email", async (request, response) => {
  const token = typeof request.query.token === "string" ? request.query.token : "";

  try {
    if (!token) {
      throw new BadRequestError("Verification token is missing.", "MISSING_TOKEN");
    }

    await verifyEmail(token);
    response.redirect(`${env.appUrl}/?verified=1`);
  } catch {
    response.redirect(`${env.appUrl}/?verified=0`);
  }
});

authRouter.post(
  "/resend-verification",
  validateBody(emailOnlySchema),
  authAttemptLimiter,
  async (request, response) => {
    const body = request.body as z.infer<typeof emailOnlySchema>;
    await resendVerification(body.email);

    response.json({
      ok: true,
      message: "If that account still needs confirming, a new verification request was processed.",
    });
  },
);

authRouter.post(
  "/forgot-password",
  validateBody(emailOnlySchema),
  authAttemptLimiter,
  async (request, response) => {
    const body = request.body as z.infer<typeof emailOnlySchema>;
    await requestPasswordReset(body.email);

    response.json({
      ok: true,
      message: "If an account exists for that email, a reset link is on its way.",
    });
  },
);

authRouter.post(
  "/reset-password",
  validateBody(resetPasswordSchema),
  authAttemptLimiter,
  async (request, response) => {
    const body = request.body as z.infer<typeof resetPasswordSchema>;
    await resetPassword(body.token, body.password);

    response.json({ ok: true, message: "Your password has been updated. Please sign in." });
  },
);

const oauthCookieOptions = {
  httpOnly: true,
  secure: env.isProduction,
  sameSite: "lax" as const,
  path: "/api/auth",
  maxAge: 5 * 60 * 1000,
  ...(env.cookieDomain ? { domain: env.cookieDomain } : {}),
};

function oauthAttemptCookie(provider: OAuthProvider): string {
  return `bgbae_oauth_${provider}`;
}

function clearOAuthAttemptCookie(response: Response, provider: OAuthProvider): void {
  const { maxAge: _maxAge, ...options } = oauthCookieOptions;
  response.clearCookie(oauthAttemptCookie(provider), options);
}

function oauthRedirect(code: string): string {
  const url = new URL(env.appUrl);
  url.searchParams.set("oauth_error", code);
  return url.toString();
}

function oauthSuccessRedirect(provider: OAuthProvider, intent: "login" | "link"): string {
  const url = new URL(env.appUrl);
  url.searchParams.set("oauth", intent === "link" ? `${provider}_linked` : provider);
  return url.toString();
}

function startOAuth(provider: OAuthProvider, intent: "login" | "link") {
  return async (request: Request, response: Response): Promise<void> => {
    try {
      const userId = intent === "link" ? getAuthUser(request).id : undefined;
      const { cookieValue, authorizationUrl } = await createOAuthAttempt(provider, intent, userId);
      response.cookie(oauthAttemptCookie(provider), cookieValue, oauthCookieOptions);
      response.redirect(302, authorizationUrl);
    } catch (error) {
      response.redirect(oauthRedirect(error instanceof AppError ? error.code : "oauth_unavailable"));
    }
  };
}

function safeOAuthError(error: unknown): string {
  if (error instanceof AppError) {
    if (
      error.code === "ACCOUNT_LINK_REQUIRED" ||
      error.code === "GITHUB_VERIFIED_EMAIL_REQUIRED" ||
      error.code === "OAUTH_VERIFIED_EMAIL_REQUIRED" ||
      error.code === "OAUTH_IDENTITY_IN_USE" ||
      error.code === "OAUTH_PROVIDER_ALREADY_LINKED" ||
      error.code === "OAUTH_LINK_ACCOUNT_MISSING" ||
      error.code === "OAUTH_PROVIDER_UNAVAILABLE" ||
      error.code === "OAUTH_HTTPS_REQUIRED" ||
      error.code === "OAUTH_INVALID_RESPONSE" ||
      error.code === "OAUTH_NOT_CONFIGURED"
    ) {
      return error.code.toLowerCase();
    }
  }
  return "oauth_failed";
}

function finishOAuth(provider: OAuthProvider) {
  return async (request: Request, response: Response): Promise<void> => {
    const cookieName = oauthAttemptCookie(provider);
    const cookieValue = request.cookies?.[cookieName] as unknown;
    clearOAuthAttemptCookie(response, provider);

    if (typeof request.query["error"] === "string") {
      response.redirect(
        oauthRedirect(request.query["error"] === "access_denied" ? `${provider}_cancelled` : "oauth_provider_error"),
      );
      return;
    }

    const attempt = await readOAuthAttempt(provider, cookieValue, request.query["state"]);
    const code = request.query["code"];
    if (!attempt || typeof code !== "string" || code.length < 1 || code.length > 2048) {
      response.redirect(oauthRedirect("oauth_invalid_state"));
      return;
    }

    try {
      if (attempt.intent === "link") {
        const accessToken = request.cookies?.[ACCESS_COOKIE_NAME];
        if (typeof accessToken !== "string" || !attempt.userId) {
          response.redirect(oauthRedirect("oauth_link_session_expired"));
          return;
        }
        const currentSession = verifyAccessToken(accessToken);
        if (currentSession.sub !== attempt.userId) {
          response.redirect(oauthRedirect("oauth_invalid_state"));
          return;
        }
      }

      const identity = await completeOAuth(provider, code, attempt.verifier);
      const userId = await upsertSocialIdentity(
        provider,
        identity,
        attempt.intent === "link" ? attempt.userId : undefined,
      );
      const result = await issueSocialSession(userId, sessionMeta(request));
      setAuthCookies(response, {
        accessToken: result.tokens.accessToken,
        accessTokenMaxAgeMs: result.tokens.accessTokenMaxAgeMs,
        refreshToken: result.tokens.refreshToken,
        refreshTokenMaxAgeMs: result.tokens.refreshTokenMaxAgeMs,
      });
      response.redirect(oauthSuccessRedirect(provider, attempt.intent));
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode >= 500) {
        console.error(`[bgbae-api] ${provider} OAuth callback failed (${safeOAuthError(error)}).`);
      }
      response.redirect(oauthRedirect(safeOAuthError(error)));
    }
  };
}

authRouter.get("/google/start", oauthAttemptLimiter, startOAuth("google", "login"));
authRouter.get("/github/start", oauthAttemptLimiter, startOAuth("github", "login"));
authRouter.get("/google/link", oauthAttemptLimiter, requireAuth, startOAuth("google", "link"));
authRouter.get("/github/link", oauthAttemptLimiter, requireAuth, startOAuth("github", "link"));
authRouter.get("/google/callback", oauthAttemptLimiter, finishOAuth("google"));
authRouter.get("/github/callback", oauthAttemptLimiter, finishOAuth("github"));
