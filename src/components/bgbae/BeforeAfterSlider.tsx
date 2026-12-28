import { motion } from "framer-motion";
import { MoveHorizontal } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

interface BeforeAfterSliderProps {
  beforeSrc: string;
  afterSrc: string;
  beforeAlt?: string;
  afterAlt?: string;
  beforeLabel?: string;
  afterLabel?: string;
  initialPosition?: number;
  autoDemo?: boolean;
  backdropClassName?: string;
  backdropStyle?: React.CSSProperties;
  className?: string;
  aspectClassName?: string;
  showLabels?: boolean;
}

export function BeforeAfterSlider({
  beforeSrc,
  afterSrc,
  beforeAlt = "Original image before background removal",
  afterAlt = "Image with background removed (transparent PNG)",
  beforeLabel = "Original",
  afterLabel = "Transparent PNG",
  initialPosition = 50,
  autoDemo = false,
  backdropClassName = "checkerboard-subtle",
  backdropStyle,
  className = "",
  aspectClassName = "aspect-[4/3]",
  showLabels = true,
}: BeforeAfterSliderProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState(initialPosition);
  const [isDragging, setIsDragging] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);

  const updateFromClientX = useCallback((clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setPosition(Math.max(2, Math.min(98, pct)));
  }, []);

  // Gentle auto-sweep on hero preview until user interacts
  useEffect(() => {
    if (!autoDemo || hasInteracted) return;
    let rafId = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const elapsed = (now - start) / 1000;
      const pct = 50 + Math.sin(elapsed * 0.85) * 28;
      setPosition(pct);
      rafId = requestAnimationFrame(tick);
    };
    const mql = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (mql?.matches) return;
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [autoDemo, hasInteracted]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    setHasInteracted(true);
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    updateFromClientX(e.clientX);
  };

  const handlePointerUp = () => {
    setIsDragging(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setHasInteracted(true);
      setPosition((p) => Math.max(2, p - 5));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setHasInteracted(true);
      setPosition((p) => Math.min(98, p + 5));
    } else if (e.key === "Home") {
      e.preventDefault();
      setHasInteracted(true);
      setPosition(5);
    } else if (e.key === "End") {
      e.preventDefault();
      setHasInteracted(true);
      setPosition(95);
    }
  };

  return (
    <div
      ref={containerRef}
      role="slider"
      tabIndex={0}
      aria-label="Compare the original image with the image after background removal"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(position)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      className={`group relative select-none touch-none overflow-hidden rounded-2xl focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-coral focus-visible:ring-offset-2 cursor-ew-resize ${aspectClassName} ${className}`}
    >
      {/* After (transparent PNG over checkerboard or chosen preview backdrop) */}
      <div
        className={`absolute inset-0 flex items-center justify-center ${backdropClassName}`}
        style={backdropStyle}
      >
        <img
          src={afterSrc}
          alt={afterAlt}
          draggable={false}
          className="h-full w-full object-contain pointer-events-none"
        />
      </div>

      {/* Before (clipped to slider position from the left) */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
      >
        <img
          src={beforeSrc}
          alt={beforeAlt}
          draggable={false}
          className="h-full w-full object-contain bg-[#f8ede7]"
        />
      </div>

      {/* Vertical divider + spring handle */}
      <div
        className="absolute inset-y-0 z-20 pointer-events-none"
        style={{ left: `${position}%` }}
      >
        <div className="h-full w-[2.5px] -translate-x-1/2 bg-white shadow-[0_0_16px_rgba(39,35,35,0.28)]" />
        <motion.div
          animate={{ scale: isDragging ? 1.12 : 1 }}
          transition={{ type: "spring", stiffness: 450, damping: 24 }}
          className="absolute top-1/2 left-0 -translate-x-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full border-2 border-white bg-brand-gradient text-white shadow-[0_10px_28px_rgba(227,82,82,0.42)]"
        >
          <MoveHorizontal className="h-5 w-5" aria-hidden="true" />
        </motion.div>
      </div>

      {/* Floating labels */}
      {showLabels && (
        <>
          <span
            className="pointer-events-none absolute top-3.5 left-3.5 z-10 rounded-full bg-foreground/75 px-3 py-1 text-[11px] font-semibold tracking-wide text-white backdrop-blur-md transition-opacity duration-200"
            style={{ opacity: position < 18 ? 0 : 1 }}
          >
            {beforeLabel}
          </span>
          <span
            className="pointer-events-none absolute top-3.5 right-3.5 z-10 rounded-full bg-white/92 px-3 py-1 text-[11px] font-semibold tracking-wide text-foreground shadow-sm border border-border/80 backdrop-blur-md transition-opacity duration-200"
            style={{ opacity: position > 82 ? 0 : 1 }}
          >
            {afterLabel}
          </span>
        </>
      )}
    </div>
  );
}
