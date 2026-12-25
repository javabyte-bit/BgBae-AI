import "dotenv/config";
import { z } from "zod";

/**
 * Environment schema. Only variables the API actually needs today are required;
 * later phases extend this file as they introduce new integrations.
 */

/** Treats a blank string (e.g. `N8N_WEBHOOK_URL=` in .env) as "not set". */
const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().trim().min(1, "is required (MongoDB Atlas connection string)"),
  CORS_ORIGINS: z.string().trim().default("http://localhost:5173,http://localhost:8080"),
  COOKIE_DOMAIN: z.string().trim().optional(),

  // --- authentication ---
  JWT_ACCESS_SECRET: z.string().trim().min(32, "must be at least 32 characters"),
  ACCESS_TOKEN_TTL: z.string().trim().default("15m"),
  REFRESH_TOKEN_TTL: z.string().trim().default("30d"),

  // --- public URLs used in emails and redirects ---
  APP_URL: z.url().default("http://localhost:5173"),
  API_PUBLIC_URL: z.url().default("http://localhost:4000"),

  // --- email (Resend). Without a key, emails are logged instead of sent. ---
  RESEND_API_KEY: z.string().trim().optional(),
  EMAIL_FROM: z.string().trim().default("BgBae AI <no-reply@localhost>"),

  // --- Phase 5 - background removal providers (at least one required for live processing) ---
  N8N_WEBHOOK_URL: optionalUrl,
  N8N_WEBHOOK_SECRET: z.string().trim().optional(),
  REMOVE_BG_API_KEY: z.string().trim().optional(),

  // Experimental Bria RMBG 3.0 provider. Development-only: ignored in production
  // so the normal n8n -> remove.bg precedence is never overridden.
  BRIA_API_TOKEN: z.string().trim().optional(),

  // --- Phase 5 - Cloudinary storage (optional: results are returned inline when unset) ---
  CLOUDINARY_CLOUD_NAME: z.string().trim().optional(),
  CLOUDINARY_API_KEY: z.string().trim().optional(),
  CLOUDINARY_API_SECRET: z.string().trim().optional(),
});

const parsed = EnvSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("\n");

  console.error(
    `[bgbae-api] Invalid environment configuration:\n${details}\n` +
      "See server/.env.example for the required variables.",
  );
  process.exit(1);
}

const raw = parsed.data;

export const env = {
  nodeEnv: raw.NODE_ENV,
  isProduction: raw.NODE_ENV === "production",
  isTest: raw.NODE_ENV === "test",
  port: raw.PORT,
  mongodbUri: raw.MONGODB_URI,
  corsOrigins: raw.CORS_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0),
  cookieDomain: raw.COOKIE_DOMAIN,

  jwtAccessSecret: raw.JWT_ACCESS_SECRET,
  accessTokenTtl: raw.ACCESS_TOKEN_TTL,
  refreshTokenTtl: raw.REFRESH_TOKEN_TTL,

  appUrl: raw.APP_URL.replace(/\/+$/, ""),
  apiPublicUrl: raw.API_PUBLIC_URL.replace(/\/+$/, ""),

  resendApiKey: raw.RESEND_API_KEY,
  emailFrom: raw.EMAIL_FROM,

  n8nWebhookUrl: raw.N8N_WEBHOOK_URL,
  n8nWebhookSecret: raw.N8N_WEBHOOK_SECRET,
  removeBgApiKey: raw.REMOVE_BG_API_KEY,
  briaApiToken: raw.BRIA_API_TOKEN,

  cloudinaryCloudName: raw.CLOUDINARY_CLOUD_NAME,
  cloudinaryApiKey: raw.CLOUDINARY_API_KEY,
  cloudinaryApiSecret: raw.CLOUDINARY_API_SECRET,
};

export type Env = typeof env;
