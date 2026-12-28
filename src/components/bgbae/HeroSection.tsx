import { motion } from "framer-motion";
import {
  ArrowDown,
  CheckCircle2,
  FileImage,
  Layers,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  Zap,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { BeforeAfterSlider } from "./BeforeAfterSlider";
import { BGBAE_EASE, BGBAE_SPRING, FloatingBadge, ParallaxStage, WordReveal } from "./motion";

interface HeroSectionProps {
  onUploadClick: () => void;
  onQuickFileSelect: (file: File) => void;
}

export function HeroSection({ onUploadClick, onQuickFileSelect }: HeroSectionProps) {
  return (
    <section
      id="top"
      className="relative overflow-x-clip bg-warm-mesh pt-10 pb-16 sm:pt-14 sm:pb-24 lg:pt-18 lg:pb-28"
    >
      {/* Subtle decorative dot texture & ambient coral halos */}
      <div className="pointer-events-none absolute inset-0 bg-dot-grid opacity-35 [mask-image:radial-gradient(ellipse_65%_55%_at_50%_30%,#000_25%,transparent_100%)]" />
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -left-24 h-72 w-72 rounded-full bg-tangerine/20 blur-3xl"
        animate={{ scale: [1, 1.12, 1], opacity: [0.55, 0.8, 0.55] }}
        transition={{ duration: 8, repeat: Infinity, ease: "easeInOut" }}
      />
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute top-10 -right-28 h-80 w-80 rounded-full bg-coral/18 blur-3xl"
        animate={{ scale: [1.08, 0.96, 1.08], opacity: [0.5, 0.78, 0.5] }}
        transition={{ duration: 9, repeat: Infinity, ease: "easeInOut" }}
      />

      <div className="relative mx-auto grid max-w-7xl items-center gap-12 px-4 sm:px-6 lg:grid-cols-12 lg:gap-10 lg:px-8">
        {/* Left copy & CTA */}
        <div className="lg:col-span-6 text-center lg:text-left">
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.45, ease: BGBAE_EASE }}
            className="inline-flex items-center gap-2 rounded-full border border-border bg-white/90 px-4 py-1.5 text-xs font-semibold text-foreground shadow-[0_6px_20px_-10px_rgba(227,82,82,0.3)] backdrop-blur-sm"
          >
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-gradient text-white">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
            </span>
            AI background removal in one click for creators &amp; brands
          </motion.div>

          <h1 className="mt-6 text-[2.55rem] leading-[1.06] font-extrabold tracking-tight text-foreground sm:text-6xl lg:text-[4.15rem]">
            <WordReveal
              text="Backgrounds? Gone."
              accentWords={["Gone."]}
              delayOffset={0.08}
            />
            <span className="block mt-1">
              <WordReveal
                text="Magic? Done."
                accentWords={["Magic?"]}
                delayOffset={0.32}
              />
            </span>
          </h1>

          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.58, ease: BGBAE_EASE }}
            className="mx-auto mt-6 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg lg:mx-0"
          >
            Drop in any product photo, portrait, or creator shot and get a crisp transparent PNG with
            clean edges in seconds — built for online store catalogs, thumbnails, and social
            campaigns.
          </motion.p>

          {/* Primary CTAs */}
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.72, ease: BGBAE_EASE }}
            className="mt-8 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-center lg:justify-start"
          >
            <motion.label
              whileHover={{ scale: 1.03, y: -1 }}
              whileTap={{ scale: 0.97 }}
              transition={BGBAE_SPRING}
              className="group relative inline-flex h-14 cursor-pointer items-center justify-center gap-2.5 overflow-hidden rounded-2xl bg-brand-gradient px-7 text-base font-semibold text-white shadow-[0_18px_36px_-14px_rgba(227,82,82,0.58)] focus-within:ring-2 focus-within:ring-coral focus-within:ring-offset-2"
            >
              <span className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/25 to-transparent transition-transform duration-700 group-hover:translate-x-full" />
              <UploadCloud className="h-5 w-5" aria-hidden="true" />
              <span>Upload image</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                className="sr-only"
                aria-label="Upload an image to remove its background"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    onQuickFileSelect(file);
                    e.target.value = "";
                  }
                }}
              />
            </motion.label>

            <motion.div whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }} transition={BGBAE_SPRING}>
              <Button
                type="button"
                variant="outline"
                onClick={onUploadClick}
                className="h-14 w-full rounded-2xl border-border bg-white/90 px-6 text-base font-semibold text-foreground shadow-xs hover:bg-muted sm:w-auto"
              >
                Open workspace
                <ArrowDown className="h-4 w-4 text-coral" aria-hidden="true" />
              </Button>
            </motion.div>
          </motion.div>

          {/* Trust meta */}
          <motion.ul
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.55, delay: 0.88 }}
            className="mt-7 flex flex-wrap items-center justify-center gap-x-5 gap-y-2.5 text-xs font-medium text-muted-foreground lg:justify-start"
          >
            <li className="inline-flex items-center gap-1.5">
              <FileImage className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
              JPG, JPEG, PNG &amp; WebP (up to 10 MB)
            </li>
            <li className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
              No permanent storage by default
            </li>
            <li className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
              Zero credits used on failures
            </li>
          </motion.ul>
        </div>

        {/* Right product preview stage */}
        <div className="lg:col-span-6">
          <ParallaxStage distance={20} className="relative mx-auto max-w-[540px]">
            <motion.div
              initial={{ opacity: 0, scale: 0.94, clipPath: "inset(6% 6% 6% 6% round 28px)" }}
              animate={{ opacity: 1, scale: 1, clipPath: "inset(0% 0% 0% 0% round 28px)" }}
              transition={{ duration: 0.78, delay: 0.25, ease: BGBAE_EASE }}
              className="relative rounded-[28px] border border-border bg-white p-3 shadow-[0_28px_60px_-24px_rgba(227,82,82,0.34)]"
            >
              {/* Tiny browser-like header strip */}
              <div className="mb-2.5 flex items-center justify-between px-2 pt-0.5">
                <div className="flex items-center gap-1.5" aria-hidden="true">
                  <span className="h-2.5 w-2.5 rounded-full bg-coral/70" />
                  <span className="h-2.5 w-2.5 rounded-full bg-sunset/70" />
                  <span className="h-2.5 w-2.5 rounded-full bg-tangerine/80" />
                </div>
                <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-semibold text-foreground/80">
                  <Sparkles className="h-3 w-3 text-coral" aria-hidden="true" />
                  Sample preview · drag slider
                </span>
              </div>

              <BeforeAfterSlider
                beforeSrc="/showcase/sneaker-before.png"
                afterSrc="/showcase/sneaker-after.png"
                beforeAlt="Coral running sneaker on studio coral backdrop"
                afterAlt="Coral running sneaker cleanly cut out with transparent background"
                beforeLabel="Original"
                afterLabel="PNG Cutout"
                autoDemo
                aspectClassName="aspect-[4/3]"
                className="border border-border/70"
              />

              {/* Subtle bottom stat bar */}
              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 px-2 pb-1 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                  <Layers className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                  True alpha channel transparency
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2.5 py-0.5 font-semibold text-success">
                  Ready to export PNG
                </span>
              </div>
            </motion.div>

            {/* Floating UI accent chips */}
            <FloatingBadge
              amplitude={7}
              duration={4.8}
              className="hidden sm:flex absolute -top-5 -left-6 z-20 items-center gap-2 rounded-2xl border border-border bg-white px-3.5 py-2.5 shadow-[0_14px_30px_-14px_rgba(39,35,35,0.22)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-muted text-coral">
                <Zap className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="text-left leading-tight">
                <p className="text-[11px] font-bold text-foreground">Crisp edges</p>
                <p className="text-[10px] text-muted-foreground">Ready for online stores</p>
              </div>
            </FloatingBadge>

            <FloatingBadge
              amplitude={9}
              duration={5.6}
              delay={0.6}
              className="hidden sm:flex absolute -bottom-5 -right-5 z-20 items-center gap-2 rounded-2xl border border-border bg-white px-3.5 py-2.5 shadow-[0_14px_30px_-14px_rgba(39,35,35,0.22)]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-gradient text-white">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="text-left leading-tight">
                <p className="text-[11px] font-bold text-foreground">Transparent PNG</p>
                <p className="text-[10px] text-muted-foreground">No watermark</p>
              </div>
            </FloatingBadge>
          </ParallaxStage>
        </div>
      </div>
    </section>
  );
}
