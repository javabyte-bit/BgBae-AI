import type { RequestHandler } from "express";
import type { z } from "zod";

/**
 * Replaces `request.body` with the parsed, typed result of a Zod schema.
 *
 * Zod failures are forwarded to the centralized error handler, which already
 * renders ZodError as a 400 VALIDATION_ERROR with per-field details.
 */
export function validateBody(schema: z.ZodType): RequestHandler {
  return (request, _response, next) => {
    const result = schema.safeParse(request.body);

    if (!result.success) {
      next(result.error);
      return;
    }

    request.body = result.data;
    next();
  };
}
