import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";

import { AppError } from "../utils/errors.js";

/** Catches any request that did not match a route. */
export const notFoundHandler: RequestHandler = (request, response) => {
  response.status(404).json({
    ok: false,
    code: "NOT_FOUND",
    error: `Route not found: ${request.method} ${request.originalUrl}`,
  });
};

/**
 * Centralized error handler. Must keep the 4-argument signature so Express
 * treats it as an error handler.
 */
export const errorHandler: ErrorRequestHandler = (error, request, response, _next) => {
  let statusCode = 500;
  let code = "INTERNAL_ERROR";
  let message = "Something went wrong while processing your request.";
  let details: unknown;

  if (error instanceof ZodError) {
    statusCode = 400;
    code = "VALIDATION_ERROR";
    message = "Request payload is invalid.";
    details = error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
  } else if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.parse.failed"
  ) {
    statusCode = 400;
    code = "INVALID_JSON";
    message = "Request body must contain valid JSON.";
  } else if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.too.large"
  ) {
    statusCode = 413;
    code = "REQUEST_TOO_LARGE";
    message = "Request body is too large.";
  } else if (error instanceof AppError) {
    statusCode = error.statusCode;
    code = error.code;
    message = error.message;
    details = error.details;
  }

  if (statusCode >= 500) {
    console.error(`[bgbae-api] ${request.method} ${request.originalUrl} failed:`, error);
  } else {
    console.warn(`[bgbae-api] ${request.method} ${request.originalUrl} -> ${statusCode} ${code}: ${message}`);
  }

  const body: Record<string, unknown> = { ok: false, code, error: message };
  if (details !== undefined) {
    body.details = details;
  }
  response.status(statusCode).json(body);
};
