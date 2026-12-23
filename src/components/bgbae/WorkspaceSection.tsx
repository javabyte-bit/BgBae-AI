import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Columns2,
  Download,
  ImagePlus,
  Loader2,
  RefreshCw,
  ServerCog,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  Wand2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  formatBytes,
  sanitizeDownloadFilename,
  validateImageFileMeta,
} from "@/lib/image-validation";
import { BeforeAfterSlider } from "./BeforeAfterSlider";
import { BGBAE_EASE, BGBAE_SPRING, SectionReveal } from "./motion";
import { SetupGuideDialog } from "./SetupGuideDialog";

type WorkspacePhase = "idle" | "ready" | "processing" | "success" | "error";
type ResultViewMode = "slider" | "cutout" | "original" | "side-by-side";

interface BackendStatus {
  configured: boolean;
  provider: "n8n" | "removebg" | null;
  cloudinaryConfigured: boolean;
  supabaseConfigured: boolean;
  missingEnvVars: string[];
}

interface ProcessedResult {
  blobUrl: string;
  downloadName: string;
  processingMs: number | null;
  provider: string | null;
  sizeBytes: number;
}

interface ErrorState {
  code: string;
  message: string;
  missingEnvVars?: string[];
}

interface BackdropPreset {
  id: string;
  label: string;
  className: string;
  style?: React.CSSProperties;
}

const BACKDROP_PRESETS: BackdropPreset[] = [
  { id: "transparent", label: "Transparent", className: "checkerboard-subtle" },
  { id: "white", label: "Pure White", className: "bg-white" },
  { id: "cream", label: "Warm Cream", className: "bg-[#FFF2ED]" },
  { id: "coral", label: "Coral Studio", className: "bg-brand-gradient" },
  { id: "charcoal", label: "Dark Studio", className: "bg-[#272323]" },
];

interface WorkspaceSectionProps {
  externalFile: { file: File; nonce: number } | null;
}

export function WorkspaceSection({ externalFile }: WorkspaceSectionProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);

  const [phase, setPhase] = useState<WorkspacePhase>("idle");
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<{ w: number; h: number } | null>(null);
  const [result, setResult] = useState<ProcessedResult | null>(null);
  const [error, setError] = useState<ErrorState | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  const [viewMode, setViewMode] = useState<ResultViewMode>("slider");
  const [backdrop, setBackdrop] = useState<BackdropPreset>(BACKDROP_PRESETS[0]!);

  // Check real backend capability status (returns zero secrets)
  useEffect(() => {
    let active = true;
    fetch("/api/remove-background", { method: "GET" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setStatus({
          configured: Boolean(data.configured),
          provider: data.provider ?? null,
          cloudinaryConfigured: Boolean(data.cloudinaryConfigured),
          supabaseConfigured: Boolean(data.supabaseConfigured),
          missingEnvVars: Array.isArray(data.missingEnvVars) ? data.missingEnvVars : [],
        });
      })
      .catch(() => {
        if (!active) return;
        setStatus(null);
      });
    return () => {
      active = false;
    };
  }, []);

  // Track elapsed time during real processing
  useEffect(() => {
    if (phase !== "processing") {
      setElapsedSec(0);
      return;
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec((Date.now() - start) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [phase]);

  // Revoke object URLs on cleanup
  useEffect(() => {
    return () => {
      if (originalUrl) URL.revokeObjectURL(originalUrl);
    };
  }, [originalUrl]);

  useEffect(() => {
    return () => {
      if (result?.blobUrl) URL.revokeObjectURL(result.blobUrl);
    };
  }, [result]);

  const loadFile = useCallback(
    (file: File) => {
      abortRef.current?.abort();
      setError(null);
      setResult((prev) => {
        if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
        return null;
      });

      const check = validateImageFileMeta({
        name: file.name,
        size: file.size,
        type: file.type,
      });

      if (!check.ok) {
        setSelectedFile(null);
        setOriginalUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return null;
        });
        setDimensions(null);
        setPhase("error");
        setError({ code: check.code, message: check.message });
        toast.error(check.message);
        return;
      }

      const nextUrl = URL.createObjectURL(file);
      setSelectedFile(file);
      setOriginalUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setDimensions(null);
      setViewMode("slider");
      setPhase("ready");

      const probe = new Image();
      probe.onload = () => {
        setDimensions({ w: probe.naturalWidth, h: probe.naturalHeight });
      };
      probe.src = nextUrl;
    },
    [],
  );

  // Accept file picked directly from the Hero CTA
  useEffect(() => {
    if (externalFile) {
      loadFile(externalFile.file);
    }
  }, [externalFile, loadFile]);

  // Support Ctrl+V image paste anywhere when workspace is mounted
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const pasted = item.getAsFile();
          if (pasted) {
            e.preventDefault();
            loadFile(pasted);
            toast.success("Image pasted into workspace");
            break;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [loadFile]);

  const handleReset = () => {
    abortRef.current?.abort();
    setPhase("idle");
    setSelectedFile(null);
    setDimensions(null);
    setError(null);
    setOriginalUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setResult((prev) => {
      if (prev?.blobUrl) URL.revokeObjectURL(prev.blobUrl);
      return null;
    });
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleRemoveBackground = async () => {
    if (!selectedFile) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setPhase("processing");

    const formData = new FormData();
    formData.append("image", selectedFile);

    try {
      const response = await fetch("/api/remove-background", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        let code = "PROCESSING_ERROR";
        let message = `Background removal failed (HTTP ${response.status}). No credits were consumed.`;
        let missingEnvVars: string[] | undefined;

        try {
          const body = (await response.json()) as {
            code?: string;
            error?: string;
            missingEnvVars?: string[];
          };
          if (body.code) code = body.code;
          if (body.error) message = body.error;
          if (Array.isArray(body.missingEnvVars)) missingEnvVars = body.missingEnvVars;
        } catch {
          // non-JSON error
        }

        setPhase("error");
        setError(missingEnvVars ? { code, message, missingEnvVars } : { code, message });
        return;
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("image/png")) {
        setPhase("error");
        setError({
          code: "INVALID_OUTPUT",
          message:
            "The server did not return a transparent PNG image. Please check the backend webhook configuration.",
        });
        return;
      }

      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const msHeader = response.headers.get("x-bgbae-processing-ms");
      const providerHeader = response.headers.get("x-bgbae-provider");
      const downloadName =
        response.headers.get("x-bgbae-download-name") ??
        sanitizeDownloadFilename(selectedFile.name);

      setResult({
        blobUrl,
        downloadName,
        processingMs: msHeader ? Number(msHeader) : null,
        provider: providerHeader,
        sizeBytes: blob.size,
      });
      setPhase("success");
      setViewMode("slider");
      toast.success("Background removed! Your transparent PNG is ready.");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setPhase("ready");
        toast.info("Processing cancelled.");
        return;
      }
      setPhase("error");
      setError({
        code: "NETWORK_ERROR",
        message: "Could not reach the background removal service. Check your connection and try again.",
      });
    }
  };

  const handleDownload = () => {
    if (!result) return;
    const anchor = document.createElement("a");
    anchor.href = result.blobUrl;
    anchor.download = result.downloadName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    toast.success(`Downloaded ${result.downloadName}`);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) loadFile(file);
  };

  return (
    <section
      id="workspace"
      className="relative scroll-mt-20 py-16 sm:py-24 bg-white border-y border-border/80"
    >
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        {/* Heading + live backend status */}
        <SectionReveal className="text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-3.5 py-1 text-xs font-semibold text-coral">
            <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
            Live Studio Workspace
          </span>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl lg:text-[2.75rem]">
            Remove any background in{" "}
            <span className="text-brand-gradient">one click</span>
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-base text-muted-foreground">
            Upload, drag &amp; drop, or paste an image directly. Your cutout is returned as a real
            transparent PNG — zero watermarks, zero permanent image storage.
          </p>

          {/* Honest backend connectivity indicator */}
          {status && (
            <div className="mt-5 flex justify-center">
              {status.configured ? (
                <div className="inline-flex items-center gap-2 rounded-full border border-success/30 bg-success/8 px-3.5 py-1.5 text-xs font-semibold text-success">
                  <span className="h-2 w-2 rounded-full bg-success animate-pulse" />
                  Live API ready ({status.provider === "n8n" ? "n8n workflow" : "remove.bg API"}
                  {status.cloudinaryConfigured ? " + temp Cloudinary cleanup" : ""})
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setSetupOpen(true)}
                  className="inline-flex items-center gap-2 rounded-full border border-coral/35 bg-muted px-4 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-secondary cursor-pointer"
                >
                  <ServerCog className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                  <span>
                    Backend API not configured yet — <span className="text-coral underline">view setup env vars</span>
                  </span>
                </button>
              )}
            </div>
          )}
        </SectionReveal>

        {/* Hidden shared file picker */}
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
          className="sr-only"
          aria-label="Choose an image file to remove its background"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) loadFile(file);
            e.target.value = "";
          }}
        />

        {/* Workspace Card */}
        <SectionReveal delay={0.12} className="mt-10">
          <div className="rounded-[30px] border border-border bg-background p-4 sm:p-6 shadow-[0_24px_60px_-28px_rgba(227,82,82,0.28)]">
            <AnimatePresence mode="wait">
              {/* IDLE DROPZONE */}
              {phase === "idle" && (
                <motion.div
                  key="idle"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.28, ease: BGBAE_EASE }}
                  onDragEnter={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={(e) => {
                    e.preventDefault();
                    if (e.currentTarget === e.target) setIsDragging(false);
                  }}
                  onDrop={handleDrop}
                  onClick={() => inputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      inputRef.current?.click();
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label="Upload dropzone. Click, drag and drop, or press Enter to pick an image"
                  className={`group relative flex min-h-[340px] sm:min-h-[380px] cursor-pointer flex-col items-center justify-center rounded-[24px] border-2 border-dashed p-8 text-center transition-all duration-300 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-coral ${
                    isDragging
                      ? "border-coral bg-muted/90 scale-[1.01] shadow-[0_0_0_6px_rgba(227,82,82,0.12)]"
                      : "border-border bg-white hover:border-coral/60 hover:bg-muted/35"
                  }`}
                >
                  <motion.div
                    animate={
                      isDragging
                        ? { y: -8, scale: 1.08 }
                        : { y: [0, -5, 0], scale: 1 }
                    }
                    transition={
                      isDragging
                        ? BGBAE_SPRING
                        : { duration: 3.4, repeat: Infinity, ease: "easeInOut" }
                    }
                    className="mb-5 flex h-20 w-20 items-center justify-center rounded-3xl bg-brand-gradient text-white shadow-[0_18px_36px_-14px_rgba(227,82,82,0.55)]"
                  >
                    <UploadCloud className="h-9 w-9" aria-hidden="true" />
                  </motion.div>

                  <h3 className="text-xl sm:text-2xl font-bold text-foreground">
                    {isDragging ? "Drop your image right here!" : "Drop an image or tap to upload"}
                  </h3>
                  <p className="mt-2 max-w-md text-sm text-muted-foreground">
                    Supports JPG, JPEG, PNG, and WebP up to{" "}
                    <strong className="font-semibold text-foreground">10 MB</strong>. Works great on
                    mobile cameras too.
                  </p>

                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    <Button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        inputRef.current?.click();
                      }}
                      className="h-12 rounded-2xl bg-brand-gradient px-6 text-sm font-semibold text-white border-0 shadow-sm hover:opacity-95"
                    >
                      <ImagePlus className="h-4 w-4" aria-hidden="true" />
                      Choose image
                    </Button>
                    <span className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-3.5 py-2.5 text-xs font-medium text-muted-foreground">
                      <ClipboardPaste className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                      or press <kbd className="rounded bg-muted px-1.5 py-0.5 font-semibold text-foreground">Ctrl+V</kbd>
                    </span>
                  </div>

                  <p className="mt-6 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <ShieldCheck className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                    Validated client &amp; server-side · Images are never stored permanently
                  </p>
                </motion.div>
              )}

              {/* READY PREVIEW */}
              {phase === "ready" && selectedFile && originalUrl && (
                <motion.div
                  key="ready"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -12 }}
                  transition={{ duration: 0.32, ease: BGBAE_EASE }}
                  className="space-y-5"
                >
                  <div className="relative overflow-hidden rounded-2xl border border-border bg-white p-2">
                    <div className="aspect-[16/10] sm:aspect-[16/9] max-h-[440px] w-full overflow-hidden rounded-xl bg-muted/40 flex items-center justify-center">
                      <img
                        src={originalUrl}
                        alt={`Preview of ${selectedFile.name}`}
                        className="h-full w-full object-contain"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-foreground">
                        {selectedFile.name}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {formatBytes(selectedFile.size)}
                        {dimensions ? ` · ${dimensions.w} × ${dimensions.h} px` : ""}
                        {` · ${selectedFile.type || "image"}`}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => inputRef.current?.click()}
                        className="h-11 rounded-xl"
                      >
                        <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        Replace
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={handleReset}
                        className="h-11 rounded-xl text-muted-foreground hover:text-destructive"
                        aria-label="Remove selected image"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                      <motion.div
                        whileHover={{ scale: 1.02 }}
                        whileTap={{ scale: 0.97 }}
                        transition={BGBAE_SPRING}
                        className="flex-1 sm:flex-none"
                      >
                        <Button
                          type="button"
                          onClick={handleRemoveBackground}
                          className="h-11 w-full rounded-xl bg-brand-gradient px-6 text-sm font-semibold text-white border-0 shadow-[0_12px_28px_-12px_rgba(227,82,82,0.55)] hover:opacity-95"
                        >
                          <Sparkles className="h-4 w-4" aria-hidden="true" />
                          Remove background
                        </Button>
                      </motion.div>
                    </div>
                  </div>
                </motion.div>
              )}

              {/* PROCESSING STATE */}
              {phase === "processing" && originalUrl && (
                <motion.div
                  key="processing"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.28, ease: BGBAE_EASE }}
                  className="space-y-5"
                >
                  <div className="relative overflow-hidden rounded-2xl border border-coral/35 bg-white p-2">
                    <div className="relative aspect-[16/10] sm:aspect-[16/9] max-h-[440px] w-full overflow-hidden rounded-xl bg-muted/40 flex items-center justify-center">
                      <img
                        src={originalUrl}
                        alt="Processing image"
                        className="h-full w-full object-contain opacity-65 blur-[1px] transition-all"
                      />

                      {/* Animated coral scanning beam */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-0 h-1 bg-brand-gradient shadow-[0_0_24px_6px_rgba(227,82,82,0.45)] animate-scan-y"
                      />

                      {/* Shimmer wash */}
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-sweep"
                      />

                      {/* Floating processing pill */}
                      <div className="absolute inset-0 flex items-center justify-center p-4">
                        <div className="flex flex-col items-center gap-3 rounded-3xl border border-border bg-white/95 px-7 py-6 text-center shadow-[0_24px_50px_-20px_rgba(39,35,35,0.28)] backdrop-blur-md">
                          <div className="relative flex h-14 w-14 items-center justify-center">
                            <span className="absolute inset-0 rounded-full bg-coral/20 animate-ping" />
                            <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-brand-gradient text-white">
                              <Loader2 className="h-6 w-6 animate-spin" />
                            </span>
                          </div>
                          <div>
                            <p className="text-base font-bold text-foreground">
                              Removing background...
                            </p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              Sending securely through BgBae AI backend · {elapsedSec.toFixed(1)}s
                            </p>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => abortRef.current?.abort()}
                            className="mt-1 rounded-full"
                          >
                            <X className="h-3.5 w-3.5" />
                            Cancel
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}

              {/* SUCCESS RESULT */}
              {phase === "success" && originalUrl && result && (
                <motion.div
                  key="success"
                  initial={{ opacity: 0, clipPath: "inset(0% 100% 0% 0% round 20px)" }}
                  animate={{ opacity: 1, clipPath: "inset(0% 0% 0% 0% round 20px)" }}
                  transition={{ duration: 0.65, ease: BGBAE_EASE }}
                  className="space-y-4"
                >
                  {/* View mode + backdrop controls */}
                  <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex flex-wrap items-center gap-1 rounded-xl bg-muted p-1">
                      {(
                        [
                          { id: "slider", label: "Slider" },
                          { id: "cutout", label: "Cutout" },
                          { id: "original", label: "Original" },
                          { id: "side-by-side", label: "Side by Side", icon: Columns2 },
                        ] as const
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setViewMode(mode.id)}
                          className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                            viewMode === mode.id
                              ? "bg-white text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {"icon" in mode && <mode.icon className="h-3.5 w-3.5" />}
                          {mode.label}
                        </button>
                      ))}
                    </div>

                    {/* Preview background swatches */}
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold text-muted-foreground">
                        Preview bg:
                      </span>
                      <div className="flex items-center gap-1.5">
                        {BACKDROP_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setBackdrop(preset)}
                            title={preset.label}
                            aria-label={`Preview on ${preset.label} background`}
                            aria-pressed={backdrop.id === preset.id}
                            className={`h-6 w-6 rounded-full border transition-transform cursor-pointer ${preset.className} ${
                              backdrop.id === preset.id
                                ? "scale-110 border-coral ring-2 ring-coral/35"
                                : "border-border hover:scale-105"
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Viewport */}
                  <div className="overflow-hidden rounded-2xl border border-border bg-white p-2">
                    {viewMode === "slider" && (
                      <BeforeAfterSlider
                        beforeSrc={originalUrl}
                        afterSrc={result.blobUrl}
                        backdropClassName={backdrop.className}
                        aspectClassName="aspect-[16/10] max-h-[460px] w-full"
                      />
                    )}
                    {viewMode === "cutout" && (
                      <div
                        className={`aspect-[16/10] max-h-[460px] w-full rounded-xl flex items-center justify-center overflow-hidden ${backdrop.className}`}
                      >
                        <img
                          src={result.blobUrl}
                          alt="Background removed transparent PNG"
                          className="h-full w-full object-contain"
                        />
                      </div>
                    )}
                    {viewMode === "original" && (
                      <div className="aspect-[16/10] max-h-[460px] w-full rounded-xl bg-muted/40 flex items-center justify-center overflow-hidden">
                        <img
                          src={originalUrl}
                          alt="Original uploaded image"
                          className="h-full w-full object-contain"
                        />
                      </div>
                    )}
                    {viewMode === "side-by-side" && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-muted/40 flex items-center justify-center">
                          <img
                            src={originalUrl}
                            alt="Original uploaded image"
                            className="h-full w-full object-contain"
                          />
                          <span className="absolute top-2.5 left-2.5 rounded-full bg-foreground/75 px-2.5 py-0.5 text-[10px] font-semibold text-white">
                            Original
                          </span>
                        </div>
                        <div
                          className={`relative aspect-[4/3] overflow-hidden rounded-xl flex items-center justify-center ${backdrop.className}`}
                        >
                          <img
                            src={result.blobUrl}
                            alt="Background removed transparent PNG"
                            className="h-full w-full object-contain"
                          />
                          <span className="absolute top-2.5 left-2.5 rounded-full bg-white/95 border border-border px-2.5 py-0.5 text-[10px] font-semibold text-foreground">
                            Transparent PNG
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Download bar */}
                  <div className="flex flex-col gap-3 rounded-2xl border border-success/25 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-success/12 text-success">
                        <CheckCircle2 className="h-5 w-5" />
                      </span>
                      <div>
                        <p className="text-sm font-bold text-foreground">
                          Transparent PNG ready
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {result.downloadName} · {formatBytes(result.sizeBytes)}
                          {result.processingMs ? ` · ${(result.processingMs / 1000).toFixed(2)}s` : ""}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleReset}
                        className="h-11 rounded-xl"
                      >
                        New image
                      </Button>
                      <motion.div
                        whileHover={{ scale: 1.03 }}
                        whileTap={{ scale: 0.97 }}
                        transition={BGBAE_SPRING}
                      >
                        <Button
                          type="button"
                          onClick={handleDownload}
                          className="h-11 rounded-xl bg-brand-gradient px-6 text-sm font-semibold text-white border-0 shadow-[0_12px_28px_-12px_rgba(227,82,82,0.55)] hover:opacity-95"
                        >
                          <Download className="h-4 w-4" aria-hidden="true" />
                          Download PNG
                        </Button>
                      </motion.div>
                    </div>
                  </div>
                </motion.div>
              )}

              {/* ERROR STATE */}
              {phase === "error" && error && (
                <motion.div
                  key="error"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.28, ease: BGBAE_EASE }}
                  className="rounded-2xl border border-destructive/25 bg-white p-6 sm:p-8 text-center"
                >
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
                    <AlertCircle className="h-7 w-7" />
                  </div>
                  <h3 className="mt-4 text-lg font-bold text-foreground">
                    {error.code === "CONFIG_MISSING"
                      ? "Backend API credentials required"
                      : "Could not process this image"}
                  </h3>
                  <p className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">
                    {error.message}
                  </p>
                  <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-success/10 px-3 py-1 text-xs font-semibold text-success">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    No credits were consumed for this attempt
                  </p>

                  {error.missingEnvVars && error.missingEnvVars.length > 0 && (
                    <div className="mx-auto mt-4 max-w-md rounded-xl border border-border bg-muted/60 px-4 py-2.5 text-xs text-foreground">
                      Missing: <code className="font-semibold">{error.missingEnvVars.join(", ")}</code>
                    </div>
                  )}

                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    {error.code === "CONFIG_MISSING" && (
                      <Button
                        type="button"
                        onClick={() => setSetupOpen(true)}
                        className="h-11 rounded-xl bg-brand-gradient px-5 text-white border-0"
                      >
                        <ServerCog className="h-4 w-4" />
                        View setup guide
                      </Button>
                    )}
                    {selectedFile && error.code !== "INVALID_TYPE" && error.code !== "FILE_TOO_LARGE" && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={handleRemoveBackground}
                        className="h-11 rounded-xl"
                      >
                        <RefreshCw className="h-4 w-4" />
                        Retry
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => inputRef.current?.click()}
                      className="h-11 rounded-xl"
                    >
                      Choose another image
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={handleReset}
                      className="h-11 rounded-xl"
                    >
                      Reset
                    </Button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </SectionReveal>
      </div>

      <SetupGuideDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        missingEnvVars={error?.missingEnvVars ?? status?.missingEnvVars ?? []}
      />
    </section>
  );
}
