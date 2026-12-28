import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import morgan from "morgan";

import { env } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { authRouter } from "./routes/auth.js";
import { aiRouter } from "./routes/ai.js";
import { creditsRouter } from "./routes/credits.js";
import { healthRouter } from "./routes/health.js";
import { processingRouter } from "./routes/processing.js";
import { AppError } from "./utils/errors.js";

const API_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const API_RATE_LIMIT_MAX_REQUESTS = 300;

/**
 * Builds the Express application without binding a port, so tests can drive it
 * directly and src/index.ts owns the lifecycle.
 */
export function createApp(): express.Express {
  const app = express();

  app.disable("x-powered-by");
  // One proxy hop (the hosting load balancer) — required for correct client IPs
  // in logs and rate limiting.
  app.set("trust proxy", 1);

  app.use(helmet());
  app.use(
    cors({
      credentials: true,
      origin(origin, callback) {
        // No Origin header: curl, server-to-server calls, same-origin requests.
        if (!origin || env.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new AppError(`Origin not allowed by CORS: ${origin}`, 403, "CORS_FORBIDDEN"));
      },
    }),
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));
  app.use(cookieParser());

  if (!env.isTest) {
    // OAuth callback URLs contain single-use authorization codes. Never log
    // these request lines, even in development mode.
    app.use(
      morgan(env.isProduction ? "combined" : "dev", {
        skip: (request) => /^\/api\/auth\/(google|github)\/callback$/.test(request.path),
      }),
    );
  }

  app.use(
    "/api",
    rateLimit({
      windowMs: API_RATE_LIMIT_WINDOW_MS,
      limit: API_RATE_LIMIT_MAX_REQUESTS,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      message: {
        ok: false,
        code: "RATE_LIMITED",
        error: "Too many requests. Please slow down and try again shortly.",
      },
    }),
  );

  app.use("/api", healthRouter);
  app.use("/api/auth", authRouter);
  app.use("/api/ai", aiRouter);
  app.use("/api/credits", creditsRouter);
  app.use("/api/processing", processingRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
