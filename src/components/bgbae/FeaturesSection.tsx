import { motion } from "framer-motion";
import {
  Camera,
  CheckCircle2,
  Layers,
  Lock,
  Palette,
  Sparkles,
  Zap,
} from "lucide-react";

import { BGBAE_EASE, SectionReveal } from "./motion";

const FEATURES = [
  {
    title: "Background removal in one click",
    description:
      "Drop a photo and press once. No brushing, no erasing stray pixels, and zero learning curve for busy teams.",
    icon: Sparkles,
    badge: "Effortless",
    span: "lg:col-span-2",
    visual: "gradient",
  },
  {
    title: "High quality transparent PNG",
    description:
      "True alpha channel exports ready for Canva, Figma, Shopify, and print layouts with no watermark.",
    icon: Layers,
    badge: "True Alpha",
    span: "lg:col-span-1",
    visual: "checker",
  },
  {
    title: "Fast processing",
    description:
      "A streamlined processing pipeline returns crisp cutouts in seconds, with instant cancellation and retries.",
    icon: Zap,
    badge: "Speed",
    span: "lg:col-span-1",
    visual: "plain",
  },
  {
    title: "Online store product photography",
    description:
      "Turn studio shots of sneakers, cosmetics, jewelry, and gadgets into listings ready for marketplaces, with consistent clean backdrops.",
    icon: Camera,
    badge: "Sellers",
    span: "lg:col-span-2",
    visual: "warm",
  },
  {
    title: "A workflow for creators",
    description:
      "Clipboard paste (Ctrl+V), interactive before and after slider, a view showing both images together, and background color previews built right in.",
    icon: Palette,
    badge: "Creators",
    span: "lg:col-span-2",
    visual: "plain",
  },
  {
    title: "Secure image handling",
    description:
      "API keys stay on the server, uploads are verified by file signatures, temporary files are removed automatically, and failed jobs never use credits.",
    icon: Lock,
    badge: "Privacy first",
    span: "lg:col-span-1",
    visual: "dark",
  },
];

export function FeaturesSection() {
  return (
    <section
      id="features"
      className="relative scroll-mt-20 py-20 sm:py-28 bg-white border-t border-border/80"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionReveal className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="max-w-2xl">
            <span className="inline-flex items-center rounded-full border border-border bg-muted px-3.5 py-1 text-xs font-semibold text-coral">
              Features
            </span>
            <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl lg:text-[2.75rem]">
              Built like a creative studio,{" "}
              <span className="text-brand-gradient">powered like a SaaS</span>
            </h2>
          </div>
          <p className="max-w-md text-sm sm:text-base text-muted-foreground">
            Every detail is engineered around speed, clean edges, and honest security — without
            bloated tools you never touch.
          </p>
        </SectionReveal>

        <div className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature, index) => {
            const isDark = feature.visual === "dark";
            const isGradient = feature.visual === "gradient";
            const isWarm = feature.visual === "warm";
            const isChecker = feature.visual === "checker";

            return (
              <motion.article
                key={feature.title}
                initial={{ opacity: 0, y: 24 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: "some" }}
                transition={{ duration: 0.52, delay: index * 0.06, ease: BGBAE_EASE }}
                whileHover={{ y: -4 }}
                className={`group relative overflow-hidden rounded-3xl border p-7 transition-shadow ${feature.span} ${
                  isDark
                    ? "border-foreground/15 bg-foreground text-white shadow-lg"
                    : isGradient
                      ? "border-coral/25 bg-gradient-to-br from-[#FFF2ED] via-white to-[#FFFAF7] shadow-[0_14px_34px_-22px_rgba(227,82,82,0.35)]"
                      : isWarm
                        ? "border-border bg-[#FFF7F3] shadow-[0_12px_30px_-22px_rgba(227,82,82,0.22)]"
                        : isChecker
                          ? "border-border checkerboard-subtle"
                          : "border-border bg-white shadow-[0_10px_28px_-22px_rgba(39,35,35,0.18)]"
                }`}
              >
                <div className="relative z-10 flex h-full flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`flex h-12 w-12 items-center justify-center rounded-2xl transition-transform duration-300 group-hover:scale-105 ${
                          isDark
                            ? "bg-white/12 text-tangerine"
                            : "bg-brand-gradient text-white shadow-[0_10px_20px_-8px_rgba(227,82,82,0.45)]"
                        }`}
                      >
                        <feature.icon className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <span
                        className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                          isDark
                            ? "bg-white/10 text-white/85"
                            : "bg-white border border-border text-foreground/80"
                        }`}
                      >
                        {feature.badge}
                      </span>
                    </div>

                    <h3
                      className={`mt-5 text-xl font-bold ${
                        isDark ? "text-white" : "text-foreground"
                      }`}
                    >
                      {feature.title}
                    </h3>
                    <p
                      className={`mt-2 text-sm leading-relaxed max-w-lg ${
                        isDark ? "text-white/75" : "text-muted-foreground"
                      }`}
                    >
                      {feature.description}
                    </p>
                  </div>

                  {isGradient && (
                    <div className="mt-6 flex flex-wrap gap-2 text-xs font-medium text-foreground/80">
                      {["Drag & Drop", "Mobile Friendly", "Instant Retry"].map((chip) => (
                        <span
                          key={chip}
                          className="inline-flex items-center gap-1 rounded-full border border-border bg-white px-3 py-1"
                        >
                          <CheckCircle2 className="h-3 w-3 text-coral" />
                          {chip}
                        </span>
                      ))}
                    </div>
                  )}

                  {isWarm && (
                    <div className="mt-6 flex flex-wrap gap-2 text-xs font-medium text-foreground/80">
                      {["Shopify", "Amazon", "Instagram Shop", "Catalogs"].map((chip) => (
                        <span
                          key={chip}
                          className="rounded-full border border-coral/20 bg-white px-3 py-1"
                        >
                          {chip}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </motion.article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
