import { createHash, randomBytes } from "node:crypto";

/** Opaque, URL-safe secret handed to the client (never stored as-is). */
export function createOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Storage form for secrets. SHA-256 is enough here: the input is high-entropy. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
