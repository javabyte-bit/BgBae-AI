import type { Request, RequestHandler } from "express";

import { User, type UserRole } from "../models/User.js";
import { ACCESS_COOKIE_NAME } from "../utils/cookies.js";
import { ForbiddenError, UnauthorizedError } from "../utils/errors.js";
import { verifyAccessToken } from "../utils/jwt.js";

export type AuthenticatedUser = {
  id: string;
  email: string;
  role: UserRole;
  emailVerified: boolean;
};

/** Bearer header first (API clients), then the httpOnly cookie (browser). */
function extractAccessToken(request: Request): string | null {
  const header = request.headers.authorization;

  if (header?.startsWith("Bearer ")) {
    const token = header.slice(7).trim();
    if (token.length > 0) return token;
  }

  const cookie = request.cookies?.[ACCESS_COOKIE_NAME];
  return typeof cookie === "string" && cookie.length > 0 ? cookie : null;
}

async function resolveUser(request: Request): Promise<AuthenticatedUser | null> {
  const token = extractAccessToken(request);
  if (!token) return null;

  const payload = verifyAccessToken(token);
  const user = await User.findById(payload.sub).select("email role emailVerified").lean();
  if (!user) return null;

  return {
    id: String(user._id),
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerified,
  };
}

/** Attaches the user when a valid session exists, otherwise continues anonymously. */
export const optionalAuth: RequestHandler = async (request, _response, next) => {
  try {
    request.user = (await resolveUser(request)) ?? undefined;
  } catch {
    request.user = undefined;
  }

  next();
};

/** Rejects the request unless a valid session exists. */
export const requireAuth: RequestHandler = async (request, _response, next) => {
  try {
    const user = await resolveUser(request);

    if (!user) {
      throw new UnauthorizedError("Authentication required.", "UNAUTHENTICATED");
    }

    request.user = user;
    next();
  } catch (error) {
    next(error);
  }
};

/** Rejects the request unless the session belongs to an administrator. */
export const requireAdmin: RequestHandler = async (request, _response, next) => {
  try {
    const user = await resolveUser(request);

    if (!user) {
      throw new UnauthorizedError("Authentication required.", "UNAUTHENTICATED");
    }

    if (user.role !== "admin") {
      throw new ForbiddenError("Administrator access is required.", "ADMIN_REQUIRED");
    }

    request.user = user;
    next();
  } catch (error) {
    next(error);
  }
};

export function getAuthUser(request: Request): AuthenticatedUser {
  if (!request.user) {
    throw new UnauthorizedError("Authentication required.", "UNAUTHENTICATED");
  }

  return request.user;
}
