import { motion } from "framer-motion";
import { Download, Sparkles, UploadCloud } from "lucide-react";

import { BGBAE_EASE, BGBAE_SPRING, SectionReveal } from "./motion";

const STEPS = [
  {
    number: "01",
    title: "Upload your image",
    description:
      "Drag & drop, browse from your device, or paste a JPG, JPEG, PNG, or WebP photo up to 10 MB — even straight from your phone.",
    icon: UploadCloud,
    accent: "from-[#E35252] to-[#EC5F4A]",
  },
  {
    number: "02",
    title: "AI removes the background",
    description:
      "Our secure backend routes your image through the AI workflow to isolate subjects, edges, and fine product contours cleanly.",
    icon: Sparkles,
    accent: "from-[#EC5F4A] to-[#FB7B52]",
  },
  {
    number: "03",
    title: "Download your transparent PNG",
    description:
      "Inspect with the interactive comparison slider, test preview colors, and download your crisp transparent PNG with no watermark.",
    icon: Download,
    accent: "from-[#FB7B52] to-[#FC9E42]",
  },
];

export function HowItWorksSection() {
  return (
    <section id="how-it-works" className="relative scroll-mt-20 py-20 sm:py-28 bg-background">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <SectionReveal className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center rounded-full border border-border bg-white px-3.5 py-1 text-xs font-semibold text-coral shadow-xs">
            How it works
          </span>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl lg:text-[2.75rem]">
            Three effortless steps to{" "}
            <span className="text-brand-gradient">clean cutouts</span>
          </h2>
          <p className="mt-3 text-base text-muted-foreground">
            No complex masks, no manual lasso tools, and no bloated desktop editors required.
          </p>
        </SectionReveal>

        <div className="relative mt-14 grid gap-6 lg:grid-cols-3 lg:gap-8">
          {/* Desktop dashed connector */}
          <div
            aria-hidden="true"
            className="pointer-events-none hidden lg:block absolute top-14 left-[18%] right-[18%] border-t-2 border-dashed border-coral/30"
          />

          {STEPS.map((step, index) => (
            <motion.article
              key={step.number}
              initial={{ opacity: 0, y: 26 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: "some" }}
              transition={{ duration: 0.55, delay: index * 0.12, ease: BGBAE_EASE }}
              whileHover={{ y: -6 }}
              className="group relative flex flex-col rounded-3xl border border-border bg-white p-7 sm:p-8 shadow-[0_12px_34px_-22px_rgba(227,82,82,0.28)] transition-shadow hover:shadow-[0_24px_48px_-22px_rgba(227,82,82,0.34)]"
            >
              <div className="flex items-center justify-between">
                <motion.div
                  whileHover={{ rotate: -6, scale: 1.06 }}
                  transition={BGBAE_SPRING}
                  className={`flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br ${step.accent} text-white shadow-[0_14px_26px_-10px_rgba(227,82,82,0.48)]`}
                >
                  <step.icon className="h-6 w-6" aria-hidden="true" />
                </motion.div>
                <span className="font-display text-4xl font-extrabold text-coral/18 select-none">
                  {step.number}
                </span>
              </div>

              <h3 className="mt-6 text-xl font-bold text-foreground">{step.title}</h3>
              <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                {step.description}
              </p>
            </motion.article>
          ))}
        </div>
      </div>
    </section>
  );
}
