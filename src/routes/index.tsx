
import { createFileRoute } from "@tanstack/react-router";
import { MotionConfig } from "framer-motion";
import { useCallback, useEffect, useState } from "react";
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
import { apiJson } from "@/lib/api-client";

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
          "Remove image backgrounds in one click with BgBae AI. Upload JPG, PNG, or WebP up to 10 MB and download crisp transparent PNGs for e-commerce and creator workflows.",
      },
      {
        property: "og:title",
        content: "BgBae AI — Backgrounds? Gone. Magic? Done.",
      },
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
  const [authOpen, setAuthOpen] = useState(false);

  const [externalFile, setExternalFile] = useState<{
    file: File;
    nonce: number;
  } | null>(null);

  const [user, setUser] = useState<NavbarUser | null>(null);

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
  };

  const handleSignOut = async () => {
    try {
      await apiJson("/api/auth/logout", { method: "POST" });

      setUser(null);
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

        <AuthDialog
          open={authOpen}
          onOpenChange={setAuthOpen}
          onSignIn={handleSignIn}
        />
      </div>
    </MotionConfig>
  );
}
