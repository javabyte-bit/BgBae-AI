export interface PlanItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  price: number; // smallest currency unit (paise for INR)
  currency: string;
  billingInterval: "none" | "month" | "one_time";
  creditsPerPeriod: number;
  features: string[];
  isHighlighted: boolean;
  sortOrder: number;
}

export interface AppLimits {
  freeDailyLimit: number;
  guestDailyLimit: number;
  signupBonusCredits: number;
  resultRetentionHours: number;
}

export const DEFAULT_APP_LIMITS: AppLimits = {
  freeDailyLimit: 3,
  guestDailyLimit: 2,
  signupBonusCredits: 0,
  resultRetentionHours: 24,
};

/**
 * Mirrors the seeded rows in drizzle/migrations/0000_bgbae_core_schema.sql
 * so the pricing UI remains accurate even when Supabase env vars are not yet connected locally.
 */
export const FALLBACK_PLANS: PlanItem[] = [
  {
    id: "fallback-free",
    slug: "free",
    name: "Free",
    description: "Try BgBae AI every day at no cost.",
    price: 0,
    currency: "INR",
    billingInterval: "none",
    creditsPerPeriod: 0,
    features: [
      "Free background removals every day",
      "Standard AI processing",
      "Transparent PNG downloads",
      "All core features",
    ],
    isHighlighted: false,
    sortOrder: 1,
  },
  {
    id: "fallback-pro",
    slug: "pro",
    name: "Pro",
    description: "For creators and sellers who edit images every week.",
    price: 49900,
    currency: "INR",
    billingInterval: "month",
    creditsPerPeriod: 300,
    features: [
      "300 credits every month",
      "Priority processing where supported",
      "Processing history",
      "Transparent PNG downloads",
    ],
    isHighlighted: true,
    sortOrder: 2,
  },
  {
    id: "fallback-business",
    slug: "business",
    name: "Business",
    description: "For teams and agencies with high volumes.",
    price: 199900,
    currency: "INR",
    billingInterval: "month",
    creditsPerPeriod: 1500,
    features: [
      "1,500 credits every month",
      "Business usage",
      "Processing history",
      "API access available on request",
    ],
    isHighlighted: false,
    sortOrder: 3,
  },
  {
    id: "fallback-pack-50",
    slug: "pack-50",
    name: "50 credits",
    description: "One-time pack. No subscription.",
    price: 19900,
    currency: "INR",
    billingInterval: "one_time",
    creditsPerPeriod: 50,
    features: [
      "50 credits, used only on successful images",
      "No recurring charge",
      "Credits never expire",
    ],
    isHighlighted: false,
    sortOrder: 4,
  },
  {
    id: "fallback-pack-200",
    slug: "pack-200",
    name: "200 credits",
    description: "One-time pack. No subscription.",
    price: 59900,
    currency: "INR",
    billingInterval: "one_time",
    creditsPerPeriod: 200,
    features: [
      "200 credits, used only on successful images",
      "No recurring charge",
      "Credits never expire",
    ],
    isHighlighted: false,
    sortOrder: 5,
  },
];

export function formatPlanPrice(priceMinorUnits: number, currency = "INR"): string {
  if (priceMinorUnits <= 0) return "Free";
  const amount = priceMinorUnits / 100;
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(0)}`;
  }
}
