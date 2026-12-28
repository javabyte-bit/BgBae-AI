import { createHmac } from "node:crypto";

import mongoose from "mongoose";

const RATE_WINDOW_MS = 10 * 60 * 1000;
const USER_GENERATIONS_PER_WINDOW = 6;
const IP_GENERATIONS_PER_WINDOW = 18;
const IP_CONCURRENCY = 3;
const LEASE_MS = 2 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;

type CounterDocument = {
  _id: string;
  count: number;
  expiresAt: Date;
};

type LockDocument = {
  _id: string;
  expiresAt: Date;
};

export class AiGenerationProtectionError extends Error {
  constructor(
    readonly statusCode: 409 | 429 | 503,
    readonly code: "AI_RATE_LIMITED" | "AI_CONCURRENT_REQUEST" | "AI_DUPLICATE_REQUEST" | "AI_PROTECTION_UNAVAILABLE",
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "AiGenerationProtectionError";
  }
}

let indexesPromise: Promise<void> | null = null;

function collections() {
  const database = mongoose.connection.db;
  if (!database) throw new Error("MongoDB is not connected");
  return {
    counters: database.collection<CounterDocument>("ai_generation_rate_limits"),
    locks: database.collection<LockDocument>("ai_generation_request_locks"),
  };
}

async function ensureIndexes(): Promise<void> {
  if (!indexesPromise) {
    indexesPromise = (async () => {
      const { counters, locks } = collections();
      await Promise.all([
        counters.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "ai_rate_limit_expiry" }),
        locks.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "ai_request_lock_expiry" }),
      ]);
    })().catch((error: unknown) => {
      indexesPromise = null;
      throw error;
    });
  }
  await indexesPromise;
}

function digest(secret: string, purpose: string, value: string): string {
  return createHmac("sha256", secret).update(`${purpose}\0${value}`).digest("hex");
}

async function countRequest(key: string, now: Date, limit: number): Promise<{ count: number; expiresAt: Date }> {
  const { counters } = collections();
  const windowStart = Math.floor(now.getTime() / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  const expiresAt = new Date(windowStart + RATE_WINDOW_MS + 60_000);
  const id = `${key}:${windowStart}`;
  let result: CounterDocument | null;
  try {
    result = await counters.findOneAndUpdate(
      { _id: id },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
      { upsert: true, returnDocument: "after", includeResultMetadata: false },
    );
  } catch (error) {
    // A simultaneous first request can win the upsert race; retry as a normal increment.
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === 11000)) throw error;
    result = await counters.findOneAndUpdate(
      { _id: id },
      { $inc: { count: 1 } },
      { returnDocument: "after", includeResultMetadata: false },
    );
  }
  if (!result) throw new Error("AI request counter did not return a record");
  if (result.count > limit) {
    throw new AiGenerationProtectionError(
      429,
      "AI_RATE_LIMITED",
      "You have reached the image generation limit. Please wait a few minutes and try again.",
      Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 1000)),
    );
  }
  return { count: result.count, expiresAt };
}

async function acquireLock(id: string, expiresAt: Date, now: Date): Promise<void> {
  const { locks } = collections();
  try {
    await locks.insertOne({ _id: id, expiresAt });
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === 11000)) throw error;
    await locks.deleteOne({ _id: id, expiresAt: { $lte: now } });
    try {
      await locks.insertOne({ _id: id, expiresAt });
    } catch (retryError) {
      if (typeof retryError === "object" && retryError !== null && "code" in retryError && retryError.code === 11000) {
        throw new AiGenerationProtectionError(
          429,
          "AI_CONCURRENT_REQUEST",
          "A background is already being generated for this account or connection. Please wait for it to finish.",
          Math.ceil(LEASE_MS / 1000),
        );
      }
      throw retryError;
    }
  }
}

/**
 * Reserves a durable user/IP request slot and enforces fixed-window limits.
 * Only HMAC digests of user IDs, IP addresses, and idempotency keys are stored.
 */
export async function reserveAiGeneration(input: {
  userId: string;
  ipAddress: string;
  idempotencyKey: string;
  secret: string;
  now?: Date;
}): Promise<() => Promise<void>> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + LEASE_MS);
  const userKey = digest(input.secret, "user", input.userId);
  const ipKey = digest(input.secret, "ip", input.ipAddress);
  const idempotencyDigest = digest(input.secret, "idempotency", `${input.userId}:${input.idempotencyKey}`);

  try {
    await ensureIndexes();
    const { locks } = collections();
    try {
      await locks.insertOne({ _id: `idempotency:${idempotencyDigest}`, expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS) });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
        throw new AiGenerationProtectionError(
          409,
          "AI_DUPLICATE_REQUEST",
          "This generation request was already submitted. Use Regenerate to start a new request.",
        );
      }
      throw error;
    }

    const userLease = `active:user:${userKey}`;
    const ipLeases = Array.from({ length: IP_CONCURRENCY }, (_, index) => `active:ip:${ipKey}:${index}`);
    await acquireLock(userLease, expiresAt, now);
    let ipLease: string | null = null;
    try {
      for (const candidate of ipLeases) {
        try {
          await acquireLock(candidate, expiresAt, now);
          ipLease = candidate;
          break;
        } catch (error) {
          if (!(error instanceof AiGenerationProtectionError) || error.code !== "AI_CONCURRENT_REQUEST") throw error;
        }
      }
      if (!ipLease) {
        throw new AiGenerationProtectionError(
          429,
          "AI_CONCURRENT_REQUEST",
          "Too many backgrounds are being generated from this connection. Please wait for one to finish.",
          Math.ceil(LEASE_MS / 1000),
        );
      }

      const acquiredIpLease = ipLease;

      await Promise.all([
        countRequest(`user:${userKey}`, now, USER_GENERATIONS_PER_WINDOW),
        countRequest(`ip:${ipKey}`, now, IP_GENERATIONS_PER_WINDOW),
      ]);

      return async () => {
        const { locks: currentLocks } = collections();
        await currentLocks.deleteMany({ _id: { $in: [userLease, acquiredIpLease] } });
      };
    } catch (error) {
      await locks.deleteMany({ _id: { $in: [userLease, ...(ipLease ? [ipLease] : [])] } }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    if (error instanceof AiGenerationProtectionError) throw error;
    throw new AiGenerationProtectionError(
      503,
      "AI_PROTECTION_UNAVAILABLE",
      "Image generation is temporarily unavailable. Please try again shortly.",
    );
  }
}

export const aiGenerationProtectionConfig = {
  windowMs: RATE_WINDOW_MS,
  userLimit: USER_GENERATIONS_PER_WINDOW,
  ipLimit: IP_GENERATIONS_PER_WINDOW,
  userConcurrency: 1,
  ipConcurrency: IP_CONCURRENCY,
  leaseMs: LEASE_MS,
} as const;
