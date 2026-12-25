import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";

import { env } from "../config/env.js";
import type { UserRole } from "../models/User.js";
import { UnauthorizedError } from "./errors.js";

export type AccessTokenPayload = {
  sub: string;
  email: string;
  role: UserRole;
};

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, env.jwtAccessSecret, {
    expiresIn: env.accessTokenTtl as SignOptions["expiresIn"],
  });
}

/**
 * Verifies an access token. Throws UnauthorizedError for anything invalid so
 * callers never have to branch on library error types.
 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, env.jwtAccessSecret);

    if (typeof decoded !== "object" || decoded === null) {
      throw new UnauthorizedError("Invalid access token.", "INVALID_TOKEN");
    }

    const { sub, email, role } = decoded as Record<string, unknown>;

    if (typeof sub !== "string" || typeof email !== "string" || typeof role !== "string") {
      throw new UnauthorizedError("Invalid access token.", "INVALID_TOKEN");
    }

    return { sub, email, role: role as UserRole };
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      throw error;
    }

    if (error instanceof jwt.TokenExpiredError) {
      throw new UnauthorizedError("Your session has expired.", "TOKEN_EXPIRED");
    }

    throw new UnauthorizedError("Invalid access token.", "INVALID_TOKEN");
  }
}
