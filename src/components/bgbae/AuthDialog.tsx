
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  LogIn,
  ShieldCheck,
  UserPlus,
  Github,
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
import { apiJson, apiUrl, jsonRequest } from "@/lib/api-client";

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
  const [oauthLoading, setOauthLoading] = useState<"google" | "github" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resetMessages = () => {
    setError(null);
  };

  const startOAuth = (provider: "google" | "github") => {
    resetMessages();
    setOauthLoading(provider);
    window.location.assign(apiUrl(`/api/auth/${provider}/start`));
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
        const result = await apiJson<{ verificationEmailAccepted: boolean }>(
          "/api/auth/register",
          jsonRequest("POST", {
            name: name.trim(),
            email: email.trim(),
            password,
          }),
        );

        await onSignIn();
        onOpenChange(false);
        if (result.verificationEmailAccepted) {
          toast.success("Account created! Resend accepted your verification email request. Check your inbox.");
        } else {
          toast.error(
            "Your account was created, but we couldn't send the verification email. Please try resending it later.",
          );
        }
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

        <div className="mt-4 space-y-2.5">
          <Button
            type="button"
            variant="outline"
            disabled={loading || oauthLoading !== null}
            onClick={() => startOAuth("google")}
            className="h-11 w-full rounded-xl border-border bg-white font-semibold text-foreground hover:bg-muted"
          >
            {oauthLoading === "google" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <GoogleMark />
            )}
            Continue with Google
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={loading || oauthLoading !== null}
            onClick={() => startOAuth("github")}
            className="h-11 w-full rounded-xl border-border bg-white font-semibold text-foreground hover:bg-muted"
          >
            {oauthLoading === "github" ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Github className="h-5 w-5" aria-hidden="true" />
            )}
            Continue with GitHub
          </Button>
        </div>

        <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
          <span className="h-px flex-1 bg-border" />
          OR CONTINUE WITH EMAIL
          <span className="h-px flex-1 bg-border" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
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
            disabled={loading || oauthLoading !== null}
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

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="h-5 w-5">
      <path fill="#FFC107" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5h6.6c3.9-3.6 6.1-8.8 6.1-14.9Z" />
      <path fill="#FF3D00" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.6-5c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4h-6.8v5.2A20 20 0 0 0 24 44Z" />
      <path fill="#4CAF50" d="M12.6 27.8a12 12 0 0 1 0-7.6V15H5.8a20 20 0 0 0 0 18l6.8-5.2Z" />
      <path fill="#1976D2" d="M24 12c3 0 5.6 1 7.7 3l5.8-5.8A19.2 19.2 0 0 0 24 4 20 20 0 0 0 5.8 15l6.8 5.2C14.2 15.6 18.7 12 24 12Z" />
    </svg>
  );
}
