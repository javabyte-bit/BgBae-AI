import { motion } from "framer-motion";
import { ArrowRight, Check, Coins, CreditCard, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DEFAULT_APP_LIMITS,
  FALLBACK_PLANS,
  formatPlanPrice,
  type AppLimits,
  type PlanItem,
} from "@/lib/plans-data";
import { BGBAE_EASE, BGBAE_SPRING, SectionReveal } from "./motion";

interface PricingSectionProps {
  onStartFree: () => void;
}

export function PricingSection({ onStartFree }: PricingSectionProps) {
  const [plans, setPlans] = useState<PlanItem[]>(FALLBACK_PLANS);
  const [limits, setLimits] = useState<AppLimits>(DEFAULT_APP_LIMITS);
  const [source, setSource] = useState<"supabase" | "fallback">("fallback");
  const [selectedPlan, setSelectedPlan] = useState<PlanItem | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/plans")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        if (Array.isArray(data.plans) && data.plans.length > 0) setPlans(data.plans);
        if (data.limits) setLimits(data.limits);
        if (data.source === "supabase" || data.source === "fallback") setSource(data.source);
      })
      .catch(() => {
        // Keep seeded fallback mirror plans
      });
    return () => {
      active = false;
    };
  }, []);

  const primaryPlans = plans.filter((p) => p.billingInterval !== "one_time");
  const creditPacks = plans.filter((p) => p.billingInterval === "one_time");

  return (
    <section
      id="pricing"
      className="relative scroll-mt-20 py-20 sm:py-28 bg-white border-t border-border/80"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionReveal className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center rounded-full border border-border bg-muted px-3.5 py-1 text-xs font-semibold text-coral">
            Simple, honest pricing
          </span>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl lg:text-[2.75rem]">
            Pay only for what{" "}
            <span className="text-brand-gradient">actually succeeds</span>
          </h2>
          <p className="mt-3 text-base text-muted-foreground">
            Start with {limits.freeDailyLimit} free daily removals after sign-in (and{" "}
            {limits.guestDailyLimit} guest tries/day). Failed jobs never consume credits.
          </p>
          {source === "supabase" && (
            <p className="mt-2 text-[11px] font-semibold text-success">
              Synced live with Supabase plans table
            </p>
          )}
        </SectionReveal>

        {/* Main plans (Free / Pro / Business) */}
        <div className="mt-12 grid gap-6 lg:grid-cols-3">
          {primaryPlans.map((plan, index) => {
            const isFree = plan.price <= 0;
            const isHighlighted = plan.isHighlighted;
            return (
              <motion.article
                key={plan.id}
                initial={{ opacity: 0, y: 24 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: "some" }}
                transition={{ duration: 0.52, delay: index * 0.08, ease: BGBAE_EASE }}
                whileHover={{ y: -6 }}
                className={`relative flex flex-col rounded-3xl border p-7 sm:p-8 transition-shadow ${
                  isHighlighted
                    ? "border-coral bg-gradient-to-b from-[#FFF2ED] via-white to-white shadow-[0_24px_56px_-24px_rgba(227,82,82,0.42)]"
                    : "border-border bg-background shadow-[0_10px_28px_-22px_rgba(39,35,35,0.2)]"
                }`}
              >
                {isHighlighted && (
                  <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full bg-brand-gradient px-4 py-1 text-xs font-bold text-white shadow-sm">
                    <Sparkles className="h-3 w-3" />
                    Most popular
                  </span>
                )}

                <div>
                  <h3 className="text-xl font-bold text-foreground">{plan.name}</h3>
                  <p className="mt-1.5 text-sm text-muted-foreground min-h-[40px]">
                    {plan.description}
                  </p>
                </div>

                <div className="mt-6 flex items-baseline gap-1.5">
                  <span className="font-display text-4xl font-extrabold tracking-tight text-foreground">
                    {formatPlanPrice(plan.price, plan.currency)}
                  </span>
                  {plan.billingInterval === "month" && (
                    <span className="text-sm font-medium text-muted-foreground">/ month</span>
                  )}
                </div>

                {plan.creditsPerPeriod > 0 ? (
                  <p className="mt-1.5 text-xs font-semibold text-coral">
                    {plan.creditsPerPeriod.toLocaleString()} credits every month
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs font-semibold text-muted-foreground">
                    {limits.freeDailyLimit} free/day · {limits.signupBonusCredits} signup bonus
                  </p>
                )}

                <ul className="mt-6 flex-1 space-y-3 border-t border-border pt-6">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2.5 text-sm text-foreground/90">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-coral/12 text-coral">
                        <Check className="h-3 w-3 stroke-[2.8]" />
                      </span>
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>

                <motion.div
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  transition={BGBAE_SPRING}
                  className="mt-8"
                >
                  <Button
                    type="button"
                    variant={isHighlighted ? "default" : "outline"}
                    onClick={() => (isFree ? onStartFree() : setSelectedPlan(plan))}
                    className={`h-12 w-full rounded-2xl text-sm font-semibold ${
                      isHighlighted
                        ? "bg-brand-gradient text-white border-0 shadow-[0_12px_28px_-12px_rgba(227,82,82,0.55)] hover:opacity-95"
                        : "bg-white border-border hover:bg-muted"
                    }`}
                  >
                    {isFree
                      ? "Start free"
                      : plan.slug === "business"
                        ? "Plan preview"
                        : `Choose ${plan.name}`}
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </motion.div>
              </motion.article>
            );
          })}
        </div>

        {/* One-time credit packs */}
        {creditPacks.length > 0 && (
          <SectionReveal delay={0.14} className="mt-12">
            <div className="rounded-3xl border border-border bg-muted/45 p-6 sm:p-8">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white border border-border text-coral shadow-xs">
                    <Coins className="h-5 w-5" />
                  </span>
                  <div>
                    <h3 className="text-lg font-bold text-foreground">
                      Pay-as-you-go credit packs
                    </h3>
                    <p className="text-xs sm:text-sm text-muted-foreground">
                      No monthly commitment. Credits never expire and only deduct on success.
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                {creditPacks.map((pack) => (
                  <div
                    key={pack.id}
                    className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-5 sm:flex-row sm:items-center sm:justify-between shadow-xs"
                  >
                    <div>
                      <div className="flex items-baseline gap-2.5">
                        <h4 className="text-base font-bold text-foreground">{pack.name}</h4>
                        <span className="font-display text-xl font-extrabold text-coral">
                          {formatPlanPrice(pack.price, pack.currency)}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{pack.description}</p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setSelectedPlan(pack)}
                      className="h-10 rounded-xl shrink-0"
                    >
                      Select pack
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          </SectionReveal>
        )}

        <p className="mt-6 text-center text-xs text-muted-foreground">
          Prices shown in INR matching the database schema. Live payment checkout (Razorpay) is not
          enabled yet — paid plans display as preview only until billing credentials are configured.
        </p>
      </div>

      {/* Honest Plan Preview Modal (never fakes checkout) */}
      <Dialog open={selectedPlan !== null} onOpenChange={(open) => !open && setSelectedPlan(null)}>
        <DialogContent className="sm:max-w-md rounded-3xl border-border bg-white p-7">
          <DialogHeader>
            <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-2xl bg-muted text-coral">
              <CreditCard className="h-5 w-5" />
            </div>
            <DialogTitle className="text-xl font-bold text-foreground">
              {selectedPlan?.name} — Checkout Coming Soon
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              Live billing is not connected in this build yet, so no charge will be made.
            </DialogDescription>
          </DialogHeader>

          {selectedPlan && (
            <div className="mt-3 rounded-2xl border border-border bg-background p-4 text-sm">
              <div className="flex items-center justify-between font-semibold text-foreground">
                <span>{selectedPlan.name}</span>
                <span>
                  {formatPlanPrice(selectedPlan.price, selectedPlan.currency)}
                  {selectedPlan.billingInterval === "month" ? " / mo" : " one-time"}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                The Supabase schema already includes{" "}
                <code className="font-semibold text-foreground">subscriptions</code>,{" "}
                <code className="font-semibold text-foreground">payment_transactions</code>, and{" "}
                <code className="font-semibold text-foreground">add_credits()</code> ready for
                Razorpay webhook integration.
              </p>
            </div>
          )}

          <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              onClick={() => {
                setSelectedPlan(null);
                onStartFree();
              }}
              className="h-11 flex-1 rounded-xl bg-brand-gradient text-white border-0"
            >
              Try Free workspace
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSelectedPlan(null)}
              className="h-11 rounded-xl"
            >
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
