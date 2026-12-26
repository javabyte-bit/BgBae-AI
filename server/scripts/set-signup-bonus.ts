/**
 * One-off maintenance script: set the live `signup_bonus_credits` AppSetting row
 * to 8 (the shipped default for new Free signups).
 *
 * It touches ONLY that single setting key and never reads or writes any user's
 * credit balance, so existing users are unaffected. Safe to re-run.
 *
 * Run from the server workspace:  npm run set:signup-bonus
 * The MongoDB URI is read from server/.env and is never printed.
 */
import "dotenv/config";

async function main(): Promise<void> {
  const uri = process.env["MONGODB_URI"];

  if (!uri) {
    console.error("MONGODB_URI is not set in the server environment; nothing to update.");
    process.exitCode = 1;
    return;
  }

  const { connectDatabase, disconnectDatabase } = await import("../src/db/connect.js");
  const { getSetting, setSetting } = await import("../src/services/settings.service.js");

  await connectDatabase(uri);

  try {
    const before = await getSetting("signup_bonus_credits");
    await setSetting("signup_bonus_credits", 8);
    const after = await getSetting("signup_bonus_credits");

    console.log(`signup_bonus_credits updated: ${before} -> ${after}`);
  } finally {
    await disconnectDatabase().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  console.error(
    "Failed to update signup_bonus_credits:",
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
});
