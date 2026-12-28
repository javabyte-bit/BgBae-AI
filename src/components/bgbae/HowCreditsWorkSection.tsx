import { Clock3, Gift, ImageIcon, UsersRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { CreditSnapshot } from "@/lib/credit-data";
import { formatCreditReset } from "@/lib/credit-data";

interface HowCreditsWorkSectionProps {
  credits: CreditSnapshot | null;
  status: "loading" | "ready" | "error";
  error: string | null;
  onRetry: () => void;
}

export function HowCreditsWorkSection({ credits, status, error, onRetry }: HowCreditsWorkSectionProps) {
  return (
    <section id="how-credits-work" className="scroll-mt-24 bg-muted/35 py-16 sm:py-20">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="text-center">
          <span className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-3.5 py-1 text-xs font-semibold text-coral">
            <Gift className="h-4 w-4" aria-hidden="true" /> Free credits, clearly explained
          </span>
          <h2 className="mt-4 text-3xl font-extrabold text-foreground sm:text-4xl">How credits work</h2>
          <p className="mx-auto mt-3 max-w-2xl text-muted-foreground">
            These limits come from BgBae’s active backend settings. Failed image processing does not use a credit.
          </p>
        </div>

        {status === "loading" ? (
          <p className="mx-auto mt-8 max-w-xl rounded-2xl border border-border bg-background p-5 text-center text-sm text-muted-foreground">
            Credit limits are loading from the server. Your balance will appear when the credit service responds.
          </p>
        ) : status === "error" || !credits ? (
          <div className="mx-auto mt-8 max-w-xl rounded-2xl border border-border bg-background p-5 text-center">
            <p role="alert" className="text-sm text-destructive">{error ?? "Credit information is unavailable."}</p>
            <Button type="button" variant="outline" size="sm" onClick={onRetry} className="mt-3">Retry credit request</Button>
          </div>
        ) : (
          <>
            <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <article className="rounded-2xl border border-border bg-background p-5">
                <UsersRound className="h-5 w-5 text-coral" aria-hidden="true" />
                <h3 className="mt-3 font-bold">Signed-in daily allowance</h3>
                <p className="mt-1 text-2xl font-extrabold">{credits.freeDailyLimit} <span className="text-sm font-semibold">free images/day</span></p>
              </article>
              <article className="rounded-2xl border border-border bg-background p-5">
                <UsersRound className="h-5 w-5 text-coral" aria-hidden="true" />
                <h3 className="mt-3 font-bold">Guest allowance</h3>
                <p className="mt-1 text-2xl font-extrabold">{credits.guestDailyLimit} <span className="text-sm font-semibold">tries/day</span></p>
              </article>
              <article className="rounded-2xl border border-border bg-background p-5">
                <Clock3 className="h-5 w-5 text-coral" aria-hidden="true" />
                <h3 className="mt-3 font-bold">Next daily reset</h3>
                <p className="mt-2 text-sm font-semibold">{formatCreditReset(credits.nextResetAt)}</p>
              </article>
            </div>

            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <article className="rounded-2xl border border-border bg-background p-5 sm:p-6">
                <h3 className="flex items-center gap-2 font-bold"><ImageIcon className="h-4 w-4 text-coral" />What one image costs</h3>
                <ul className="mt-3 space-y-2 text-sm leading-relaxed text-muted-foreground">
                  <li>A successful image operation uses one free daily allowance first. After it runs out, {credits.successfulImageAccountCreditCost} account credit is deducted.</li>
                  <li>Replace Background counts as one image operation; editing its result locally does not use another credit.</li>
                  <li>Failed operations are refunded and cost {credits.failedImageCreditCost} credits.</li>
                </ul>
              </article>
              <article className="rounded-2xl border border-border bg-background p-5 sm:p-6">
                <h3 className="flex items-center gap-2 font-bold"><Clock3 className="h-4 w-4 text-coral" />Resets and remaining credits</h3>
                <ul className="mt-3 space-y-2 text-sm leading-relaxed text-muted-foreground">
                  <li>Daily allowances reset at midnight UTC. Unused daily uses do not roll into the next day.</li>
                  <li>Account credits are separate from the daily allowance and are not cleared by its daily reset.</li>
                  <li>When both are empty, come back after the reset. The navbar credit panel shows your current balance from the server.</li>
                </ul>
              </article>
            </div>

            <div id="credit-history" className="mt-5 scroll-mt-24 rounded-2xl border border-border bg-background p-5 sm:p-6">
                <h3 className="font-bold">Recent image usage</h3>
                {credits.accountType === "guest" ? (
                  <p className="mt-2 text-sm text-muted-foreground">Sign in to view your recent image usage.</p>
                ) : credits.recentUsage.length === 0 ? (
                  <p className="mt-2 text-sm text-muted-foreground">Your recent image usage will appear here after your first operation.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-border">
                    {credits.recentUsage.map((entry, index) => (
                      <li key={`${entry.createdAt}-${index}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                        <span className="min-w-0 truncate font-medium">{entry.filename}</span>
                        <span className="text-xs text-muted-foreground">
                          {entry.status === "failed"
                            ? "Failed · no charge"
                            : entry.source === "daily_free"
                              ? "Free daily use"
                              : entry.source === "credits"
                                ? "Account credit"
                                : entry.source === "guest"
                                  ? "Guest allowance"
                                  : "Usage recorded"}
                          {entry.createdAt ? ` · ${new Date(entry.createdAt).toLocaleString()}` : ""}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
