
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  LogIn,
  ShieldCheck,
  UserPlus,
} from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiJson, jsonRequest } from "@/lib/api-client";

interface AuthDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSignIn: () => Promise<void>;
}

export function AuthDialog({
  open,
  onOpenChange,
  onSignIn,
}: AuthDialogProps) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resetMessages = () => {
    setError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetMessages();
    setLoading(true);

    try {
      if (password.length < 8) {
        throw new Error("Password must contain at least 8 characters.");
      }

      if (mode === "signup") {
        await apiJson(
          "/api/auth/register",
          jsonRequest("POST", {
            name: name.trim(),
            email: email.trim(),
            password,
          }),
        );

        await onSignIn();
        onOpenChange(false);
        toast.success("Account created! Check your email to verify your address.");
      } else {
        await apiJson(
          "/api/auth/login",
          jsonRequest("POST", {
            email: email.trim(),
            password,
          }),
        );

        await onSignIn();
        onOpenChange(false);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Authentication failed. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        onOpenChange(value);
        if (!value) resetMessages();
      }}
    >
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
            {mode === "signin" ? "Welcome back!" : "Create your account"}
          </DialogTitle>

          <DialogDescription className="text-sm text-muted-foreground">
            {mode === "signin"
              ? "Sign in to continue creating with BgBae AI."
              : "Join BgBae AI and get started with your creative workspace."}
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 space-y-3 rounded-2xl border border-border bg-muted/60 p-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 font-medium text-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-coral" />
            <span>Your personal BgBae AI account</span>
          </div>
          <div className="flex items-center gap-2 font-medium text-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-coral" />
            <span>Access your account across sessions</span>
          </div>
          <div className="flex items-center gap-2 font-medium text-foreground">
            <ShieldCheck className="h-4 w-4 shrink-0 text-coral" />
            <span>Secured with encrypted, httpOnly sessions</span>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {mode === "signup" && (
            <div className="space-y-1.5">
              <label htmlFor="auth-name" className="text-sm font-medium text-foreground">
                Full name
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Your name"
                className="h-11 w-full rounded-xl border border-border bg-white px-3 text-sm outline-none focus:border-coral focus:ring-2 focus:ring-coral/15"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="text-sm font-medium text-foreground">
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              className="h-11 w-full rounded-xl border border-border bg-white px-3 text-sm outline-none focus:border-coral focus:ring-2 focus:ring-coral/15"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="text-sm font-medium text-foreground">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              minLength={8}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="At least 8 characters"
              className="h-11 w-full rounded-xl border border-border bg-white px-3 text-sm outline-none focus:border-coral focus:ring-2 focus:ring-coral/15"
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/8 p-3 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <Button
            type="submit"
            disabled={loading}
            className="h-12 w-full rounded-2xl border-0 bg-brand-gradient text-sm font-semibold text-white shadow-sm hover:opacity-95"
          >
            {loading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Please wait...
              </>
            ) : mode === "signin" ? (
              <>
                <LogIn className="h-4 w-4" />
                Sign in
              </>
            ) : (
              <>
                <UserPlus className="h-4 w-4" />
                Create account
              </>
            )}
          </Button>
        </form>

        <p className="text-center text-sm text-muted-foreground">
          {mode === "signin" ? "Don't have an account?" : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={() => {
              setMode(mode === "signin" ? "signup" : "signin");
              resetMessages();
            }}
            className="font-semibold text-coral hover:underline"
          >
            {mode === "signin" ? "Sign up" : "Sign in"}
          </button>
        </p>
      </DialogContent>
    </Dialog>
  );
}
