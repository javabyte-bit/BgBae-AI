import { createFileRoute } from "@tanstack/react-router";

import { DEFAULT_APP_LIMITS, FALLBACK_PLANS, type AppLimits, type PlanItem } from "@/lib/plans-data";

export const Route = createFileRoute("/api/plans")({
  server: {
    handlers: {
      GET: async () => {
        const hasSupabase = Boolean(
          process.env["SUPABASE_URL"] && process.env["SUPABASE_PUBLISHABLE_KEY"],
        );

        if (!hasSupabase) {
          return new Response(
            JSON.stringify({
              ok: true,
              source: "fallback",
              plans: FALLBACK_PLANS,
              limits: DEFAULT_APP_LIMITS,
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "private, no-store",
              },
            },
          );
        }

        try {
          const { supabase } = await import("@/integrations/supabase/client");
          const [plansRes, settingsRes] = await Promise.all([
            supabase
              .from("plans")
              .select(
                "id, slug, name, description, price, currency, billing_interval, credits_per_period, features, is_highlighted, sort_order",
              )
              .eq("is_active", true)
              .order("sort_order", { ascending: true }),
            supabase.from("app_settings").select("key, value"),
          ]);

          const plans: PlanItem[] =
            !plansRes.error && plansRes.data && plansRes.data.length > 0
              ? plansRes.data.map((row) => ({
                  id: row.id,
                  slug: row.slug,
                  name: row.name,
                  description: row.description,
                  price: row.price,
                  currency: row.currency,
                  billingInterval:
                    row.billing_interval === "month" || row.billing_interval === "one_time"
                      ? row.billing_interval
                      : "none",
                  creditsPerPeriod: row.credits_per_period,
                  features: Array.isArray(row.features)
                    ? row.features.filter((f): f is string => typeof f === "string")
                    : [],
                  isHighlighted: row.is_highlighted,
                  sortOrder: row.sort_order,
                }))
              : FALLBACK_PLANS;

          const settingsMap = new Map<string, number>();
          if (!settingsRes.error && settingsRes.data) {
            for (const s of settingsRes.data) {
              settingsMap.set(s.key, s.value);
            }
          }

          const limits: AppLimits = {
            freeDailyLimit: settingsMap.get("free_daily_limit") ?? DEFAULT_APP_LIMITS.freeDailyLimit,
            guestDailyLimit: settingsMap.get("guest_daily_limit") ?? DEFAULT_APP_LIMITS.guestDailyLimit,
            signupBonusCredits:
              settingsMap.get("signup_bonus_credits") ?? DEFAULT_APP_LIMITS.signupBonusCredits,
            resultRetentionHours:
              settingsMap.get("result_retention_hours") ?? DEFAULT_APP_LIMITS.resultRetentionHours,
          };

          return new Response(
            JSON.stringify({
              ok: true,
              source: plansRes.error ? "fallback" : "supabase",
              plans,
              limits,
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "private, no-store",
              },
            },
          );
        } catch {
          return new Response(
            JSON.stringify({
              ok: true,
              source: "fallback",
              plans: FALLBACK_PLANS,
              limits: DEFAULT_APP_LIMITS,
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "private, no-store",
              },
            },
          );
        }
      },
    },
  },
});
