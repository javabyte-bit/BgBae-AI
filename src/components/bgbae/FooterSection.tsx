import { motion } from "framer-motion";
import { ArrowUp, ShieldCheck, Sparkles, UploadCloud } from "lucide-react";

import { Button } from "@/components/ui/button";
import { BGBAE_SPRING, SectionReveal } from "./motion";

interface FooterSectionProps {
  onUploadClick: () => void;
  onOpenAuth: () => void;
}

export function FooterSection({ onUploadClick, onOpenAuth }: FooterSectionProps) {
  return (
    <footer className="bg-background">
      {/* Final CTA Banner */}
      <div className="mx-auto max-w-7xl px-4 pt-20 pb-16 sm:px-6 lg:px-8">
        <SectionReveal>
          <div className="relative overflow-hidden rounded-[36px] bg-brand-gradient px-6 py-14 sm:px-12 sm:py-20 text-center text-white shadow-[0_28px_60px_-24px_rgba(227,82,82,0.55)]">
            {/* Soft radial highlight blobs */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-white/18 blur-2xl"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -bottom-24 -left-24 h-72 w-72 rounded-full bg-[#272323]/12 blur-2xl"
            />

            <div className="relative z-10 mx-auto max-w-2xl">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/18 px-4 py-1.5 text-xs font-semibold text-white backdrop-blur-sm">
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                One click · Zero watermarks
              </span>
              <h2 className="mt-5 text-3xl font-extrabold tracking-tight sm:text-5xl leading-[1.08]">
                Ready to say bye to boring backgrounds?
              </h2>
              <p className="mt-4 text-base text-white/90 sm:text-lg">
                Start removing backgrounds cleanly for product listings, social posts, and creator
                thumbnails right inside BgBae AI.
              </p>

              <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <motion.div whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.96 }} transition={BGBAE_SPRING}>
                  <Button
                    type="button"
                    onClick={onUploadClick}
                    className="h-13 rounded-2xl bg-white px-7 text-sm sm:text-base font-bold text-coral shadow-lg hover:bg-[#FFFAF7]"
                  >
                    <UploadCloud className="h-5 w-5" aria-hidden="true" />
                    Try the workspace
                  </Button>
                </motion.div>
                <motion.div whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} transition={BGBAE_SPRING}>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onOpenAuth}
                    className="h-13 rounded-2xl border-white/40 bg-white/12 px-7 text-sm sm:text-base font-semibold text-white backdrop-blur-sm hover:bg-white/22 hover:text-white"
                  >
                    Sign in for free credits
                  </Button>
                </motion.div>
              </div>
            </div>
          </div>
        </SectionReveal>
      </div>

      {/* Footer columns */}
      <div className="border-t border-border bg-white">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="grid gap-10 md:grid-cols-12">
            {/* Brand column with user's official attached full logo */}
            <div className="md:col-span-5">
              <a href="#top" aria-label="BgBae AI Home" className="inline-block">
                <img
                  src="/bgbae-logo.jpg"
                  alt="BgBae AI — Remove Backgrounds in One Click"
                  className="h-14 sm:h-16 w-auto object-contain mix-blend-multiply"
                />
              </a>
              <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted-foreground">
                A fast, privacy-first AI background removal studio crafted for e-commerce brands,
                designers, and content creators.
              </p>
              <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-border bg-muted/60 px-3.5 py-1.5 text-xs font-medium text-foreground">
                <ShieldCheck className="h-3.5 w-3.5 text-coral" />
                Zero permanent image storage by default
              </div>
            </div>

            <div className="md:col-span-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Product</h3>
              <ul className="mt-4 space-y-2.5 text-sm text-muted-foreground">
                <li>
                  <a href="#workspace" className="hover:text-coral transition-colors">
                    Workspace
                  </a>
                </li>
                <li>
                  <a href="#features" className="hover:text-coral transition-colors">
                    Features
                  </a>
                </li>
                <li>
                  <a href="#how-it-works" className="hover:text-coral transition-colors">
                    How it works
                  </a>
                </li>
                <li>
                  <a href="#showcase" className="hover:text-coral transition-colors">
                    Showcase
                  </a>
                </li>
              </ul>
            </div>

            <div className="md:col-span-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">Plans</h3>
              <ul className="mt-4 space-y-2.5 text-sm text-muted-foreground">
                <li>
                  <a href="#pricing" className="hover:text-coral transition-colors">
                    Free daily tier
                  </a>
                </li>
                <li>
                  <a href="#pricing" className="hover:text-coral transition-colors">
                    Pro subscription
                  </a>
                </li>
                <li>
                  <a href="#pricing" className="hover:text-coral transition-colors">
                    Business
                  </a>
                </li>
                <li>
                  <a href="#pricing" className="hover:text-coral transition-colors">
                    Credit packs
                  </a>
                </li>
              </ul>
            </div>

            <div className="md:col-span-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
                Architecture
              </h3>
              <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
                React + TanStack Start frontend communicating securely with a server-side n8n / AI
                API endpoint. Protected by Supabase Auth, Drizzle migrations, and Row Level
                Security.
              </p>
            </div>
          </div>

          <div className="mt-10 flex flex-col items-center justify-between gap-4 border-t border-border pt-6 text-xs text-muted-foreground sm:flex-row">
            <p>© {new Date().getFullYear()} BgBae AI. All rights reserved.</p>
            <a
              href="#top"
              className="inline-flex items-center gap-1.5 font-semibold text-foreground hover:text-coral transition-colors"
            >
              Back to top
              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
