import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Link2, Menu, Sparkles, UserRound, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { CreditSnapshot } from "@/lib/credit-data";
import type { CreditSummaryState } from "@/lib/use-credit-summary";
import { CreditPopover } from "./CreditPopover";
import { BGBAE_EASE, BGBAE_SPRING } from "./motion";

interface NavUser {
  name?: string | null | undefined;
  email?: string | null | undefined;
  image?: string | null | undefined;
}

interface NavbarProps {
  user: NavUser | null;
  credits: CreditSnapshot | null;
  creditsStatus: CreditSummaryState["status"];
  creditsError: string | null;
  onRetryCredits: () => void;
  onOpenAuth: () => void;
  onSignOut: () => void;
  onGetStarted: () => void;
  onLinkProvider: (provider: "google" | "github") => void;
}

const NAV_LINKS = [
  { label: "Features", href: "#features" },
  { label: "How it works", href: "#how-it-works" },
  { label: "Showcase", href: "#showcase" },
  { label: "Free credits", href: "#how-credits-work" },
];

export function Navbar({ user, credits, creditsStatus, creditsError, onRetryCredits, onOpenAuth, onSignOut, onGetStarted, onLinkProvider }: NavbarProps) {
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 18);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      className={`sticky top-0 z-50 transition-all duration-300 ${
        scrolled
          ? "border-b border-border/80 bg-background/88 backdrop-blur-xl shadow-[0_6px_28px_-18px_rgba(227,82,82,0.28)]"
          : "border-b border-transparent bg-background/70 backdrop-blur-md"
      }`}
    >
      <div className="mx-auto flex h-18 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Official BgBae AI transparent logo */}
        <a
          href="#top"
          className="flex items-center gap-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-coral rounded-lg"
          aria-label="BgBae AI Home"
        >
          <img
            src="/auth-logo-512.png"
            alt="BgBae AI"
            className="h-9 sm:h-10 w-auto object-contain"
          />
        </a>

        {/* Desktop links */}
        <nav aria-label="Primary" className="hidden md:flex items-center gap-1">
          {NAV_LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              className="rounded-full px-4 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-coral"
            >
              {link.label}
            </a>
          ))}
        </nav>

        {/* Desktop CTAs */}
        <div className="hidden md:flex items-center gap-2.5">
          <CreditPopover
            credits={credits}
            status={creditsStatus}
            error={creditsError}
            onRetry={onRetryCredits}
            onOpenAuth={onOpenAuth}
          />
          {user ? (
            <div className="relative flex items-center gap-2 rounded-full border border-border bg-white pl-1.5 pr-3 py-1 shadow-xs">
              {user.image ? (
                <img
                  src={user.image}
                  alt={user.name ?? "Account"}
                  className="h-7 w-7 rounded-full object-cover"
                />
              ) : (
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-coral">
                  <UserRound className="h-4 w-4" aria-hidden="true" />
                </span>
              )}
              <span className="max-w-[120px] truncate text-xs font-semibold text-foreground">
                {user.name ?? user.email ?? "Account"}
              </span>
              <button
                type="button"
                aria-expanded={linkOpen}
                onClick={() => setLinkOpen((value) => !value)}
                className="ml-1 inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-coral transition-colors cursor-pointer"
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                Connect
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="ml-1 text-xs font-medium text-muted-foreground hover:text-coral transition-colors cursor-pointer"
              >
                Sign out
              </button>
              {linkOpen && (
                <div className="absolute right-0 top-full z-20 mt-2 w-44 rounded-xl border border-border bg-white p-1.5 shadow-lg">
                  <button
                    type="button"
                    onClick={() => onLinkProvider("google")}
                    className="w-full rounded-lg px-3 py-2 text-left text-sm text-foreground hover:bg-muted"
                  >
                    Connect Google
                  </button>
                  <button
                    type="button"
                    onClick={() => onLinkProvider("github")}
                    className="w-full rounded-lg px-3 py-2 text-left text-sm text-foreground hover:bg-muted"
                  >
                    Connect GitHub
                  </button>
                </div>
              )}
            </div>
          ) : (
            <Button
              type="button"
              variant="ghost"
              onClick={onOpenAuth}
              className="rounded-full px-4 text-sm font-semibold text-foreground hover:bg-muted"
            >
              Sign in
            </Button>
          )}

          <motion.div whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} transition={BGBAE_SPRING}>
            <Button
              type="button"
              onClick={onGetStarted}
              className="rounded-full bg-brand-gradient px-5 h-10 text-sm font-semibold text-white shadow-[0_10px_24px_-10px_rgba(227,82,82,0.55)] hover:opacity-95 border-0"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Get started
            </Button>
          </motion.div>
        </div>

        {/* Mobile menu button */}
        <button
          type="button"
          onClick={() => setMobileOpen((o) => !o)}
          aria-expanded={mobileOpen}
          aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
          className="inline-flex md:hidden h-10 w-10 items-center justify-center rounded-full border border-border bg-white text-foreground shadow-xs cursor-pointer"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {/* Mobile slide-down drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.28, ease: BGBAE_EASE }}
            className="overflow-hidden border-b border-border bg-white/98 backdrop-blur-xl md:hidden"
          >
            <nav aria-label="Mobile" className="flex flex-col gap-1 px-4 pt-2 pb-5">
              {NAV_LINKS.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  onClick={() => setMobileOpen(false)}
                  className="rounded-xl px-4 py-3 text-base font-medium text-foreground hover:bg-muted transition-colors"
                >
                  {link.label}
                </a>
              ))}
              <div className="mt-2">
                <CreditPopover
                  credits={credits}
                  status={creditsStatus}
                  error={creditsError}
                  onRetry={onRetryCredits}
                  onOpenAuth={onOpenAuth}
                />
              </div>
              <div className="mt-3 flex flex-col gap-2.5 border-t border-border pt-4">
                {user ? (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => onLinkProvider("google")}
                        className="h-10 rounded-xl text-xs font-semibold"
                      >
                        Connect Google
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => onLinkProvider("github")}
                        className="h-10 rounded-xl text-xs font-semibold"
                      >
                        Connect GitHub
                      </Button>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setMobileOpen(false);
                        onSignOut();
                      }}
                      className="h-11 w-full rounded-xl font-semibold"
                    >
                      Sign out ({user.name ?? user.email ?? "Account"})
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setMobileOpen(false);
                      onOpenAuth();
                    }}
                    className="h-11 w-full rounded-xl font-semibold"
                  >
                    Sign in
                  </Button>
                )}
                <Button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onGetStarted();
                  }}
                  className="h-12 w-full rounded-xl bg-brand-gradient font-semibold text-white shadow-sm border-0"
                >
                  Get started free
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </nav>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}
