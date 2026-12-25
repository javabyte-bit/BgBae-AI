import express, { type Request, type Response } from "express";
import { z } from "zod";

import { env } from "../config/env.js";
import { getAuthUser, requireAuth } from "../middleware/auth.js";
import { validateBody } from "../middleware/validate.js";
import {
  getUserById,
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
import { BadRequestError, UnauthorizedError } from "../utils/errors.js";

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
  result: { user: PublicUser; tokens: SessionTokens },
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
  });
}

authRouter.post("/register", validateBody(registerSchema), async (request, response) => {
  const body = request.body as z.infer<typeof registerSchema>;
  const result = await registerUser(body, sessionMeta(request));
  respondWithSession(response, result);
});

authRouter.post("/login", validateBody(loginSchema), async (request, response) => {
  const body = request.body as z.infer<typeof loginSchema>;
  const result = await loginUser(body, sessionMeta(request));
  respondWithSession(response, result);
});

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
  async (request, response) => {
    const body = request.body as z.infer<typeof emailOnlySchema>;
    await resendVerification(body.email);

    response.json({
      ok: true,
      message: "If that address still needs confirming, a new link is on its way.",
    });
  },
);

authRouter.post(
  "/forgot-password",
  validateBody(emailOnlySchema),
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
  async (request, response) => {
    const body = request.body as z.infer<typeof resetPasswordSchema>;
    await resetPassword(body.token, body.password);

    response.json({ ok: true, message: "Your password has been updated. Please sign in." });
  },
);
