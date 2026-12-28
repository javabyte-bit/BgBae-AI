import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const requireFromServer = createRequire(path.resolve(process.cwd(), "server", "package.json"));
const mongoose = requireFromServer("mongoose");
const { reserveAiGeneration, aiGenerationProtectionConfig } = await import("../../server/src/services/ai-generation-protection.service.js");

const secret = "unit-test-hmac-secret-not-a-real-credential";
let counters;
let locks;

function duplicateKeyError() {
  const error = new Error("duplicate key");
  error.code = 11000;
  return error;
}

function createFakeDatabase() {
  const counterCollection = {
    async createIndex() { return "counter-expiry"; },
    async findOneAndUpdate({ _id }, update, options = {}) {
      let document = counters.get(_id);
      if (!document && !options.upsert) return null;
      if (!document) {
        document = { _id, count: 0, ...update.$setOnInsert };
        counters.set(_id, document);
      }
      document.count += update.$inc.count;
      return { ...document };
    },
  };
  const lockCollection = {
    async createIndex() { return "lock-expiry"; },
    async insertOne(document) {
      if (locks.has(document._id)) throw duplicateKeyError();
      locks.set(document._id, { ...document });
      return { acknowledged: true };
    },
    async deleteOne({ _id, expiresAt }) {
      const current = locks.get(_id);
      if (current && expiresAt?.$lte && current.expiresAt <= expiresAt.$lte) locks.delete(_id);
      return { deletedCount: current && !locks.has(_id) ? 1 : 0 };
    },
    async deleteMany({ _id }) {
      const ids = _id?.$in ?? [];
      let deletedCount = 0;
      for (const id of ids) if (locks.delete(id)) deletedCount += 1;
      return { deletedCount };
    },
  };
  return {
    collection(name) {
      if (name === "ai_generation_rate_limits") return counterCollection;
      if (name === "ai_generation_request_locks") return lockCollection;
      throw new Error("Unexpected collection name");
    },
  };
}

beforeEach(() => {
  counters = new Map();
  locks = new Map();
  mongoose.connection.db = createFakeDatabase();
});

async function reserve(userId, ipAddress, idempotencyKey, now = new Date("2026-01-01T00:01:00.000Z")) {
  return reserveAiGeneration({ userId, ipAddress, idempotencyKey, secret, now });
}

describe("durable AI generation abuse controls", () => {
  it("enforces per-user and per-IP windows without persisting raw identifiers", async () => {
    expect(aiGenerationProtectionConfig).toMatchObject({ windowMs: 600_000, userLimit: 6, ipLimit: 18, userConcurrency: 1, ipConcurrency: 3 });
    const release = await reserve("actual-user-id", "203.0.113.4", "request-00000000000001");
    await release();
    expect([...counters.keys()].every((key) => !key.includes("actual-user-id") && !key.includes("203.0.113.4"))).toBe(true);
    expect([...locks.keys()].some((key) => key.startsWith("active:"))).toBe(false);
  });

  it("blocks repeated sessions that share an IP after the IP allowance is exhausted", async () => {
    for (let index = 0; index < 18; index += 1) {
      const release = await reserve(`new-session-user-${index}`, "203.0.113.8", `ip-window-${String(index).padStart(8, "0")}`);
      await release();
    }
    await expect(reserve("new-session-user-19", "203.0.113.8", "ip-window-request-000019"))
      .rejects.toMatchObject({ code: "AI_RATE_LIMITED", statusCode: 429 });
  });

  it("limits a single account even when the caller rotates IP addresses", async () => {
    for (let index = 0; index < 6; index += 1) {
      const release = await reserve("one-account", `203.0.113.${20 + index}`, `user-window-${String(index).padStart(8, "0")}`);
      await release();
    }
    await expect(reserve("one-account", "203.0.113.50", "user-window-request-000007"))
      .rejects.toMatchObject({ code: "AI_RATE_LIMITED", statusCode: 429 });
  });

  it("rejects duplicate idempotency keys and concurrent generations", async () => {
    const releaseFirst = await reserve("same-user", "203.0.113.30", "same-request-000000001");
    await expect(reserve("same-user", "203.0.113.30", "same-request-000000001"))
      .rejects.toMatchObject({ code: "AI_DUPLICATE_REQUEST", statusCode: 409 });
    await expect(reserve("same-user", "203.0.113.30", "different-request-00001"))
      .rejects.toMatchObject({ code: "AI_CONCURRENT_REQUEST", statusCode: 429 });
    await releaseFirst();
  });

  it("fails closed if MongoDB protection storage is unavailable", async () => {
    mongoose.connection.db = null;
    await expect(reserve("one-user", "203.0.113.41", "unavailable-request-00001"))
      .rejects.toMatchObject({ code: "AI_PROTECTION_UNAVAILABLE", statusCode: 503 });
  });
});
