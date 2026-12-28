
import { createFileRoute } from "@tanstack/react-router";
import { MotionConfig } from "framer-motion";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { AuthDialog } from "@/components/bgbae/AuthDialog";
import { FeaturesSection } from "@/components/bgbae/FeaturesSection";
import { FooterSection } from "@/components/bgbae/FooterSection";
import { HeroSection } from "@/components/bgbae/HeroSection";
import { HowCreditsWorkSection } from "@/components/bgbae/HowCreditsWorkSection";
import { HowItWorksSection } from "@/components/bgbae/HowItWorksSection";
import { Navbar } from "@/components/bgbae/Navbar";
import { ShowcaseSection } from "@/components/bgbae/ShowcaseSection";
import { WorkspaceSection } from "@/components/bgbae/WorkspaceSection";
import { apiJson, apiUrl } from "@/lib/api-client";
import { useCreditSummary } from "@/lib/use-credit-summary";

type NavbarUser = {
  name: string | null;
  email: string | null;
  image: string | null;
};

/** Shape of the member returned by GET /api/auth/me. */
type ApiUser = {
  id: string;
  name: string;
  email: string;
  avatar: string;
  role: string;
  emailVerified: boolean;
};

function mapApiUser(user: ApiUser): NavbarUser {
  return {
    name: user.name || null,
    email: user.email || null,
    image: user.avatar || null,
  };
}

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "BgBae AI — Backgrounds? Gone. Magic? Done." },
      {
        name: "description",
        content:
          "Remove image backgrounds in one click with BgBae AI. Upload JPG, PNG, or WebP up to 10 MB and download crisp transparent PNGs for online stores and creator workflows.",
      },
      {
        property: "og:title",
        content: "BgBae AI — Backgrounds? Gone. Magic? Done.",
      },
      {
        property: "og:description",
        content:
          "AI background removal in one click with transparent PNG downloads, interactive before and after comparison, and privacy in mind.",
      },
    ],
  }),
  component: BgBaeHomePage,
});

function BgBaeHomePage() {
  const [authOpen, setAuthOpen] = useState(false);

  const [externalFile, setExternalFile] = useState<{
    file: File;
    nonce: number;
  } | null>(null);

  const [user, setUser] = useState<NavbarUser | null>(null);
  const {
    credits,
    status: creditsStatus,
    error: creditsError,
    refreshCredits,
  } = useCreditSummary();

  useEffect(() => {
    const url = new URL(window.location.href);
    const oauthError = url.searchParams.get("oauth_error");
    const oauthResult = url.searchParams.get("oauth");
    if (!oauthError && !oauthResult) return;

    if (oauthResult === "google" || oauthResult === "github") {
      toast.success(`Signed in with ${oauthResult === "google" ? "Google" : "GitHub"}.`);
    } else if (oauthResult === "google_linked" || oauthResult === "github_linked") {
      toast.success(`Connected ${oauthResult.startsWith("google") ? "Google" : "GitHub"} to your BgBae account.`);
    } else if (oauthError) {
      const messages: Record<string, string> = {
        google_cancelled: "Google sign in was cancelled.",
        github_cancelled: "GitHub sign in was cancelled.",
        oauth_invalid_state: "That sign in attempt expired or could not be verified. Please try again.",
        oauth_link_session_expired: "Your session expired. Sign in again before connecting a provider.",
        account_link_required: "That email already has a BgBae account. Sign in to it, then connect the provider from your account menu.",
        github_verified_email_required: "GitHub did not provide a verified email. Verify an email in GitHub or use email and password.",
        oauth_verified_email_required: "Google did not confirm a verified email for this account.",
        oauth_identity_in_use: "That provider account is already connected to another BgBae account.",
        oauth_provider_already_linked: "A different account from this provider is already connected.",
        oauth_not_configured: "Social sign in is not configured yet. Use email and password for now.",
        oauth_provider_unavailable: "The provider could not complete sign in. Please try again.",
        oauth_provider_error: "The provider could not complete sign in. Please try again.",
        oauth_https_required: "Social sign in needs an HTTPS callback URL in production.",
        oauth_invalid_response: "The provider returned an invalid sign in response. Please try again.",
      };
      toast.error(messages[oauthError] ?? "Social sign in could not be completed. Please try again.");
    }

    url.searchParams.delete("oauth");
    url.searchParams.delete("oauth_error");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  useEffect(() => {
    void refreshCredits();
    window.addEventListener("focus", refreshCredits);
    return () => window.removeEventListener("focus", refreshCredits);
  }, [refreshCredits]);

  // Load the signed-in member from the Express API (httpOnly session cookie).
  useEffect(() => {
    let active = true;

    const loadUser = async () => {
      try {
        const data = await apiJson<{ ok: true; user: ApiUser }>("/api/auth/me");

        if (!active) return;
        setUser(mapApiUser(data.user));
      } catch {
        if (!active) return;
        setUser(null);
      }
    };

    void loadUser();

    return () => {
      active = false;
    };
  }, []);

  const scrollToWorkspace = useCallback(() => {
    const element = document.getElementById("workspace");

    if (element) {
      element.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
  }, []);

  const handleQuickFileSelect = useCallback(
    (file: File) => {
      setExternalFile({
        file,
        nonce: Date.now(),
      });

      window.setTimeout(scrollToWorkspace, 80);
    },
    [scrollToWorkspace],
  );

  const handleSignIn = async () => {
    const data = await apiJson<{ ok: true; user: ApiUser }>("/api/auth/me");
    setUser(mapApiUser(data.user));
    await refreshCredits();
  };

  const handleSignOut = async () => {
    try {
      await apiJson("/api/auth/logout", { method: "POST" });

      setUser(null);
      await refreshCredits();
      toast.success("Signed out successfully");
    } catch {
      toast.error("Could not sign out right now. Please try again.");
    }
  };

  const handleLinkProvider = (provider: "google" | "github") => {
    window.location.assign(apiUrl(`/api/auth/${provider}/link`));
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-background text-foreground selection:bg-coral/20 selection:text-foreground">
        <Navbar
          user={user}
          credits={credits}
          creditsStatus={creditsStatus}
          creditsError={creditsError}
          onRetryCredits={() => void refreshCredits()}
          onOpenAuth={() => setAuthOpen(true)}
          onSignOut={handleSignOut}
          onGetStarted={scrollToWorkspace}
          onLinkProvider={handleLinkProvider}
        />

        <main>
          <HeroSection
            onUploadClick={scrollToWorkspace}
            onQuickFileSelect={handleQuickFileSelect}
          />

          <WorkspaceSection externalFile={externalFile} onCreditsChanged={() => void refreshCredits()} />

          <HowCreditsWorkSection
            credits={credits}
            status={creditsStatus}
            error={creditsError}
            onRetry={() => void refreshCredits()}
          />

          <HowItWorksSection />

          <FeaturesSection />

          <ShowcaseSection />

        </main>

        <FooterSection
          onUploadClick={scrollToWorkspace}
          onOpenAuth={() => setAuthOpen(true)}
        />

        <AuthDialog
          open={authOpen}
          onOpenChange={setAuthOpen}
          onSignIn={handleSignIn}
        />
      </div>
    </MotionConfig>
  );
}
