import { AnimatePresence, motion } from "framer-motion";
import { Droplets, Headphones, Sparkles } from "lucide-react";
import { useState } from "react";

import { BeforeAfterSlider } from "./BeforeAfterSlider";
import { BGBAE_EASE, SectionReveal } from "./motion";

interface ShowcaseItem {
  id: string;
  label: string;
  category: string;
  headline: string;
  summary: string;
  beforeSrc: string;
  afterSrc: string;
  icon: typeof Sparkles;
  stats: string[];
}

const SHOWCASE_ITEMS: ShowcaseItem[] = [
  {
    id: "sneakers",
    label: "Sneakers",
    category: "E-commerce Footwear",
    headline: "Crisp soles, laces & textured suede",
    summary:
      "Separate footwear from busy warm studio backdrops so every colorway slots straight into clean product grids and ad banners.",
    beforeSrc: "/showcase/sneaker-before.png",
    afterSrc: "/showcase/sneaker-after.png",
    icon: Sparkles,
    stats: ["Pixel-aligned edges", "Zero white halo", "Transparent PNG"],
  },
  {
    id: "skincare",
    label: "Skincare",
    category: "Beauty & Cosmetics",
    headline: "Clean amber glass & matte labels",
    summary:
      "Keep subtle bottle contours and dropper silhouettes razor-sharp for launch pages, comparison graphics, and retail mockups.",
    beforeSrc: "/showcase/serum-before.png",
    afterSrc: "/showcase/serum-after.png",
    icon: Droplets,
    stats: ["Sharp bottle neck", "Accurate colors", "Catalog ready"],
  },
  {
    id: "audio",
    label: "Headphones",
    category: "Creator Tech & Gear",
    headline: "Clean inner loops & metallic highlights",
    summary:
      "Even tricky enclosed areas like headphone arches cut out cleanly, giving YouTube thumbnails and tech decks instant polish.",
    beforeSrc: "/showcase/headphones-before.png",
    afterSrc: "/showcase/headphones-after.png",
    icon: Headphones,
    stats: ["Inner-loop cutout", "Rose-gold sheen intact", "No watermark"],
  },
];

const PREVIEW_BACKDROPS = [
  { id: "checker", label: "Transparent", className: "checkerboard-subtle" },
  { id: "white", label: "White", className: "bg-white" },
  { id: "peach", label: "Soft Coral", className: "bg-[#FFF2ED]" },
  { id: "dark", label: "Charcoal", className: "bg-[#272323]" },
];

export function ShowcaseSection() {
  const [activeId, setActiveId] = useState<string>(SHOWCASE_ITEMS[0]!.id);
  const [backdrop, setBackdrop] = useState(PREVIEW_BACKDROPS[0]!);

  const activeItem = SHOWCASE_ITEMS.find((item) => item.id === activeId) ?? SHOWCASE_ITEMS[0]!;

  return (
    <section id="showcase" className="relative scroll-mt-20 py-20 sm:py-28 bg-background">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionReveal className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-white px-3.5 py-1 text-xs font-semibold text-coral shadow-xs">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Before &amp; After Showcase
          </span>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl lg:text-[2.75rem]">
            See the difference in{" "}
            <span className="text-brand-gradient">every pixel</span>
          </h2>
          <p className="mt-3 text-base text-muted-foreground">
            Drag the slider or use arrow keys to compare each sample original against its
            transparent-background PNG cutout.
          </p>
        </SectionReveal>

        {/* Category tabs */}
        <div className="mt-9 flex flex-wrap justify-center gap-2">
          {SHOWCASE_ITEMS.map((item) => {
            const isActive = item.id === activeItem.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveId(item.id)}
                className={`relative inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
                  isActive
                    ? "text-white"
                    : "border border-border bg-white text-foreground hover:bg-muted"
                }`}
              >
                {isActive && (
                  <motion.span
                    layoutId="showcase-active-pill"
                    transition={{ type: "spring", stiffness: 420, damping: 32 }}
                    className="absolute inset-0 rounded-full bg-brand-gradient shadow-[0_10px_22px_-10px_rgba(227,82,82,0.55)]"
                  />
                )}
                <item.icon className="relative z-10 h-4 w-4" aria-hidden="true" />
                <span className="relative z-10">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Comparison stage */}
        <SectionReveal delay={0.1} className="mt-10">
          <div className="grid items-center gap-8 rounded-[32px] border border-border bg-white p-5 sm:p-8 shadow-[0_24px_60px_-28px_rgba(227,82,82,0.28)] lg:grid-cols-12">
            <div className="lg:col-span-7">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeItem.id}
                  initial={{ opacity: 0, clipPath: "inset(4% 4% 4% 4% round 20px)" }}
                  animate={{ opacity: 1, clipPath: "inset(0% 0% 0% 0% round 20px)" }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.42, ease: BGBAE_EASE }}
                >
                  <BeforeAfterSlider
                    beforeSrc={activeItem.beforeSrc}
                    afterSrc={activeItem.afterSrc}
                    beforeAlt={`${activeItem.label} on studio backdrop`}
                    afterAlt={`${activeItem.label} transparent PNG cutout`}
                    beforeLabel="Original"
                    afterLabel="Transparent PNG"
                    backdropClassName={backdrop.className}
                    aspectClassName="aspect-[4/3]"
                    className="border border-border"
                  />
                </motion.div>
              </AnimatePresence>
            </div>

            <div className="lg:col-span-5 space-y-6">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeItem.id}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -12 }}
                  transition={{ duration: 0.3, ease: BGBAE_EASE }}
                >
                  <span className="text-xs font-bold uppercase tracking-wider text-coral">
                    {activeItem.category}
                  </span>
                  <h3 className="mt-2 text-2xl sm:text-3xl font-extrabold text-foreground">
                    {activeItem.headline}
                  </h3>
                  <p className="mt-3 text-sm sm:text-base leading-relaxed text-muted-foreground">
                    {activeItem.summary}
                  </p>
                  <div className="mt-5 flex flex-wrap gap-2">
                    {activeItem.stats.map((stat) => (
                      <span
                        key={stat}
                        className="rounded-full border border-border bg-muted px-3 py-1 text-xs font-semibold text-foreground"
                      >
                        {stat}
                      </span>
                    ))}
                  </div>
                </motion.div>
              </AnimatePresence>

              {/* Preview backdrop switcher */}
              <div className="border-t border-border pt-5">
                <p className="text-xs font-semibold text-muted-foreground">
                  Test cutout on any background:
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {PREVIEW_BACKDROPS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setBackdrop(b)}
                      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                        backdrop.id === b.id
                          ? "border-coral bg-muted text-foreground"
                          : "border-border bg-white text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span
                        className={`h-3.5 w-3.5 rounded-full border border-border ${b.className}`}
                        aria-hidden="true"
                      />
                      {b.label}
                    </button>
                  ))}
                </div>
                <p className="mt-3 text-[11px] text-muted-foreground">
                  Sample gallery assets pre-rendered for comparison preview. Upload your own image
                  above to run live background removal through the backend API.
                </p>
              </div>
            </div>
          </div>
        </SectionReveal>
      </div>
    </section>
  );
}
