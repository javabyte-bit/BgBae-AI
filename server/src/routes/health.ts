import express from "express";

import { env } from "../config/env.js";
import { getDatabaseState } from "../db/connect.js";

export const healthRouter = express.Router();

/**
 * Liveness + readiness probe. Responds 503 until MongoDB is reachable so
 * deployments can tell "process up" apart from "API usable".
 */
healthRouter.get("/health", (_request, response) => {
  const database = getDatabaseState();

  response.status(database === "connected" ? 200 : 503).json({
    ok: database === "connected",
    service: "bgbae-api",
    environment: env.nodeEnv,
    database,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});
