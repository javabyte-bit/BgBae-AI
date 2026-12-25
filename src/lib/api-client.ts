/**
 * Typed client for the BgBae Express + MongoDB API.
 *
 * Auth is carried by httpOnly cookies, so every request is sent with
 * `credentials: "include"`. When `VITE_API_BASE_URL` is unset the client uses
 * same-origin relative URLs, which the Vite dev server proxies to Express (see
 * `vite.config.ts`); in production set `VITE_API_BASE_URL` to the API origin.
 *
 * Nothing here holds secrets: the access/refresh tokens live in httpOnly
 * cookies the browser never exposes to JavaScript.
 */

const rawBase: unknown = import.meta.env["VITE_API_BASE_URL"];

const API_BASE = typeof rawBase === "string" ? rawBase.replace(/\/+$/, "") : "";

/** Error thrown for any non-2xx API response. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly missingEnvVars: string[];

  constructor(status: number, code: string, message: string, missingEnvVars: string[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.missingEnvVars = missingEnvVars;
  }
}

export interface ApiRequestOptions extends RequestInit {
  /** Skips the transparent refresh-and-retry for this call. */
  skipAuthRetry?: boolean;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** Reads `missingEnvVars` from either the top level or a nested `details` object. */
function missingEnvFrom(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];

  const record = payload as Record<string, unknown>;
  const direct = asStringArray(record["missingEnvVars"]);
  if (direct.length > 0) return direct;

  const details = record["details"];
  if (details && typeof details === "object") {
    return asStringArray((details as Record<string, unknown>)["missingEnvVars"]);
  }

  return [];
}

function toApiError(status: number, payload: unknown): ApiError {
  const record = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;

  const rawError = record["error"];
  const rawCode = record["code"];

  const message =
    typeof rawError === "string" && rawError.length > 0
      ? rawError
      : `Request failed (HTTP ${status}).`;
  const code =
    typeof rawCode === "string" && rawCode.length > 0 ? rawCode : "REQUEST_FAILED";

  return new ApiError(status, code, message, missingEnvFrom(payload));
}

/** Builds the absolute URL for an API path, honoring `VITE_API_BASE_URL`. */
export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;
}

// Endpoints where a 401 is expected and must NOT trigger a refresh retry.
const NO_RETRY_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/refresh",
  "/api/auth/logout",
]);

let refreshInFlight: Promise<boolean> | null = null;

/** Rotates the refresh cookie once; concurrent 401s share a single attempt. */
function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = fetch(apiUrl("/api/auth/refresh"), {
      method: "POST",
      credentials: "include",
    })
      .then((response) => response.ok)
      .catch(() => false)
      .then((ok) => {
        refreshInFlight = null;
        return ok;
      });
  }

  return refreshInFlight;
}

/**
 * Runs a request against the API with cookies attached. A single 401 triggers
 * one transparent refresh-and-retry using the httpOnly refresh cookie.
 */
export async function apiFetch(path: string, options: ApiRequestOptions = {}): Promise<Response> {
  const { skipAuthRetry = false, ...init } = options;

  const headers = new Headers(init.headers);
  if (!headers.has("Accept")) headers.set("Accept", "application/json");

  const response = await fetch(apiUrl(path), {
    ...init,
    credentials: "include",
    headers,
  });

  if (
    response.status === 401 &&
    !skipAuthRetry &&
    !NO_RETRY_PATHS.has(path) &&
    (await refreshSession())
  ) {
    return apiFetch(path, { ...options, skipAuthRetry: true });
  }

  return response;
}

/** Runs a request and parses a JSON body, throwing {@link ApiError} on failure. */
export async function apiJson<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const response = await apiFetch(path, options);
  const payload = await response.json().catch(() => null);

  if (!response.ok) throw toApiError(response.status, payload);

  return payload as T;
}

/** Converts a failed {@link Response} into an {@link ApiError}. */
export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  const payload = await response.json().catch(() => null);
  return toApiError(response.status, payload);
}

/** Convenience builder for a JSON request body. */
export function jsonRequest(method: "POST" | "PATCH" | "PUT" | "DELETE", value?: unknown): RequestInit {
  return {
    method,
    ...(value === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        }),
  };
}
