import { motion } from "framer-motion";
import {
  CheckCircle2,
  Download,
  ImagePlus,
  Loader2,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import {
  drawCompositeToCanvas,
  loadHtmlImage,
  preloadCompositeImages,
  renderClientCompositeBlob,
  type AdjustedSubjectCache,
} from "@/lib/client-composite";
import {
  BACKGROUND_COLOR_PRESETS,
  DEFAULT_BACKGROUND_COLOR,
  DEFAULT_COMPOSITE_TRANSFORM,
  formatBytes,
  normalizeHexColor,
  sanitizeCompositeFilename,
  validateImageFileMeta,
  type CompositeBackgroundMode,
  type CompositeOutputFormat,
  type CompositeTransform,
} from "@/lib/image-validation";
import { BeforeAfterSlider } from "./BeforeAfterSlider";
import { BGBAE_EASE, BGBAE_SPRING } from "./motion";

type EditorViewMode = "composite" | "compare" | "subject" | "background";

// Preview render size. Small enough that each paint finishes well within a frame
// (keeping drags smooth); the export path still re-renders at full resolution.
const PREVIEW_MAX_DIMENSION = 1400;

// Fixed JPEG encode quality for the JPEG download.
const JPEG_QUALITY = 92;

// requestAnimationFrame wrappers with a timer fallback for environments (jsdom)
// where rAF is unavailable.
const scheduleFrame = (cb: () => void): number =>
  typeof window.requestAnimationFrame === "function"
    ? window.requestAnimationFrame(cb)
    : (window.setTimeout(cb, 16) as unknown as number);

const cancelFrame = (id: number): void => {
  if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(id);
  else window.clearTimeout(id);
};

function formatSigned(value: number, suffix = ""): string {
  return value > 0 ? `+${value}${suffix}` : `${value}${suffix}`;
}

export interface ReplaceCompositeResult {
  compositeDataUrl: string;
  subjectPngDataUrl: string;
  width: number;
  height: number;
  mimeType: string;
  outputFormat: CompositeOutputFormat;
  downloadName: string;
  processingMs: number;
  compositeMs: number;
  provider: string;
  compositingEngine: string;
}

interface ReplaceBackgroundEditorProps {
  result: ReplaceCompositeResult;
  originalSubjectUrl: string;
  subjectFilename: string;
  backgroundUrl: string;
  onResetAll: () => void;
}

interface LatestEditorState {
  hasLocalEdits: boolean;
  transform: CompositeTransform;
  backgroundMode: CompositeBackgroundMode;
  backgroundColor: string;
  customBackgroundUrl: string | null;
  activeBackgroundUrl: string;
}

export function ReplaceBackgroundEditor({
  result,
  originalSubjectUrl,
  subjectFilename,
  backgroundUrl,
  onResetAll,
}: ReplaceBackgroundEditorProps) {
  const [viewMode, setViewMode] = useState<EditorViewMode>("composite");
  const [transform, setTransform] = useState<CompositeTransform>(DEFAULT_COMPOSITE_TRANSFORM);

  // Background layer state: original/custom uploaded image, solid color, or transparent.
  const [backgroundMode, setBackgroundMode] = useState<CompositeBackgroundMode>("image");
  const [backgroundColor, setBackgroundColor] = useState<string>(DEFAULT_BACKGROUND_COLOR);
  const [hexInput, setHexInput] = useState<string>(DEFAULT_BACKGROUND_COLOR);
  const [hexError, setHexError] = useState<string | null>(null);

  // Use the real Sharp-rendered image until user adjusts controls locally.
  const [hasLocalEdits, setHasLocalEdits] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Compare view ("Before / After") uses an <img> snapshot generated lazily only
  // when compare mode is open, so live slider drags never stall on PNG encoding.
  const [comparePreviewUrl, setComparePreviewUrl] = useState<string>(result.compositeDataUrl);
  const compareBlobRef = useRef<string | null>(null);
  const compareTimerRef = useRef<number | null>(null);
  const compareSeqRef = useRef(0);

  // A background chosen after the fact ("Change background"). Composited locally
  // against the already-removed subject PNG so AI removal is never repeated.
  const [customBackgroundUrl, setCustomBackgroundUrl] = useState<string | null>(null);
  const backgroundInputRef = useRef<HTMLInputElement | null>(null);
  const activeBackgroundUrl = customBackgroundUrl ?? backgroundUrl;

  // Persistent DOM canvas for zero-flicker, real-time composite rendering.
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Latest adjustment & background state, updated synchronously in handlers AND
  // synced on render so requestAnimationFrame and export callbacks never read stale values.
  const latestRef = useRef<LatestEditorState>({
    hasLocalEdits,
    transform,
    backgroundMode,
    backgroundColor,
    customBackgroundUrl,
    activeBackgroundUrl,
  });
  latestRef.current = {
    hasLocalEdits,
    transform,
    backgroundMode,
    backgroundColor,
    customBackgroundUrl,
    activeBackgroundUrl,
  };

  const frameSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const renderErrorNotifiedRef = useRef(false);

  // Pre-decoded layers and source tracking so stale cached images are NEVER reused.
  const subjectImageRef = useRef<HTMLImageElement | null>(null);
  const backgroundImageRef = useRef<HTMLImageElement | null>(null);
  const preloadedSubjectSrcRef = useRef<string | null>(null);
  const preloadedBgSrcRef = useRef<string | null>(null);
  const preloadSeqRef = useRef(0);
  const adjustedSubjectCacheRef = useRef<AdjustedSubjectCache | null>(null);

  // Cleanup generated compare blob URLs, pending frames, timers, and caches on unmount.
  useEffect(() => {
    return () => {
      if (compareBlobRef.current) URL.revokeObjectURL(compareBlobRef.current);
      if (rafRef.current !== null) cancelFrame(rafRef.current);
      if (compareTimerRef.current !== null) window.clearTimeout(compareTimerRef.current);
      adjustedSubjectCacheRef.current = null;
    };
  }, []);

  // Release the previous "change background" object URL when it is replaced/unmounted.
  useEffect(() => {
    return () => {
      if (customBackgroundUrl) URL.revokeObjectURL(customBackgroundUrl);
    };
  }, [customBackgroundUrl]);

  const paintPreviewCanvas = useCallback(
    async (seq: number) => {
      const latest = latestRef.current;
      if (!latest.hasLocalEdits) return;

      const canvas = previewCanvasRef.current;
      if (!canvas) return;

      try {
        // Resolve subject layer (reuse pre-decoded bitmap if it matches current src).
        let subjectImg =
          preloadedSubjectSrcRef.current === result.subjectPngDataUrl
            ? subjectImageRef.current
            : null;
        if (!subjectImg) {
          subjectImg = await loadHtmlImage(result.subjectPngDataUrl);
          if (seq < appliedSeqRef.current) return;
          if (result.subjectPngDataUrl !== preloadedSubjectSrcRef.current) {
            adjustedSubjectCacheRef.current = null;
          }
          subjectImageRef.current = subjectImg;
          preloadedSubjectSrcRef.current = result.subjectPngDataUrl;
        }

        // Resolve background layer ONLY when in image mode; never reuse a stale src.
        const current = latestRef.current;
        if (!current.hasLocalEdits || seq < appliedSeqRef.current) return;

        let bgImg: HTMLImageElement | null = null;
        if (current.backgroundMode === "image") {
          const wantedBgSrc = current.activeBackgroundUrl;
          bgImg =
            preloadedBgSrcRef.current === wantedBgSrc ? backgroundImageRef.current : null;
          if (!bgImg) {
            bgImg = await loadHtmlImage(wantedBgSrc);
            // If user changed background again while decoding, discard this stale frame.
            if (latestRef.current.activeBackgroundUrl !== wantedBgSrc) return;
            backgroundImageRef.current = bgImg;
            preloadedBgSrcRef.current = wantedBgSrc;
          }
        }

        // Re-read the absolute latest values right before painting.
        const finalState = latestRef.current;
        if (!finalState.hasLocalEdits || seq < appliedSeqRef.current) return;
        const targetCanvas = previewCanvasRef.current;
        if (!targetCanvas) return;

        drawCompositeToCanvas({
          canvas: targetCanvas,
          subjectImage: subjectImg,
          backgroundImage: finalState.backgroundMode === "image" ? bgImg : null,
          backgroundMode: finalState.backgroundMode,
          backgroundColor: finalState.backgroundColor,
          fallbackWidth: result.width,
          fallbackHeight: result.height,
          subjectCacheRef: adjustedSubjectCacheRef,
          transform: finalState.transform,
          outputFormat: "png",
          maxDimension: PREVIEW_MAX_DIMENSION,
        });

        appliedSeqRef.current = seq;
        renderErrorNotifiedRef.current = false;
      } catch (error: unknown) {
        console.error("[BgBae] Live preview render failed", error);
        if (!renderErrorNotifiedRef.current) {
          renderErrorNotifiedRef.current = true;
          toast.error(
            "Live preview could not update, but your download still includes the changes.",
          );
        }
      }
    },
    [result.subjectPngDataUrl, result.width, result.height],
  );

  // Coalesce rapid slider updates into a single paint per animation frame.
  // Because paintPreviewCanvas writes straight to the persistent DOM <canvas>,
  // drags update in real time with zero PNG encode/decode lag or flickering.
  const schedulePreviewRender = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = scheduleFrame(() => {
      rafRef.current = null;
      if (!latestRef.current.hasLocalEdits) return;
      const seq = (frameSeqRef.current += 1);
      void paintPreviewCanvas(seq);
    });
  }, [paintPreviewCanvas]);

  // Keep the lazy Before / After comparison snapshot in sync only while open.
  const scheduleCompareSnapshot = useCallback(() => {
    if (compareTimerRef.current !== null) window.clearTimeout(compareTimerRef.current);
    compareTimerRef.current = window.setTimeout(() => {
      compareTimerRef.current = null;
      const latest = latestRef.current;
      if (!latest.hasLocalEdits) {
        compareSeqRef.current += 1;
        setComparePreviewUrl(result.compositeDataUrl);
        return;
      }

      const seq = (compareSeqRef.current += 1);
      const bgImg =
        latest.backgroundMode === "image" &&
        preloadedBgSrcRef.current === latest.activeBackgroundUrl
          ? backgroundImageRef.current
          : null;
      const subjectImg =
        preloadedSubjectSrcRef.current === result.subjectPngDataUrl
          ? subjectImageRef.current
          : null;

      renderClientCompositeBlob({
        subjectSrc: result.subjectPngDataUrl,
        backgroundSrc: latest.activeBackgroundUrl,
        subjectImage: subjectImg,
        backgroundImage: bgImg,
        backgroundMode: latest.backgroundMode,
        backgroundColor: latest.backgroundColor,
        fallbackWidth: result.width,
        fallbackHeight: result.height,
        subjectCacheRef: adjustedSubjectCacheRef,
        transform: latest.transform,
        outputFormat: "png",
        jpegQuality: JPEG_QUALITY,
        maxDimension: PREVIEW_MAX_DIMENSION,
      })
        .then((rendered) => {
          if (!latestRef.current.hasLocalEdits || seq < compareSeqRef.current) return;
          const nextUrl = URL.createObjectURL(rendered.blob);
          const prevUrl = compareBlobRef.current;
          compareBlobRef.current = nextUrl;
          setComparePreviewUrl(nextUrl);
          if (prevUrl && prevUrl !== nextUrl) {
            window.setTimeout(() => URL.revokeObjectURL(prevUrl), 1000);
          }
        })
        .catch((error: unknown) => {
          console.error("[BgBae] Compare snapshot render failed", error);
        });
    }, 60);
  }, [result.compositeDataUrl, result.subjectPngDataUrl, result.width, result.height]);

  // Pre-decode subject and background layers whenever either URL changes, clearing
  // stale references immediately so a render during load never paints an old layer.
  useEffect(() => {
    const loadId = (preloadSeqRef.current += 1);
    const subjectSrc = result.subjectPngDataUrl;
    const bgSrc = activeBackgroundUrl;

    if (preloadedSubjectSrcRef.current !== subjectSrc) {
      subjectImageRef.current = null;
      preloadedSubjectSrcRef.current = null;
      adjustedSubjectCacheRef.current = null;
    }
    if (preloadedBgSrcRef.current !== bgSrc) {
      backgroundImageRef.current = null;
      preloadedBgSrcRef.current = null;
    }

    preloadCompositeImages(subjectSrc, bgSrc)
      .then(([subject, background]) => {
        if (loadId !== preloadSeqRef.current) return;
        subjectImageRef.current = subject;
        preloadedSubjectSrcRef.current = subjectSrc;
        backgroundImageRef.current = background;
        preloadedBgSrcRef.current = bgSrc;
        if (latestRef.current.hasLocalEdits) {
          schedulePreviewRender();
        }
      })
      .catch(() => {
        // Per-render loadHtmlImage inside paintPreviewCanvas / export remains the fallback.
      });

    return () => {
      if (loadId === preloadSeqRef.current) preloadSeqRef.current += 1;
    };
  }, [result.subjectPngDataUrl, activeBackgroundUrl, schedulePreviewRender]);

  // Repaint whenever local editing state, view mode, or background settings change.
  useEffect(() => {
    if (!hasLocalEdits) {
      setComparePreviewUrl(result.compositeDataUrl);
      return;
    }
    if (viewMode === "composite") {
      schedulePreviewRender();
    } else if (viewMode === "compare") {
      scheduleCompareSnapshot();
    }
  }, [
    hasLocalEdits,
    transform,
    backgroundMode,
    backgroundColor,
    activeBackgroundUrl,
    viewMode,
    result.compositeDataUrl,
    schedulePreviewRender,
    scheduleCompareSnapshot,
  ]);

  // Synchronously update latestRef and schedule an immediate animation frame so rapid
  // drags never drop intermediate updates or read stale closures.
  const updateTransform = useCallback(
    (patch: Partial<CompositeTransform>) => {
      const nextTransform = { ...latestRef.current.transform, ...patch };
      latestRef.current = {
        ...latestRef.current,
        hasLocalEdits: true,
        transform: nextTransform,
      };
      setHasLocalEdits(true);
      setTransform(nextTransform);
      schedulePreviewRender();
    },
    [schedulePreviewRender],
  );

  const handleSelectBackgroundMode = useCallback(
    (nextMode: CompositeBackgroundMode) => {
      latestRef.current = {
        ...latestRef.current,
        hasLocalEdits: true,
        backgroundMode: nextMode,
      };
      if (nextMode !== "color") {
        setHexInput(latestRef.current.backgroundColor);
        setHexError(null);
      }
      setBackgroundMode(nextMode);
      setHasLocalEdits(true);
      schedulePreviewRender();
    },
    [schedulePreviewRender],
  );

  const applySolidColor = useCallback(
    (hex: string) => {
      const normalized = normalizeHexColor(hex);
      if (!normalized) return;
      latestRef.current = {
        ...latestRef.current,
        hasLocalEdits: true,
        backgroundMode: "color",
        backgroundColor: normalized,
      };
      setBackgroundMode("color");
      setBackgroundColor(normalized);
      setHexInput(normalized);
      setHexError(null);
      setHasLocalEdits(true);
      schedulePreviewRender();
    },
    [schedulePreviewRender],
  );

  const handleHexInputChange = (value: string) => {
    setHexInput(value);
    const trimmed = value.trim();
    if (!trimmed) {
      setHexError("Enter a valid HEX color (e.g. #F5E6D3).");
      return;
    }
    const normalized = normalizeHexColor(trimmed);
    if (!normalized) {
      setHexError("Invalid HEX color. Use #RGB or #RRGGBB.");
      return;
    }
    setHexError(null);
    latestRef.current = {
      ...latestRef.current,
      hasLocalEdits: true,
      backgroundMode: "color",
      backgroundColor: normalized,
    };
    setBackgroundMode("color");
    setBackgroundColor(normalized);
    setHasLocalEdits(true);
    schedulePreviewRender();
  };

  const handleResetColor = () => {
    applySolidColor(DEFAULT_BACKGROUND_COLOR);
  };

  const handleResetAdjustments = () => {
    // Cancel any queued render and invalidate in-flight frames so nothing overwrites the reset.
    if (rafRef.current !== null) {
      cancelFrame(rafRef.current);
      rafRef.current = null;
    }
    if (compareTimerRef.current !== null) {
      window.clearTimeout(compareTimerRef.current);
      compareTimerRef.current = null;
    }
    const resetSeq = (frameSeqRef.current += 1);
    appliedSeqRef.current = resetSeq;
    compareSeqRef.current += 1;

    // Clear any stale custom background reference so the original background image is restored.
    if (customBackgroundUrl !== null) {
      backgroundImageRef.current = null;
      preloadedBgSrcRef.current = null;
    }

    latestRef.current = {
      hasLocalEdits: false,
      transform: DEFAULT_COMPOSITE_TRANSFORM,
      backgroundMode: "image",
      backgroundColor: DEFAULT_BACKGROUND_COLOR,
      customBackgroundUrl: null,
      activeBackgroundUrl: backgroundUrl,
    };

    setTransform(DEFAULT_COMPOSITE_TRANSFORM);
    setBackgroundMode("image");
    setBackgroundColor(DEFAULT_BACKGROUND_COLOR);
    setHexInput(DEFAULT_BACKGROUND_COLOR);
    setHexError(null);
    setCustomBackgroundUrl(null);
    setHasLocalEdits(false);
    setComparePreviewUrl(result.compositeDataUrl);
    toast.info("All adjustments and background settings reset to default.");
  };

  // Swap in a different background image without re-running AI removal (0 credits).
  const handleBackgroundFile = (file: File) => {
    const check = validateImageFileMeta({ name: file.name, size: file.size, type: file.type });
    if (!check.ok) {
      toast.error(check.message);
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    // Invalidate the cached background layer synchronously before triggering paint.
    backgroundImageRef.current = null;
    preloadedBgSrcRef.current = null;
    latestRef.current = {
      ...latestRef.current,
      hasLocalEdits: true,
      backgroundMode: "image",
      customBackgroundUrl: nextUrl,
      activeBackgroundUrl: nextUrl,
    };
    setCustomBackgroundUrl(nextUrl);
    setBackgroundMode("image");
    setHasLocalEdits(true);
    schedulePreviewRender();
    toast.success("New background applied — no extra credits used.");
  };

  const handleRestoreOriginalBackground = () => {
    backgroundImageRef.current = null;
    preloadedBgSrcRef.current = null;
    latestRef.current = {
      ...latestRef.current,
      backgroundMode: "image",
      customBackgroundUrl: null,
      activeBackgroundUrl: backgroundUrl,
    };
    setCustomBackgroundUrl(null);
    setBackgroundMode("image");
    schedulePreviewRender();
  };

  const handleDownload = async (format: CompositeOutputFormat) => {
    setExporting(true);
    try {
      const latest = latestRef.current;
      const targetName = sanitizeCompositeFilename(subjectFilename, format);
      const usingServerComposite =
        !latest.hasLocalEdits &&
        latest.backgroundMode === "image" &&
        latest.customBackgroundUrl === null;

      if (usingServerComposite && format === result.outputFormat) {
        const a = document.createElement("a");
        a.href = result.compositeDataUrl;
        a.download = targetName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast.success(`Downloaded ${targetName}`);
        return;
      }

      // Only pass cached bitmaps when their source URLs match the exact latest state.
      const safeSubjectImg =
        preloadedSubjectSrcRef.current === result.subjectPngDataUrl
          ? subjectImageRef.current
          : null;
      const safeBgImg =
        latest.backgroundMode === "image" &&
        preloadedBgSrcRef.current === latest.activeBackgroundUrl
          ? backgroundImageRef.current
          : null;

      // Export renders at full resolution (no preview cacheRef) so output is crisp
      // and matches the exact latest preview state.
      const rendered = await renderClientCompositeBlob({
        subjectSrc: result.subjectPngDataUrl,
        backgroundSrc: latest.activeBackgroundUrl,
        subjectImage: safeSubjectImg,
        backgroundImage: safeBgImg,
        backgroundMode: latest.backgroundMode,
        backgroundColor: latest.backgroundColor,
        fallbackWidth: result.width,
        fallbackHeight: result.height,
        transform: latest.transform,
        outputFormat: format,
        jpegQuality: JPEG_QUALITY,
        maxDimension: Math.min(4096, Math.max(result.width, result.height)),
      });

      const downloadUrl = URL.createObjectURL(rendered.blob);
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = targetName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 4000);
      toast.success(`Downloaded ${targetName} (${formatBytes(rendered.blob.size)})`);
    } catch {
      toast.error("Could not export the final image. Please try again.");
    } finally {
      setExporting(false);
    }
  };

  const showingLiveCanvas = hasLocalEdits;

  return (
    <motion.div
      initial={{ opacity: 0, clipPath: "inset(0% 100% 0% 0% round 24px)" }}
      animate={{ opacity: 1, clipPath: "inset(0% 0% 0% 0% round 24px)" }}
      transition={{ duration: 0.62, ease: BGBAE_EASE }}
      className="space-y-5"
    >
      {/* Hidden picker used by "Change background" / "Upload background" */}
      <input
        ref={backgroundInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        className="sr-only"
        aria-label="Choose a new background image"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleBackgroundFile(file);
          e.target.value = "";
        }}
      />

      {/* Top view switcher */}
      <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-muted p-1">
          {(
            [
              { id: "composite", label: "Final Composite" },
              { id: "compare", label: "Before / After" },
              { id: "subject", label: "Original Subject" },
              { id: "background", label: "New Background" },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setViewMode(mode.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                viewMode === mode.id
                  ? "bg-white text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-[11px] font-semibold text-foreground/80">
          <Sparkles className="h-3 w-3 text-coral" />
          Composited by Sharp · Live edits free
        </span>
      </div>

      {/* Main Preview + Controls Grid */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Large preview canvas */}
        <div className="lg:col-span-8 lg:sticky lg:top-24 lg:self-start overflow-hidden rounded-2xl border border-border bg-white p-2.5">
          {viewMode === "composite" && (
            <div className="relative aspect-[4/3] max-h-[540px] w-full overflow-hidden rounded-xl checkerboard-subtle flex items-center justify-center">
              {/* Persistent live canvas avoids per-frame PNG encode/decode lag and flickering */}
              <canvas
                ref={previewCanvasRef}
                role="img"
                aria-label="Final image with replaced background"
                className={`h-full w-full object-contain ${
                  showingLiveCanvas ? "block" : "hidden"
                }`}
              />
              {!showingLiveCanvas && (
                <img
                  src={result.compositeDataUrl}
                  alt="Final image with replaced background"
                  className="h-full w-full object-contain"
                />
              )}
            </div>
          )}

          {viewMode === "compare" && (
            <BeforeAfterSlider
              beforeSrc={originalSubjectUrl}
              afterSrc={hasLocalEdits ? comparePreviewUrl : result.compositeDataUrl}
              beforeAlt="Original subject before background replacement"
              afterAlt="Final composite with replaced background"
              beforeLabel="Original Subject"
              afterLabel="New Composite"
              aspectClassName="aspect-[4/3] max-h-[540px] w-full"
              backdropClassName={
                backgroundMode === "transparent" ? "checkerboard-subtle" : "bg-white"
              }
            />
          )}

          {viewMode === "subject" && (
            <div className="aspect-[4/3] max-h-[540px] w-full overflow-hidden rounded-xl bg-muted/40 flex items-center justify-center">
              <img
                src={originalSubjectUrl}
                alt="Original subject image"
                className="h-full w-full object-contain"
              />
            </div>
          )}

          {viewMode === "background" && (
            <div
              className={`aspect-[4/3] max-h-[540px] w-full overflow-hidden rounded-xl flex items-center justify-center ${
                backgroundMode === "transparent" ? "checkerboard-subtle" : "bg-muted/40"
              }`}
              style={backgroundMode === "color" ? { backgroundColor } : undefined}
            >
              {backgroundMode === "image" && (
                <img
                  src={activeBackgroundUrl}
                  alt="Uploaded new background"
                  className="h-full w-full object-contain"
                />
              )}
              {backgroundMode === "color" && (
                <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-semibold text-foreground shadow-xs border border-border">
                  Solid color: {backgroundColor}
                </span>
              )}
              {backgroundMode === "transparent" && (
                <span className="rounded-full bg-white/90 px-3 py-1 text-xs font-semibold text-foreground shadow-xs border border-border">
                  Transparent background
                </span>
              )}
            </div>
          )}
        </div>

        {/* Client-side Reposition, Background & Style Panel (0 extra API calls!) */}
        <aside className="lg:col-span-4 flex flex-col justify-between gap-4 rounded-2xl border border-border bg-white p-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-sm font-bold text-foreground">
                <SlidersHorizontal className="h-4 w-4 text-coral" />
                Reposition &amp; Style
              </span>
              <button
                type="button"
                onClick={handleResetAdjustments}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-muted-foreground hover:text-coral transition-colors cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            </div>

            {/* Primary 5 Transform Sliders */}
            <div className="space-y-3">
              {/* Subject size */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-scale" className="font-medium text-foreground">
                    Subject size
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {Math.round(transform.scale * 100)}%
                  </span>
                </div>
                <Slider
                  id="slider-scale"
                  min={20}
                  max={180}
                  step={1}
                  value={[Math.round(transform.scale * 100)]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ scale: val / 100 });
                  }}
                />
              </div>

              {/* Horizontal Position */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-x" className="font-medium text-foreground">
                    Horizontal position
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {formatSigned(transform.offsetX, "%")}
                  </span>
                </div>
                <Slider
                  id="slider-x"
                  min={-60}
                  max={60}
                  step={1}
                  value={[transform.offsetX]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ offsetX: val });
                  }}
                />
              </div>

              {/* Vertical Position */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-y" className="font-medium text-foreground">
                    Vertical position
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {formatSigned(transform.offsetY, "%")}
                  </span>
                </div>
                <Slider
                  id="slider-y"
                  min={-60}
                  max={60}
                  step={1}
                  value={[transform.offsetY]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ offsetY: val });
                  }}
                />
              </div>

              {/* Rotation */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-rotation" className="font-medium text-foreground">
                    Rotation
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {transform.rotation}°
                  </span>
                </div>
                <Slider
                  id="slider-rotation"
                  min={-180}
                  max={180}
                  step={1}
                  value={[transform.rotation]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ rotation: val });
                  }}
                />
              </div>

              {/* Shadow intensity */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-shadow" className="font-medium text-foreground">
                    Shadow intensity
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {transform.shadowIntensity}%
                  </span>
                </div>
                <Slider
                  id="slider-shadow"
                  min={0}
                  max={100}
                  step={1}
                  value={[transform.shadowIntensity]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ shadowIntensity: val });
                  }}
                />
              </div>
            </div>

            {/* Shadow Blur & Color Adjustments (foreground only — background untouched) */}
            <div className="border-t border-border/80 pt-3.5 space-y-3">
              {/* Shadow blur */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-shadow-blur" className="font-medium text-foreground">
                    Shadow blur
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {transform.shadowBlur}%
                  </span>
                </div>
                <Slider
                  id="slider-shadow-blur"
                  min={0}
                  max={100}
                  step={1}
                  value={[transform.shadowBlur]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ shadowBlur: val });
                  }}
                />
              </div>

              {/* Brightness */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-brightness" className="font-medium text-foreground">
                    Brightness
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {formatSigned(transform.brightness)}
                  </span>
                </div>
                <Slider
                  id="slider-brightness"
                  min={-100}
                  max={100}
                  step={1}
                  value={[transform.brightness]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ brightness: val });
                  }}
                />
              </div>

              {/* Contrast */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-contrast" className="font-medium text-foreground">
                    Contrast
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {formatSigned(transform.contrast)}
                  </span>
                </div>
                <Slider
                  id="slider-contrast"
                  min={-100}
                  max={100}
                  step={1}
                  value={[transform.contrast]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ contrast: val });
                  }}
                />
              </div>

              {/* Tone */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-tone" className="font-medium text-foreground">
                    Tone
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {formatSigned(transform.tone)}
                  </span>
                </div>
                <Slider
                  id="slider-tone"
                  min={-100}
                  max={100}
                  step={1}
                  value={[transform.tone]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ tone: val });
                  }}
                />
              </div>

              {/* Warmth */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-warmth" className="font-medium text-foreground">
                    Warmth
                  </label>
                  <span className="font-semibold text-muted-foreground tabular-nums">
                    {formatSigned(transform.warmth)}
                  </span>
                </div>
                <Slider
                  id="slider-warmth"
                  min={-100}
                  max={100}
                  step={1}
                  value={[transform.warmth]}
                  onValueChange={([val]) => {
                    if (val !== undefined) updateTransform({ warmth: val });
                  }}
                />
              </div>
            </div>

            {/* Background mode & color picker */}
            <div className="border-t border-border/80 pt-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-foreground">
                  <Palette className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                  Background
                </span>
                {backgroundMode === "color" && (
                  <button
                    type="button"
                    onClick={handleResetColor}
                    className="text-[11px] font-semibold text-muted-foreground hover:text-coral transition-colors cursor-pointer"
                  >
                    Reset Color
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
                {(
                  [
                    { id: "image", label: "Image" },
                    { id: "color", label: "Color" },
                    { id: "transparent", label: "None" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={backgroundMode === item.id}
                    onClick={() => handleSelectBackgroundMode(item.id)}
                    className={`rounded-lg py-1.5 text-[11px] font-semibold transition-all cursor-pointer ${
                      backgroundMode === item.id
                        ? "bg-white text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {backgroundMode === "image" && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => backgroundInputRef.current?.click()}
                    className="h-8 rounded-lg text-xs"
                  >
                    <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                    Upload background
                  </Button>
                  {customBackgroundUrl && (
                    <button
                      type="button"
                      onClick={handleRestoreOriginalBackground}
                      className="text-[11px] font-semibold text-muted-foreground hover:text-coral transition-colors cursor-pointer"
                    >
                      Original
                    </button>
                  )}
                </div>
              )}

              {backgroundMode === "color" && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {BACKGROUND_COLOR_PRESETS.map((preset) => {
                      const active = backgroundColor === preset.hex;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applySolidColor(preset.hex)}
                          title={`${preset.label} (${preset.hex})`}
                          aria-label={`Set background color to ${preset.label}`}
                          aria-pressed={active}
                          className={`h-7 w-7 rounded-full border transition-transform cursor-pointer ${
                            active
                              ? "scale-110 border-coral ring-2 ring-coral/35"
                              : "border-border hover:scale-105"
                          }`}
                          style={{ backgroundColor: preset.hex }}
                        />
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label="Pick custom background color"
                      value={backgroundColor}
                      onChange={(e) => applySolidColor(e.target.value)}
                      className="h-8 w-10 shrink-0 cursor-pointer rounded-lg border border-border bg-white p-0.5"
                    />
                    <div className="flex-1">
                      <input
                        type="text"
                        aria-label="Custom background HEX color"
                        aria-invalid={hexError !== null}
                        value={hexInput}
                        onChange={(e) => handleHexInputChange(e.target.value)}
                        onBlur={() => {
                          if (!hexError) setHexInput(backgroundColor);
                        }}
                        placeholder="#FFFFFF"
                        maxLength={7}
                        className={`h-8 w-full rounded-lg border bg-white px-2.5 text-xs font-mono text-foreground focus-visible:outline-hidden focus-visible:ring-2 ${
                          hexError
                            ? "border-destructive focus-visible:ring-destructive/40"
                            : "border-border focus-visible:ring-coral/40"
                        }`}
                      />
                    </div>
                  </div>
                  {hexError && (
                    <p role="alert" className="text-[11px] font-medium text-destructive">
                      {hexError}
                    </p>
                  )}
                </div>
              )}

              {backgroundMode === "transparent" && (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  Transparent background enabled. PNG downloads preserve transparency; JPEG
                  downloads automatically use a solid white background.
                </p>
              )}
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Adjustments update locally using your already-cut transparent PNG — no extra API calls
            or credits used.
          </p>
        </aside>
      </div>

      {/* Action / Download Bar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-success/25 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-success/12 text-success shrink-0">
            <CheckCircle2 className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-bold text-foreground">Background replaced!</p>
            <p className="text-xs text-muted-foreground">
              {result.width} × {result.height} px · AI {(result.processingMs / 1000).toFixed(2)}s +
              Sharp {(result.compositeMs / 1000).toFixed(2)}s
              {hasLocalEdits ? " · Local edits applied" : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            onClick={() => backgroundInputRef.current?.click()}
            className="h-11 rounded-xl"
          >
            <ImagePlus className="h-4 w-4" aria-hidden="true" />
            Change background
          </Button>

          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="ghost" className="h-11 rounded-xl">
                Reset all
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Start over?</AlertDialogTitle>
                <AlertDialogDescription>
                  This clears your subject, your background, and all position &amp; style
                  adjustments, and returns you to the upload screen. This cannot be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep editing</AlertDialogCancel>
                <AlertDialogAction
                  onClick={onResetAll}
                  className="bg-brand-gradient text-white border-0"
                >
                  Start over
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          <motion.div whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} transition={BGBAE_SPRING}>
            <Button
              type="button"
              onClick={() => handleDownload("png")}
              disabled={exporting}
              className="h-11 rounded-xl bg-brand-gradient px-6 text-sm font-semibold text-white border-0 shadow-[0_12px_28px_-12px_rgba(227,82,82,0.55)] hover:opacity-95"
            >
              {exporting ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-4 w-4" aria-hidden="true" />
              )}
              Download PNG
            </Button>
          </motion.div>

          <Button
            type="button"
            variant="outline"
            onClick={() => handleDownload("jpeg")}
            disabled={exporting}
            className="h-11 rounded-xl"
          >
            {exporting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Download className="h-4 w-4" aria-hidden="true" />
            )}
            Download JPG
          </Button>
        </div>
      </div>
    </motion.div>
  );
}
