import { env } from "../config/env.js";
import { RefreshToken } from "../models/RefreshToken.js";
import { User, type UserRole } from "../models/User.js";
import { VerificationToken } from "../models/VerificationToken.js";
import { expiryFromNow, parseDurationMs } from "../utils/dates.js";
import {
  BadRequestError,
  ConflictError,
  UnauthorizedError,
  isDuplicateKeyError,
} from "../utils/errors.js";
import { signAccessToken } from "../utils/jwt.js";
import { hashPassword, verifyPassword } from "../utils/password.js";
import { createOpaqueToken, hashToken } from "../utils/tokens.js";
import { ensureUserCredits } from "./credit.service.js";
import { sendPasswordResetEmail, sendVerificationEmail } from "./email.service.js";

const EMAIL_VERIFICATION_TTL = "24h";
const PASSWORD_RESET_TTL = "1h";

export type PublicUser = {
  id: string;
  name: string;
  email: string;
  avatar: string;
  role: UserRole;
  emailVerified: boolean;
};

export type SessionTokens = {
  accessToken: string;
  refreshToken: string;
  accessTokenMaxAgeMs: number;
  refreshTokenMaxAgeMs: number;
};

export type SessionMeta = {
  userAgent?: string | undefined;
  ip?: string | undefined;
};

/** Minimal shape shared by hydrated documents and lean results. */
type UserLike = {
  _id: unknown;
  name: string;
  email: string;
  avatar?: string | null;
  role: string;
  emailVerified?: boolean | null;
};

function toPublicUser(user: UserLike): PublicUser {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    avatar: user.avatar ?? "",
    role: user.role as UserRole,
    emailVerified: Boolean(user.emailVerified),
  };
}

async function issueSession(
  userId: string,
  payload: { email: string; role: UserRole },
  meta: SessionMeta,
): Promise<SessionTokens> {
  const accessToken = signAccessToken({
    sub: userId,
    email: payload.email,
    role: payload.role,
  });

  const refreshToken = createOpaqueToken();

  await RefreshToken.create({
    userId,
    tokenHash: hashToken(refreshToken),
    expiresAt: expiryFromNow(env.refreshTokenTtl),
    userAgent: (meta.userAgent ?? "").slice(0, 300),
    ip: (meta.ip ?? "").slice(0, 60),
  });

  return {
    accessToken,
    refreshToken,
    accessTokenMaxAgeMs: parseDurationMs(env.accessTokenTtl),
    refreshTokenMaxAgeMs: parseDurationMs(env.refreshTokenTtl),
  };
}

/** Issues a fresh single-use verification link, invalidating older ones. */
async function issueEmailVerification(user: UserLike): Promise<boolean> {
  await VerificationToken.deleteMany({
    userId: user._id,
    type: "email_verification",
    usedAt: null,
  });

  const token = createOpaqueToken();

  await VerificationToken.create({
    userId: user._id,
    type: "email_verification",
    tokenHash: hashToken(token),
    expiresAt: expiryFromNow(EMAIL_VERIFICATION_TTL),
  });

  // A broken or misconfigured mail provider must never fail the caller: the
  // token is already persisted, so the member can request a fresh link later.
  try {
    return await sendVerificationEmail({ to: user.email, name: user.name, token });
  } catch (error) {
    console.warn(
      "[bgbae-api] Verification email could not be sent; the account is still usable. " +
        "Check RESEND_API_KEY and EMAIL_FROM (EMAIL_FROM must use a verified sending domain).",
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

export async function registerUser(
  input: { name: string; email: string; password: string },
  meta: SessionMeta,
): Promise<{ user: PublicUser; tokens: SessionTokens; verificationEmailAccepted: boolean }> {
  const email = input.email.trim().toLowerCase();

  const existing = await User.findOne({ email }).select("_id").lean();

  if (existing) {
    throw new ConflictError("An account with this email already exists.", "EMAIL_IN_USE");
  }

  const passwordHash = await hashPassword(input.password);

  let user;

  try {
    user = await User.create({ name: input.name.trim(), email, passwordHash });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ConflictError("An account with this email already exists.", "EMAIL_IN_USE");
    }
    throw error;
  }

  await ensureUserCredits(String(user._id));
  const verificationEmailAccepted = await issueEmailVerification(user);

  const tokens = await issueSession(
    String(user._id),
    { email: user.email, role: user.role as UserRole },
    meta,
  );

  return { user: toPublicUser(user), tokens, verificationEmailAccepted };
}

export async function loginUser(
  input: { email: string; password: string },
  meta: SessionMeta,
): Promise<{ user: PublicUser; tokens: SessionTokens }> {
  const email = input.email.trim().toLowerCase();

  const user = await User.findOne({ email }).select("+passwordHash");

  if (!user) {
    throw new UnauthorizedError("Incorrect email or password.", "INVALID_CREDENTIALS");
  }

  const passwordMatches = await verifyPassword(input.password, user.passwordHash);

  if (!passwordMatches) {
    throw new UnauthorizedError("Incorrect email or password.", "INVALID_CREDENTIALS");
  }

  // Creates a zero-bonus credit row when needed; existing balances are preserved.
  await ensureUserCredits(String(user._id));

  const tokens = await issueSession(
    String(user._id),
    { email: user.email, role: user.role as UserRole },
    meta,
  );

  return { user: toPublicUser(user), tokens };
}

/**
 * Rotates a refresh session. A presented token that was already rotated means
 * the value leaked, so the whole token family for that user is revoked.
 */
export async function refreshSession(
  rawToken: string,
  meta: SessionMeta,
): Promise<{ user: PublicUser; tokens: SessionTokens }> {
  const stored = await RefreshToken.findOne({ tokenHash: hashToken(rawToken) });

  if (!stored) {
    throw new UnauthorizedError("Your session is no longer valid.", "INVALID_REFRESH_TOKEN");
  }

  if (stored.revokedAt) {
    await revokeAllSessions(String(stored.userId));
    throw new UnauthorizedError("Your session is no longer valid.", "INVALID_REFRESH_TOKEN");
  }

  if (stored.expiresAt.getTime() <= Date.now()) {
    throw new UnauthorizedError("Your session has expired.", "REFRESH_TOKEN_EXPIRED");
  }

  const user = await User.findById(stored.userId);

  if (!user) {
    throw new UnauthorizedError("Your session is no longer valid.", "INVALID_REFRESH_TOKEN");
  }

  const nextRefreshToken = createOpaqueToken();
  const nextTokenHash = hashToken(nextRefreshToken);

  const rotated = await RefreshToken.findOneAndUpdate(
    { _id: stored._id, revokedAt: null },
    { $set: { revokedAt: new Date(), replacedByTokenHash: nextTokenHash } },
  );

  if (!rotated) {
    // Lost a race with a concurrent refresh: treat it as token reuse.
    await revokeAllSessions(String(stored.userId));
    throw new UnauthorizedError("Your session is no longer valid.", "INVALID_REFRESH_TOKEN");
  }

  await RefreshToken.create({
    userId: stored.userId,
    tokenHash: nextTokenHash,
    expiresAt: expiryFromNow(env.refreshTokenTtl),
    userAgent: (meta.userAgent ?? "").slice(0, 300),
    ip: (meta.ip ?? "").slice(0, 60),
  });

  return {
    user: toPublicUser(user),
    tokens: {
      accessToken: signAccessToken({
        sub: String(user._id),
        email: user.email,
        role: user.role as UserRole,
      }),
      refreshToken: nextRefreshToken,
      accessTokenMaxAgeMs: parseDurationMs(env.accessTokenTtl),
      refreshTokenMaxAgeMs: parseDurationMs(env.refreshTokenTtl),
    },
  };
}

export async function logout(rawToken: string | null): Promise<void> {
  if (!rawToken) return;

  await RefreshToken.updateOne(
    { tokenHash: hashToken(rawToken), revokedAt: null },
    { $set: { revokedAt: new Date() } },
  );
}

async function revokeAllSessions(userId: string): Promise<void> {
  await RefreshToken.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
}

/** Claims a single-use verification token and flips the account to verified. */
export async function verifyEmail(rawToken: string): Promise<void> {
  const tokenHash = hashToken(rawToken);
  const token = await VerificationToken.findOne({
    tokenHash,
    type: "email_verification",
    usedAt: null,
  });

  if (!token || token.expiresAt.getTime() <= Date.now()) {
    throw new BadRequestError(
      "This verification link is invalid or has expired.",
      "INVALID_VERIFICATION_TOKEN",
    );
  }

  const claimed = await VerificationToken.findOneAndUpdate(
    { _id: token._id, usedAt: null },
    { $set: { usedAt: new Date() } },
  );

  if (!claimed) {
    throw new BadRequestError(
      "This verification link is invalid or has expired.",
      "INVALID_VERIFICATION_TOKEN",
    );
  }

  await User.updateOne(
    { _id: token.userId },
    { $set: { emailVerified: true, emailVerifiedAt: new Date() } },
  );
}

/** Always silent so the endpoint cannot be used to enumerate accounts. */
export async function resendVerification(email: string): Promise<void> {
  const user = await User.findOne({ email: email.trim().toLowerCase() });

  if (!user || user.emailVerified) return;

  await issueEmailVerification(user);
}

/** Always silent so the endpoint cannot be used to enumerate accounts. */
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await User.findOne({ email: email.trim().toLowerCase() });

  if (!user) return;

  await VerificationToken.deleteMany({
    userId: user._id,
    type: "password_reset",
    usedAt: null,
  });

  const token = createOpaqueToken();

  await VerificationToken.create({
    userId: user._id,
    type: "password_reset",
    tokenHash: hashToken(token),
    expiresAt: expiryFromNow(PASSWORD_RESET_TTL),
  });

  // The endpoint always answers identically (see auth routes), so a mail
  // provider failure is logged instead of surfaced — this keeps the response
  // identical for known and unknown addresses.
  try {
    await sendPasswordResetEmail({ to: user.email, name: user.name, token });
  } catch (error) {
    console.warn(
      "[bgbae-api] Password reset email could not be sent. " +
        "Check RESEND_API_KEY and EMAIL_FROM (EMAIL_FROM must use a verified sending domain).",
      error instanceof Error ? error.message : error,
    );
  }
}

export async function resetPassword(rawToken: string, newPassword: string): Promise<void> {
  const tokenHash = hashToken(rawToken);
  const token = await VerificationToken.findOne({
    tokenHash,
    type: "password_reset",
    usedAt: null,
  });

  if (!token || token.expiresAt.getTime() <= Date.now()) {
    throw new BadRequestError("This reset link is invalid or has expired.", "INVALID_RESET_TOKEN");
  }

  const claimed = await VerificationToken.findOneAndUpdate(
    { _id: token._id, usedAt: null },
    { $set: { usedAt: new Date() } },
  );

  if (!claimed) {
    throw new BadRequestError("This reset link is invalid or has expired.", "INVALID_RESET_TOKEN");
  }

  const passwordHash = await hashPassword(newPassword);

  await User.updateOne({ _id: token.userId }, { $set: { passwordHash } });

  // Force every device to sign in again with the new password.
  await revokeAllSessions(String(token.userId));
}

export async function getUserById(userId: string): Promise<PublicUser | null> {
  const user = await User.findById(userId).lean();
  return user ? toPublicUser(user) : null;
}

/** Creates an existing-format session for a provider-authenticated user. */
export async function issueSocialSession(
  userId: string,
  meta: SessionMeta,
): Promise<{ user: PublicUser; tokens: SessionTokens }> {
  const user = await User.findById(userId);
  if (!user) {
    throw new UnauthorizedError("Your account is no longer available.", "ACCOUNT_NOT_FOUND");
  }

  await ensureUserCredits(String(user._id));
  const tokens = await issueSession(
    String(user._id),
    { email: user.email, role: user.role as UserRole },
    meta,
  );

  return { user: toPublicUser(user), tokens };
}
