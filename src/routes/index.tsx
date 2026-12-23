import { createFileRoute, useRouter } from "@tanstack/react-router";
import { MotionConfig } from "framer-motion";
import { useCallback, useState } from "react";
import { toast } from "sonner";

import { AuthDialog } from "@/components/bgbae/AuthDialog";
import { FeaturesSection } from "@/components/bgbae/FeaturesSection";
import { FooterSection } from "@/components/bgbae/FooterSection";
import { HeroSection } from "@/components/bgbae/HeroSection";
import { HowItWorksSection } from "@/components/bgbae/HowItWorksSection";
import { Navbar } from "@/components/bgbae/Navbar";
import { PricingSection } from "@/components/bgbae/PricingSection";
import { ShowcaseSection } from "@/components/bgbae/ShowcaseSection";
import { WorkspaceSection } from "@/components/bgbae/WorkspaceSection";
import { lovable } from "@/integrations/lovable-client";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "BgBae AI — Backgrounds? Gone. Magic? Done." },
      {
        name: "description",
        content:
          "Remove image backgrounds in one click with BgBae AI. Upload JPG, PNG, or WebP up to 10 MB and download crisp transparent PNGs for e-commerce and creator workflows.",
      },
      { property: "og:title", content: "BgBae AI — Backgrounds? Gone. Magic? Done." },
      {
        property: "og:description",
        content:
          "One-click AI background removal with transparent PNG downloads, interactive before/after comparison, and privacy-first handling.",
      },
    ],
  }),
  component: BgBaeHomePage,
});

function BgBaeHomePage() {
  const { session } = Route.useRouteContext();
  const router = useRouter();

  const [authOpen, setAuthOpen] = useState(false);
  const [externalFile, setExternalFile] = useState<{ file: File; nonce: number } | null>(null);

  const user = session?.user
    ? {
        name: session.user.name,
        email: session.user.email,
        image: session.user.image,
      }
    : null;

  const scrollToWorkspace = useCallback(() => {
    const el = document.getElementById("workspace");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const handleQuickFileSelect = useCallback(
    (file: File) => {
      setExternalFile({ file, nonce: Date.now() });
      window.setTimeout(scrollToWorkspace, 80);
    },
    [scrollToWorkspace],
  );

  const handleSignIn = async () => {
    const redirect =
      typeof window !== "undefined" ? `${window.location.origin}/` : "/";
    const authApi = lovable.auth as unknown as {
      signIn?: {
        social?: (opts: { provider: string; callbackURL?: string }) => Promise<unknown>;
      };
      signInWithRedirect?: (opts?: { returnTo?: string }) => Promise<unknown>;
    };

    if (typeof authApi.signInWithRedirect === "function") {
      await authApi.signInWithRedirect({ returnTo: redirect });
      return;
    }

    if (typeof authApi.signIn?.social === "function") {
      await authApi.signIn.social({ provider: "google", callbackURL: redirect });
      return;
    }

    if (typeof window !== "undefined") {
      window.location.href = `/api/auth/sign-in?callbackURL=${encodeURIComponent(redirect)}`;
    }
  };

  const handleSignOut = async () => {
    try {
      const authApi = lovable.auth as unknown as {
        signOut?: () => Promise<unknown>;
      };
      if (typeof authApi.signOut === "function") {
        await authApi.signOut();
      }
      await router.invalidate();
      toast.success("Signed out successfully");
    } catch {
      toast.error("Could not sign out right now. Please try again.");
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen bg-background text-foreground selection:bg-coral/20 selection:text-foreground">
        <Navbar
          user={user}
          onOpenAuth={() => setAuthOpen(true)}
          onSignOut={handleSignOut}
          onGetStarted={scrollToWorkspace}
        />

        <main>
          <HeroSection
            onUploadClick={scrollToWorkspace}
            onQuickFileSelect={handleQuickFileSelect}
          />

          <WorkspaceSection externalFile={externalFile} />

          <HowItWorksSection />

          <FeaturesSection />

          <ShowcaseSection />

          <PricingSection onStartFree={scrollToWorkspace} />
        </main>

        <FooterSection
          onUploadClick={scrollToWorkspace}
          onOpenAuth={() => setAuthOpen(true)}
        />

        <AuthDialog open={authOpen} onOpenChange={setAuthOpen} onSignIn={handleSignIn} />
      </div>
    </MotionConfig>
  );
}
