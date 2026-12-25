import type { CookieOptions, Response } from "express";

import { env } from "../config/env.js";

export const ACCESS_COOKIE_NAME = "bgbae_access";
export const REFRESH_COOKIE_NAME = "bgbae_refresh";

// Refresh tokens are only needed by the session endpoints, so the browser never
// sends them anywhere else.
const REFRESH_COOKIE_PATH = "/api/auth";

function baseCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.isProduction,
    // Cross-site cookie (frontend and API are separate deployments in prod).
    sameSite: env.isProduction ? "none" : "lax",
    ...(env.cookieDomain ? { domain: env.cookieDomain } : {}),
  };
}

export type AuthCookieTokens = {
  accessToken: string;
  accessTokenMaxAgeMs: number;
  refreshToken: string;
  refreshTokenMaxAgeMs: number;
};

export function setAuthCookies(response: Response, tokens: AuthCookieTokens): void {
  response.cookie(ACCESS_COOKIE_NAME, tokens.accessToken, {
    ...baseCookieOptions(),
    path: "/",
    maxAge: tokens.accessTokenMaxAgeMs,
  });

  response.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
    ...baseCookieOptions(),
    path: REFRESH_COOKIE_PATH,
    maxAge: tokens.refreshTokenMaxAgeMs,
  });
}

export function clearAuthCookies(response: Response): void {
  response.clearCookie(ACCESS_COOKIE_NAME, { ...baseCookieOptions(), path: "/" });
  response.clearCookie(REFRESH_COOKIE_NAME, {
    ...baseCookieOptions(),
    path: REFRESH_COOKIE_PATH,
  });
}
