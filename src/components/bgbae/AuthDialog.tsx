import { AlertCircle, CheckCircle2, Loader2, LogIn, ShieldCheck } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface AuthDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSignIn: () => Promise<void>;
}

export function AuthDialog({ open, onOpenChange, onSignIn }: AuthDialogProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleContinue = async () => {
    setError(null);
    setLoading(true);
    try {
      await onSignIn();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Sign-in isn't available in this environment yet. Configure the auth variables in .env.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md rounded-3xl border-border bg-white p-7">
        <DialogHeader className="text-center sm:text-center">
          <div className="mx-auto mb-3 flex justify-center">
            <img
              src="/auth-logo-512.png"
              alt="BgBae AI"
              className="h-10 w-auto object-contain"
            />
          </div>
          <DialogTitle className="text-2xl font-bold text-foreground">
            Sign in to BgBae AI
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Unlock free daily background removals, welcome bonus credits, and processing history
            synced securely with your Supabase account.
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 space-y-3 rounded-2xl border border-border bg-muted/60 p-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 text-foreground font-medium">
            <CheckCircle2 className="h-4 w-4 text-coral shrink-0" />
            <span>3 free daily removals for signed-in members</span>
          </div>
          <div className="flex items-center gap-2 text-foreground font-medium">
            <CheckCircle2 className="h-4 w-4 text-coral shrink-0" />
            <span>5 welcome bonus credits added once on signup</span>
          </div>
          <div className="flex items-center gap-2 text-foreground font-medium">
            <ShieldCheck className="h-4 w-4 text-coral shrink-0" />
            <span>Protected by Supabase Row Level Security</span>
          </div>
        </div>

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/8 p-3 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <Button
          type="button"
          onClick={handleContinue}
          disabled={loading}
          className="mt-4 h-12 w-full rounded-2xl bg-brand-gradient text-sm font-semibold text-white shadow-sm border-0 hover:opacity-95"
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Redirecting to sign in...
            </>
          ) : (
            <>
              <LogIn className="h-4 w-4" />
              Continue with BgBae Account
            </>
          )}
        </Button>

        <p className="text-center text-[11px] text-muted-foreground">
          Uses the project&apos;s existing authentication integration (`/api/auth/$`). No passwords
          are stored on this frontend.
        </p>
      </DialogContent>
    </Dialog>
  );
}
