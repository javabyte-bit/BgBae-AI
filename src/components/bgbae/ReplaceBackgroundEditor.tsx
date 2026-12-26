import { motion } from "framer-motion";
import {
  CheckCircle2,
  Download,
  ImagePlus,
  Loader2,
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
import { preloadCompositeImages, renderClientCompositeBlob } from "@/lib/client-composite";
import {
  DEFAULT_COMPOSITE_TRANSFORM,
  formatBytes,
  sanitizeCompositeFilename,
  validateImageFileMeta,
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

export function ReplaceBackgroundEditor({
  result,
  originalSubjectUrl,
  subjectFilename,
  backgroundUrl,
  onResetAll,
}: ReplaceBackgroundEditorProps) {
  const [viewMode, setViewMode] = useState<EditorViewMode>("composite");
  const [transform, setTransform] = useState<CompositeTransform>(DEFAULT_COMPOSITE_TRANSFORM);

  // Use the real Sharp-rendered image until user adjusts controls locally
  const [hasLocalEdits, setHasLocalEdits] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [livePreviewUrl, setLivePreviewUrl] = useState<string>(result.compositeDataUrl);
  const liveBlobRef = useRef<string | null>(null);

  // A background chosen after the fact ("Change background"). It is composited
  // entirely client-side against the already-removed subject PNG, so the AI
  // removal step is never repeated and no credits are spent.
  const [customBackgroundUrl, setCustomBackgroundUrl] = useState<string | null>(null);
  const backgroundInputRef = useRef<HTMLInputElement | null>(null);
  const activeBackgroundUrl = customBackgroundUrl ?? backgroundUrl;

  // Latest adjustment state, readable from inside requestAnimationFrame callbacks
  // so a frame always paints the current values (never a stale closure).
  const latestRef = useRef({ hasLocalEdits, transform });
  latestRef.current = { hasLocalEdits, transform };

  const frameSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  // Guards the one-time error toast and a bounded self-heal retry, so a transient
  // failure can never silently freeze the preview forever.
  const renderErrorNotifiedRef = useRef(false);
  const retriedSeqRef = useRef(-1);

  // Pre-decoded layers (populated by the preload effect further down) let a drag
  // frame repaint synchronously instead of re-decoding both images every frame.
  const subjectImageRef = useRef<HTMLImageElement | null>(null);
  const backgroundImageRef = useRef<HTMLImageElement | null>(null);

  // Cleanup generated preview object URLs and any pending frame on unmount.
  useEffect(() => {
    return () => {
      if (liveBlobRef.current) URL.revokeObjectURL(liveBlobRef.current);
      if (rafRef.current !== null) cancelFrame(rafRef.current);
    };
  }, []);

  // Release the previous "change background" object URL when it is replaced/unmounted.
  useEffect(() => {
    return () => {
      if (customBackgroundUrl) URL.revokeObjectURL(customBackgroundUrl);
    };
  }, [customBackgroundUrl]);

  // Coalesce every slider change into a single paint per animation frame. This is
  // what makes the preview update DURING dragging — a trailing debounce instead
  // keeps getting cleared by each pointer move and only fires after release.
  const schedulePreviewRender = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = scheduleFrame(() => {
      rafRef.current = null;
      const latest = latestRef.current;
      if (!latest.hasLocalEdits) return;

      const seq = (frameSeqRef.current += 1);
      renderClientCompositeBlob({
        subjectSrc: result.subjectPngDataUrl,
        backgroundSrc: activeBackgroundUrl,
        subjectImage: subjectImageRef.current,
        backgroundImage: backgroundImageRef.current,
        transform: latest.transform,
        outputFormat: "png",
        jpegQuality: JPEG_QUALITY,
        maxDimension: PREVIEW_MAX_DIMENSION,
      })
        .then((rendered) => {
          // Apply every finished frame in order so the preview advances continuously
          // while dragging. Only a frame that is older than what is ALREADY on screen
          // is skipped — never the newest one — so the preview always converges on the
          // current slider values.
          if (seq < appliedSeqRef.current) return;
          if (!latestRef.current.hasLocalEdits) return;
          appliedSeqRef.current = seq;
          renderErrorNotifiedRef.current = false;
          const nextUrl = URL.createObjectURL(rendered.blob);
          const prevUrl = liveBlobRef.current;
          liveBlobRef.current = nextUrl;
          setLivePreviewUrl(nextUrl);
          // Revoke the previous URL a beat later so the <img> never points at a
          // freshly-revoked blob mid-swap.
          if (prevUrl && prevUrl !== nextUrl) {
            window.setTimeout(() => URL.revokeObjectURL(prevUrl), 1000);
          }
        })
        .catch((error: unknown) => {
          // NEVER swallow: a silent rejection here is exactly what left the preview
          // frozen while the slider numbers kept updating.
          console.error("[BgBae] Live preview render failed", error);
          if (!renderErrorNotifiedRef.current) {
            renderErrorNotifiedRef.current = true;
            toast.error(
              "Live preview could not update, but your download still includes the changes.",
            );
          }
          // Bounded self-heal: retry each frame generation at most once with the
          // latest values so a transient decode/canvas hiccup recovers on its own.
          if (latestRef.current.hasLocalEdits && retriedSeqRef.current !== seq) {
            retriedSeqRef.current = seq;
            schedulePreviewRender();
          }
        });
    });
  }, [result.subjectPngDataUrl, activeBackgroundUrl]);

  // Pre-decode both layers whenever the subject or background changes, then repaint.
  // Clearing the cached layers first is essential: a render that runs *during* the
  // load (e.g. right after "Change background") must fall back to the NEW `backgroundSrc`
  // instead of reusing the stale cached image. Repainting on completion also makes the
  // fresh background appear even if no slider is touched afterwards.
  useEffect(() => {
    let active = true;
    subjectImageRef.current = null;
    backgroundImageRef.current = null;
    preloadCompositeImages(result.subjectPngDataUrl, activeBackgroundUrl)
      .then(([subject, background]) => {
        if (!active) return;
        subjectImageRef.current = subject;
        backgroundImageRef.current = background;
        if (latestRef.current.hasLocalEdits) schedulePreviewRender();
      })
      .catch(() => {
        // Per-render loading inside renderClientCompositeBlob remains the fallback.
      });
    return () => {
      active = false;
    };
  }, [result.subjectPngDataUrl, activeBackgroundUrl, schedulePreviewRender]);

  // Repaint on every adjustment change; fall back to the server composite on reset.
  useEffect(() => {
    if (!hasLocalEdits) {
      setLivePreviewUrl(result.compositeDataUrl);
      return;
    }
    schedulePreviewRender();
  }, [hasLocalEdits, transform, result.compositeDataUrl, schedulePreviewRender]);

  const updateTransform = (patch: Partial<CompositeTransform>) => {
    setHasLocalEdits(true);
    setTransform((prev) => ({ ...prev, ...patch }));
  };

  const handleResetAdjustments = () => {
    setTransform(DEFAULT_COMPOSITE_TRANSFORM);
    if (customBackgroundUrl) {
      // Keep rendering client-side so the chosen background is retained.
      setHasLocalEdits(true);
    } else {
      setHasLocalEdits(false);
      setLivePreviewUrl(result.compositeDataUrl);
    }
    toast.info("Position and adjustments reset to default.");
  };

  // Swap in a different background without re-running AI removal (no credits).
  const handleBackgroundFile = (file: File) => {
    const check = validateImageFileMeta({ name: file.name, size: file.size, type: file.type });
    if (!check.ok) {
      toast.error(check.message);
      return;
    }
    setCustomBackgroundUrl(URL.createObjectURL(file));
    setHasLocalEdits(true);
    toast.success("New background applied — no extra credits used.");
  };

  const handleDownload = async (format: CompositeOutputFormat) => {
    setExporting(true);
    try {
      const targetName = sanitizeCompositeFilename(subjectFilename, format);
      const usingServerComposite = !hasLocalEdits && customBackgroundUrl === null;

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

      const rendered = await renderClientCompositeBlob({
        subjectSrc: result.subjectPngDataUrl,
        backgroundSrc: activeBackgroundUrl,
        subjectImage: subjectImageRef.current,
        backgroundImage: backgroundImageRef.current,
        transform,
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

  return (
    <motion.div
      initial={{ opacity: 0, clipPath: "inset(0% 100% 0% 0% round 24px)" }}
      animate={{ opacity: 1, clipPath: "inset(0% 0% 0% 0% round 24px)" }}
      transition={{ duration: 0.62, ease: BGBAE_EASE }}
      className="space-y-5"
    >
      {/* Hidden picker used by the "Change background" action */}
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
        <div className="lg:col-span-8 overflow-hidden rounded-2xl border border-border bg-white p-2.5">
          {viewMode === "composite" && (
            <div className="relative aspect-[4/3] max-h-[500px] w-full overflow-hidden rounded-xl checkerboard-subtle flex items-center justify-center">
              <img
                src={livePreviewUrl}
                alt="Final image with replaced background"
                className="h-full w-full object-contain"
              />
            </div>
          )}

          {viewMode === "compare" && (
            <BeforeAfterSlider
              beforeSrc={originalSubjectUrl}
              afterSrc={livePreviewUrl}
              beforeAlt="Original subject before background replacement"
              afterAlt="Final composite with replaced background"
              beforeLabel="Original Subject"
              afterLabel="New Composite"
              aspectClassName="aspect-[4/3] max-h-[500px] w-full"
              backdropClassName="bg-white"
            />
          )}

          {viewMode === "subject" && (
            <div className="aspect-[4/3] max-h-[500px] w-full overflow-hidden rounded-xl bg-muted/40 flex items-center justify-center">
              <img
                src={originalSubjectUrl}
                alt="Original subject image"
                className="h-full w-full object-contain"
              />
            </div>
          )}

          {viewMode === "background" && (
            <div className="aspect-[4/3] max-h-[500px] w-full overflow-hidden rounded-xl bg-muted/40 flex items-center justify-center">
              <img
                src={activeBackgroundUrl}
                alt="Uploaded new background"
                className="h-full w-full object-contain"
              />
            </div>
          )}
        </div>

        {/* Client-side Reposition & Export Panel (0 extra API calls!) */}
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

            <div className="space-y-3.5">
              {/* Size */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-scale" className="font-medium text-foreground">
                    Subject size
                  </label>
                  <span className="font-semibold text-muted-foreground">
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
                  <span className="font-semibold text-muted-foreground">
                    {transform.offsetX > 0 ? `+${transform.offsetX}%` : `${transform.offsetX}%`}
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
                  <span className="font-semibold text-muted-foreground">
                    {transform.offsetY > 0 ? `+${transform.offsetY}%` : `${transform.offsetY}%`}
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
                  <span className="font-semibold text-muted-foreground">{transform.rotation}°</span>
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

              {/* Shadow */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-shadow" className="font-medium text-foreground">
                    Shadow intensity
                  </label>
                  <span className="font-semibold text-muted-foreground">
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

              {/* Brightness (foreground RGB only — background is never touched) */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-brightness" className="font-medium text-foreground">
                    Brightness
                  </label>
                  <span className="font-semibold text-muted-foreground">
                    {transform.brightness > 0 ? `+${transform.brightness}` : transform.brightness}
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

              {/* Contrast (foreground RGB only — background is never touched) */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <label htmlFor="slider-contrast" className="font-medium text-foreground">
                    Contrast
                  </label>
                  <span className="font-semibold text-muted-foreground">
                    {transform.contrast > 0 ? `+${transform.contrast}` : transform.contrast}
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
