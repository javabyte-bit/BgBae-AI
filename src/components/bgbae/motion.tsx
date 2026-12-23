import { motion, useScroll, useTransform, type HTMLMotionProps } from "framer-motion";
import { useRef, type ReactNode } from "react";

export const BGBAE_EASE = [0.22, 1, 0.36, 1] as const;

export const BGBAE_SPRING = {
  type: "spring" as const,
  stiffness: 380,
  damping: 26,
  mass: 0.7,
};

interface WordRevealProps {
  text: string;
  className?: string;
  accentWords?: string[];
  delayOffset?: number;
}

/**
 * Word-by-word masked reveal for hero headlines.
 */
export function WordReveal({
  text,
  className = "",
  accentWords = [],
  delayOffset = 0,
}: WordRevealProps) {
  const words = text.split(" ");
  const accentSet = new Set(accentWords.map((w) => w.toLowerCase()));

  return (
    <span className={`inline-flex flex-wrap gap-x-[0.26em] gap-y-[0.06em] ${className}`}>
      {words.map((word, index) => {
        const clean = word.replace(/[.,!?]/g, "").toLowerCase();
        const isAccent = accentSet.has(clean);
        return (
          <span
            key={`${word}-${index}`}
            className="inline-block overflow-hidden pb-[0.08em] -mb-[0.08em]"
          >
            <motion.span
              className={`inline-block will-change-transform ${
                isAccent ? "text-brand-gradient" : ""
              }`}
              initial={{ y: "110%", opacity: 0 }}
              animate={{ y: "0%", opacity: 1 }}
              transition={{
                duration: 0.62,
                delay: delayOffset + index * 0.085,
                ease: BGBAE_EASE,
              }}
            >
              {word}
            </motion.span>
          </span>
        );
      })}
    </span>
  );
}

interface SectionRevealProps extends HTMLMotionProps<"div"> {
  children: ReactNode;
  delay?: number;
  yOffset?: number;
}

/**
 * Scroll-triggered section entrance using viewport amount="some" so tall blocks always reveal on mobile.
 */
export function SectionReveal({
  children,
  delay = 0,
  yOffset = 24,
  className = "",
  ...rest
}: SectionRevealProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: yOffset }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: "some" }}
      transition={{ duration: 0.58, delay, ease: BGBAE_EASE }}
      className={className}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

interface ParallaxStageProps {
  children: ReactNode;
  distance?: number;
  className?: string;
}

/**
 * Subtle scroll-linked parallax depth container for hero preview and showcase cards.
 */
export function ParallaxStage({ children, distance = 28, className = "" }: ParallaxStageProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start end", "end start"],
  });
  const y = useTransform(scrollYProgress, [0, 1], [distance, -distance]);

  return (
    <div ref={ref} className={className}>
      <motion.div style={{ y }} className="will-change-transform">
        {children}
      </motion.div>
    </div>
  );
}

interface FloatingBadgeProps {
  children: ReactNode;
  className?: string;
  amplitude?: number;
  duration?: number;
  delay?: number;
}

export function FloatingBadge({
  children,
  className = "",
  amplitude = 8,
  duration = 5.2,
  delay = 0,
}: FloatingBadgeProps) {
  return (
    <motion.div
      className={`will-change-transform ${className}`}
      animate={{ y: [-amplitude, amplitude, -amplitude] }}
      transition={{
        duration,
        delay,
        repeat: Infinity,
        ease: "easeInOut",
      }}
    >
      {children}
    </motion.div>
  );
}
