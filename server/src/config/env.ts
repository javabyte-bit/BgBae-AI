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
  APP_URL: z.url().default("http://localhost:8080"),
  API_PUBLIC_URL: z.url().default("http://localhost:4000"),

  // --- email (Resend). Without a key, emails are logged instead of sent. ---
  RESEND_API_KEY: z.string().trim().optional(),
  EMAIL_FROM: z.string().trim().default("BgBae AI <no-reply@localhost>"),

  // --- social OAuth (server-side secrets only) ---
  GOOGLE_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  GOOGLE_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  GOOGLE_CALLBACK_URL: optionalUrl,
  GITHUB_CLIENT_ID: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  GITHUB_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  GITHUB_CALLBACK_URL: optionalUrl,

  // --- Phase 5 - background removal providers (at least one required for live processing) ---
  N8N_WEBHOOK_URL: optionalUrl,
  N8N_WEBHOOK_SECRET: z.string().trim().optional(),
  REMOVE_BG_API_KEY: z.string().trim().optional(),

  // Experimental Bria RMBG 3.0 provider. Development-only: ignored in production
  // so the normal n8n -> remove.bg precedence is never overridden.
  BRIA_API_TOKEN: z.string().trim().optional(),

  // --- Phase 6 - self-hosted rembg provider ---
  // Optional explicit provider selector. When set, ONLY that provider is used
  // (no silent fallback to another provider). Leave unset to keep the default
  // precedence: n8n -> remove.bg -> Bria (development only).
  BG_REMOVAL_PROVIDER: z.preprocess(
    emptyToUndefined,
    z.enum(["n8n", "removebg", "bria", "rembg", "knockout"]).optional(),
  ),
  // Base URL of the self-hosted rembg service (e.g. http://127.0.0.1:7000).
  // Inference endpoint is POST {REMBG_API_URL}/api/remove.
  REMBG_API_URL: optionalUrl,
  // Session model sent explicitly to rembg. rembg has its own built-in default
  // (u2net), so this is always sent to avoid using the wrong model by accident.
  REMBG_MODEL: z.string().trim().default("birefnet-general-lite"),
  // CPU inference on birefnet-general-lite can be slow; how long to wait before
  // treating the call as timed out.
  REMBG_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),

  // --- Phase 7 - Knockout API (useknockout.com) cloud provider ---
  // Server-side only: the token is never returned to a client or logged.
  KNOCKOUT_TOKEN: z.string().trim().optional(),
  // Base URL of the Knockout API. Inference endpoint is POST {KNOCKOUT_API_URL}/remove.
  KNOCKOUT_API_URL: optionalUrl,
  KNOCKOUT_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),

  // Cloudflare Workers AI text-to-image generation (server-side only).
  CLOUDFLARE_ACCOUNT_ID: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  CLOUDFLARE_API_TOKEN: z.preprocess(emptyToUndefined, z.string().trim().optional()),
  CLOUDFLARE_IMAGE_MODEL: z.preprocess(
    emptyToUndefined,
    z.string().trim().default("@cf/black-forest-labs/flux-1-schnell"),
  ),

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
  googleClientId: raw.GOOGLE_CLIENT_ID,
  googleClientSecret: raw.GOOGLE_CLIENT_SECRET,
  googleCallbackUrl: raw.GOOGLE_CALLBACK_URL ?? `${raw.API_PUBLIC_URL.replace(/\/+$/, "")}/api/auth/google/callback`,
  githubClientId: raw.GITHUB_CLIENT_ID,
  githubClientSecret: raw.GITHUB_CLIENT_SECRET,
  githubCallbackUrl: raw.GITHUB_CALLBACK_URL ?? `${raw.API_PUBLIC_URL.replace(/\/+$/, "")}/api/auth/github/callback`,

  n8nWebhookUrl: raw.N8N_WEBHOOK_URL,
  n8nWebhookSecret: raw.N8N_WEBHOOK_SECRET,
  removeBgApiKey: raw.REMOVE_BG_API_KEY,
  briaApiToken: raw.BRIA_API_TOKEN,

  bgRemovalProvider: raw.BG_REMOVAL_PROVIDER,
  rembgApiUrl: raw.REMBG_API_URL,
  rembgModel: raw.REMBG_MODEL,
  rembgTimeoutMs: raw.REMBG_TIMEOUT_MS,

  knockoutToken: raw.KNOCKOUT_TOKEN,
  knockoutApiUrl: raw.KNOCKOUT_API_URL,
  knockoutTimeoutMs: raw.KNOCKOUT_TIMEOUT_MS,

  cloudflareAccountId: raw.CLOUDFLARE_ACCOUNT_ID,
  cloudflareApiToken: raw.CLOUDFLARE_API_TOKEN,
  cloudflareImageModel: raw.CLOUDFLARE_IMAGE_MODEL,

  cloudinaryCloudName: raw.CLOUDINARY_CLOUD_NAME,
  cloudinaryApiKey: raw.CLOUDINARY_API_KEY,
  cloudinaryApiSecret: raw.CLOUDINARY_API_SECRET,
};

export type Env = typeof env;
