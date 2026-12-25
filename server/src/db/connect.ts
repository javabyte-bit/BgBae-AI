import mongoose from "mongoose";

export type DatabaseState = "disconnected" | "connected" | "connecting" | "disconnecting";

// mongoose.connection.readyState numeric values (0-3, plus 99 for uninitialized).
const READY_STATES: Record<number, DatabaseState> = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

/**
 * Connects to MongoDB Atlas. Throws when the cluster is unreachable so the
 * caller can decide whether to keep the process alive.
 */
export async function connectDatabase(uri: string): Promise<void> {
  mongoose.set("strictQuery", true);

  mongoose.connection.on("error", (error: unknown) => {
    console.error("[bgbae-api] MongoDB error:", error instanceof Error ? error.message : error);
  });

  mongoose.connection.on("disconnected", () => {
    console.warn("[bgbae-api] MongoDB disconnected");
  });

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 10,
  });
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
}

export function getDatabaseState(): DatabaseState {
  return READY_STATES[mongoose.connection.readyState] ?? "disconnected";
}
