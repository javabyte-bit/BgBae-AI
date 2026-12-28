import { AlertCircle, CircleHelp, Coins } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatCreditReset, type CreditSnapshot } from "@/lib/credit-data";

interface CreditPopoverProps {
  credits: CreditSnapshot | null;
  status: "loading" | "ready" | "error";
  error: string | null;
  onRetry: () => void;
  onOpenAuth: () => void;
}

function shortDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date)
    : "";
}

export function CreditPopover({ credits, status, error, onRetry, onOpenAuth }: CreditPopoverProps) {
  const freeRemaining = credits?.accountType === "member"
    ? credits.dailyFreeRemaining ?? 0
    : credits?.guestDailyRemaining ?? 0;
  const exhausted = credits
    ? freeRemaining === 0 && credits.availableCredits === 0
    : false;
  const low = credits
    ? exhausted || (freeRemaining <= 1 && credits.availableCredits === 0)
    : false;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={low ? "Credits, low balance" : "View credit balance and usage"}
          className={`h-9 rounded-full px-3 text-xs font-semibold ${low ? "border-amber-500/50 text-amber-800" : ""}`}
        >
          {low ? <AlertCircle className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" /> : <Coins className="mr-1.5 h-3.5 w-3.5 text-coral" aria-hidden="true" />}
          Credits
          {credits && <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5">{freeRemaining} free</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <div className="border-b border-border p-4">
          <div className="flex items-center gap-2 font-bold"><CircleHelp className="h-4 w-4 text-coral" />Credit details</div>
          {status === "loading" ? (
            <p className="mt-3 text-sm text-muted-foreground">Credit information is loading from the server.</p>
          ) : status === "error" || !credits ? (
            <div className="mt-3 space-y-2">
              <p role="alert" className="text-sm text-destructive">{error ?? "Credit information is unavailable."}</p>
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>Retry credit request</Button>
            </div>
          ) : (
            <>
              <p className="mt-3 text-sm font-semibold text-foreground">
                {exhausted
                  ? "You've used all your available image credits and free daily uses."
                  : credits.accountType === "member"
                    ? `You have ${credits.dailyFreeRemaining ?? 0} free daily image uses remaining.`
                    : `You have ${credits.guestDailyRemaining ?? 0} guest tries remaining today.`}
              </p>
              {credits.accountType === "member" && (
                <dl className="mt-3 space-y-2 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Free today</dt><dd className="font-semibold">{credits.dailyFreeRemaining} of {credits.freeDailyLimit}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Extra account credits</dt><dd className="font-semibold">{credits.availableCredits}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Successful image uses</dt><dd className="font-semibold">{credits.totalImageCreditsUsed}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Account credits used</dt><dd className="font-semibold">{credits.totalAccountCreditsUsed}</dd></div>
                </dl>
              )}
              {credits.accountType === "guest" && (
                <p className="mt-2 text-sm text-muted-foreground">Guest allowance: {credits.guestDailyRemaining} of {credits.guestDailyLimit} tries remaining today.</p>
              )}
              <p className="mt-3 text-xs text-muted-foreground">Daily allowances reset at {formatCreditReset(credits.nextResetAt)}.</p>
              {credits.accountType === "member" && <p className="mt-2 text-xs text-muted-foreground">Extra account credits are separate from today’s free allowance.</p>}
              {exhausted && <p className="mt-3 rounded-lg bg-amber-50 p-2.5 text-xs font-medium text-amber-900">Come back after the free allowance resets. Failed image processing does not consume credits.</p>}
            </>
          )}
        </div>
        {credits?.accountType === "member" && credits.recentUsage.length > 0 && (
          <div className="p-4">
            <h3 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Recent image usage</h3>
            <ul className="mt-2 space-y-2">
              {credits.recentUsage.slice(0, 5).map((entry, index) => (
                <li key={`${entry.createdAt}-${index}`} className="flex items-start justify-between gap-3 text-xs">
                  <span className="min-w-0 truncate text-foreground">{entry.filename}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {entry.status === "failed"
                      ? "Failed · refunded"
                      : entry.source === "daily_free"
                        ? "Free daily use"
                        : entry.source === "credits"
                          ? "Account credit"
                          : entry.source === "guest"
                            ? "Guest allowance"
                            : "Usage recorded"}
                    {entry.createdAt ? ` · ${shortDate(entry.createdAt)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="border-t border-border p-3">
          {credits?.accountType === "guest" && <Button type="button" variant="ghost" onClick={onOpenAuth} className="mb-1 h-8 w-full justify-start text-xs">Sign in for the member daily allowance</Button>}
          <a href="#how-credits-work" className="block rounded-md px-2 py-1.5 text-xs font-semibold text-coral hover:bg-muted">How credits work</a>
          {credits?.accountType === "member" && <a href="#credit-history" className="block rounded-md px-2 py-1.5 text-xs font-semibold text-coral hover:bg-muted">View recent usage history</a>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
