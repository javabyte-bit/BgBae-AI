import { createHash } from "node:crypto";
import type { Request } from "express";

/**
 * Stable, non-reversible key for an anonymous visitor.
 *
 * Mirrors the original `sha256Short(ip:ua)` helper: the raw IP and user agent
 * are never stored, only a 16-byte digest used to count the guest daily limit.
 */
export function guestKeyFromRequest(request: Request): string | null {
  const forwarded = request.headers["cf-connecting-ip"] ?? request.headers["x-forwarded-for"];
  const ip =
    (typeof forwarded === "string" ? forwarded.split(",")[0]?.trim() : undefined) ??
    request.ip ??
    "";

  if (!ip) return null;

  const userAgent = request.get("user-agent") ?? "";
  return createHash("sha256").update(`${ip}:${userAgent}`).digest("hex").slice(0, 32);
}
