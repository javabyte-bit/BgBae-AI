import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { connectDatabase, disconnectDatabase } from "./db/connect.js";

async function main(): Promise<void> {
  const app = createApp();

  const server = app.listen(env.port, () => {
    console.log(`[bgbae-api] listening on http://localhost:${env.port} (${env.nodeEnv})`);
  });

  // The API stays up when MongoDB is unreachable so /api/health can report the
  // real reason instead of the process dying silently at boot.
  connectDatabase(env.mongodbUri)
    .then(() => {
      console.log("[bgbae-api] connected to MongoDB");
    })
    .catch((error: unknown) => {
      console.error(
        "[bgbae-api] MongoDB connection failed; the API is up but unhealthy. Check MONGODB_URI.",
        error instanceof Error ? error.message : error,
      );
    });

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[bgbae-api] ${signal} received, shutting down...`);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await disconnectDatabase().catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

void main();
