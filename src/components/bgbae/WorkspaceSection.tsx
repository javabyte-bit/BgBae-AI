import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  ArrowRightLeft,
  CheckCircle2,
  ClipboardPaste,
  Columns2,
  Download,
  ImagePlus,
  Layers,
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
import { apiErrorFromResponse, apiFetch } from "@/lib/api-client";
import { renderClientCompositeBlob } from "@/lib/client-composite";
import {
  DEFAULT_COMPOSITE_TRANSFORM,
  formatBytes,
  sanitizeCompositeFilename,
  sanitizeDownloadFilename,
  uint8ToBase64,
  validateImageFileMeta,
} from "@/lib/image-validation";
import { AIBackgroundGenerator } from "./AIBackgroundGenerator";
import { BeforeAfterSlider } from "./BeforeAfterSlider";
import { BGBAE_EASE, BGBAE_SPRING, SectionReveal } from "./motion";
import {
  ReplaceBackgroundEditor,
  type ReplaceCompositeResult,
} from "./ReplaceBackgroundEditor";
import { SetupGuideDialog } from "./SetupGuideDialog";
import { UploadSlotCard, type SelectedAsset } from "./UploadSlotCard";

export type WorkspaceMode = "remove-background" | "replace-background" | "generate-background";
type WorkspacePhase = "idle" | "ready" | "processing" | "success" | "error";
type ResultViewMode = "slider" | "cutout" | "original" | "side-by-side";

interface BackendStatus {
  configured: boolean;
  provider: "n8n" | "removebg" | "bria" | "rembg" | "knockout" | null;
  cloudinaryConfigured: boolean;
  compositingAvailable: boolean;
  compositingEngine: string | null;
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
}

const BACKDROP_PRESETS: BackdropPreset[] = [
  { id: "transparent", label: "Transparent", className: "checkerboard-subtle" },
  { id: "white", label: "Pure White", className: "bg-white" },
  { id: "cream", label: "Warm Cream", className: "bg-[#FFF2ED]" },
  { id: "coral", label: "Coral Studio", className: "bg-brand-gradient" },
  { id: "charcoal", label: "Dark Studio", className: "bg-[#272323]" },
];

const REMOVE_STAGES = [
  "Validating image",
  "Uploading securely",
  "Removing background",
  "Preparing transparent PNG",
];

const REPLACE_STAGES = [
  "Validating images",
  "Uploading images",
  "Removing original background",
  "Combining images with Sharp",
  "Preparing final output",
];

interface WorkspaceSectionProps {
  externalFile: { file: File; nonce: number } | null;
  onCreditsChanged?: () => void;
}

export function WorkspaceSection({ externalFile, onCreditsChanged }: WorkspaceSectionProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [mode, setMode] = useState<WorkspaceMode>("remove-background");
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);

  // Mode A: single-image removal state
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

  // Mode B: two-image background replacement state
  const [replacePhase, setReplacePhase] = useState<WorkspacePhase>("idle");
  const [subjectAsset, setSubjectAsset] = useState<SelectedAsset | null>(null);
  const [backgroundAsset, setBackgroundAsset] = useState<SelectedAsset | null>(null);
  const [subjectError, setSubjectError] = useState<string | null>(null);
  const [backgroundError, setBackgroundError] = useState<string | null>(null);
  const [replaceResult, setReplaceResult] = useState<ReplaceCompositeResult | null>(null);
  const [replaceError, setReplaceError] = useState<ErrorState | null>(null);
  const [activeStageIdx, setActiveStageIdx] = useState(0);

  // Check real backend capability status (returns zero secrets)
  useEffect(() => {
    let active = true;
    apiFetch("/api/processing/capabilities")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setStatus({
          configured: Boolean(data.configured),
          provider: data.provider ?? null,
          cloudinaryConfigured: Boolean(data.cloudinaryConfigured),
          compositingAvailable: Boolean(data.compositingAvailable),
          compositingEngine: data.compositingEngine ?? null,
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

  // Track elapsed time (NO fake percentages)
  const isAnyProcessing = phase === "processing" || replacePhase === "processing";
  useEffect(() => {
    if (!isAnyProcessing) {
      setElapsedSec(0);
      setActiveStageIdx(0);
      return;
    }
    const start = Date.now();
    const timer = window.setInterval(() => {
      const secs = (Date.now() - start) / 1000;
      setElapsedSec(secs);
      // Reflect honest coarse phase progression (never fake percentage!)
      if (replacePhase === "processing") {
        setActiveStageIdx(secs < 0.4 ? 0 : secs < 1.1 ? 1 : 2);
      } else {
        setActiveStageIdx(secs < 0.35 ? 0 : secs < 0.9 ? 1 : 2);
      }
    }, 120);
    return () => window.clearInterval(timer);
  }, [isAnyProcessing, replacePhase]);

  // Cleanup object URLs (keyed on the URL string itself — NOT the wrapper object —
  // so populating image dimensions never revokes a still-active preview URL!)
  const resultBlobUrl = result?.blobUrl ?? null;
  const subjectPreviewUrl = subjectAsset?.previewUrl ?? null;
  const backgroundPreviewUrl = backgroundAsset?.previewUrl ?? null;

  useEffect(() => {
    return () => {
      if (originalUrl) URL.revokeObjectURL(originalUrl);
    };
  }, [originalUrl]);

  useEffect(() => {
    return () => {
      if (resultBlobUrl) URL.revokeObjectURL(resultBlobUrl);
    };
  }, [resultBlobUrl]);

  useEffect(() => {
    return () => {
      if (subjectPreviewUrl) URL.revokeObjectURL(subjectPreviewUrl);
    };
  }, [subjectPreviewUrl]);

  useEffect(() => {
    return () => {
      if (backgroundPreviewUrl) URL.revokeObjectURL(backgroundPreviewUrl);
    };
  }, [backgroundPreviewUrl]);

  // Mode A: single file loader
  const loadSingleFile = useCallback((file: File) => {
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
    probe.onload = () => setDimensions({ w: probe.naturalWidth, h: probe.naturalHeight });
    probe.src = nextUrl;
  }, []);

  // Mode B: two-slot loader
  const loadAssetIntoSlot = useCallback((file: File, slot: "subject" | "background") => {
    const check = validateImageFileMeta({
      name: file.name,
      size: file.size,
      type: file.type,
    });

    if (!check.ok) {
      if (slot === "subject") {
        setSubjectError(check.message);
      } else {
        setBackgroundError(check.message);
      }
      toast.error(`${slot === "subject" ? "Subject" : "Background"}: ${check.message}`);
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    const asset: SelectedAsset = { file, previewUrl: nextUrl, dimensions: null };

    if (slot === "subject") {
      setSubjectError(null);
      setSubjectAsset((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return asset;
      });
    } else {
      setBackgroundError(null);
      setBackgroundAsset((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return asset;
      });
    }

    setReplaceResult(null);
    setReplaceError(null);
    setReplacePhase("ready");

    const probe = new Image();
    probe.onload = () => {
      const dims = { w: probe.naturalWidth, h: probe.naturalHeight };
      if (slot === "subject") {
        setSubjectAsset((prev) =>
          prev && prev.previewUrl === nextUrl ? { ...prev, dimensions: dims } : prev,
        );
      } else {
        setBackgroundAsset((prev) =>
          prev && prev.previewUrl === nextUrl ? { ...prev, dimensions: dims } : prev,
        );
      }
    };
    probe.src = nextUrl;
  }, []);

  // Accept file picked directly from Hero CTA
  useEffect(() => {
    if (externalFile) {
      setMode("remove-background");
      loadSingleFile(externalFile.file);
    }
  }, [externalFile, loadSingleFile]);

  // Ctrl+V clipboard paste support
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const pasted = item.getAsFile();
          if (!pasted) continue;
          e.preventDefault();
          if (mode === "remove-background") {
            loadSingleFile(pasted);
            toast.success("Image pasted into Remove Background workspace");
          } else if (mode === "replace-background" && !subjectAsset) {
            loadAssetIntoSlot(pasted, "subject");
            toast.success("Image pasted as Subject image");
          } else if (mode === "replace-background") {
            loadAssetIntoSlot(pasted, "background");
            toast.success("Image pasted as New Background image");
          }
          break;
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [mode, subjectAsset, loadSingleFile, loadAssetIntoSlot]);

  const canApplyGeneratedBackground = Boolean(
    (replaceResult && subjectAsset) ||
      (phase === "success" && result && selectedFile && originalUrl),
  );

  const handleApplyGeneratedBackground = async (file: File) => {
    const useExistingComposite = Boolean(replaceResult && subjectAsset);
    const cutoutUrl = useExistingComposite
      ? replaceResult!.subjectPngDataUrl
      : phase === "success" && result
        ? result.blobUrl
        : null;
    const currentSubject = useExistingComposite
      ? subjectAsset
      : selectedFile && originalUrl
        ? { file: selectedFile, previewUrl: originalUrl, dimensions }
        : null;

    if (!cutoutUrl || !currentSubject) {
      throw new Error("First create a cutout in Remove Background or Replace Background.");
    }

    const subjectPreviewUrl = useExistingComposite
      ? currentSubject.previewUrl
      : URL.createObjectURL(currentSubject.file);
    const backgroundUrl = URL.createObjectURL(file);
    let keepSubjectPreview = useExistingComposite;

    try {
      const composite = await renderClientCompositeBlob({
        subjectSrc: cutoutUrl,
        backgroundSrc: backgroundUrl,
        transform: DEFAULT_COMPOSITE_TRANSFORM,
        outputFormat: "png",
        jpegQuality: 92,
      });
      const compositeDataUrl = `data:${composite.mimeType};base64,${uint8ToBase64(new Uint8Array(await composite.blob.arrayBuffer()))}`;

      if (!useExistingComposite) {
        setSubjectAsset((previous) => {
          if (previous?.previewUrl) URL.revokeObjectURL(previous.previewUrl);
          return { file: currentSubject.file, previewUrl: subjectPreviewUrl, dimensions };
        });
        keepSubjectPreview = true;
      }
      setBackgroundAsset((previous) => {
        if (previous?.previewUrl) URL.revokeObjectURL(previous.previewUrl);
        return { file, previewUrl: backgroundUrl, dimensions: null };
      });
      setReplaceResult({
        compositeDataUrl,
        subjectPngDataUrl: cutoutUrl,
        width: composite.width,
        height: composite.height,
        mimeType: composite.mimeType,
        outputFormat: "png",
        downloadName: sanitizeCompositeFilename(currentSubject.file.name, "png"),
        processingMs: 0,
        compositeMs: 0,
        provider: "existing cutout",
        compositingEngine: "browser canvas",
      });
      setReplaceError(null);
      setSubjectError(null);
      setBackgroundError(null);
      setReplacePhase("success");
      setMode("replace-background");
      toast.success("Generated background applied to your existing cutout. No removal credits were used.");
    } catch (error) {
      URL.revokeObjectURL(backgroundUrl);
      if (!keepSubjectPreview) URL.revokeObjectURL(subjectPreviewUrl);
      throw error;
    }
  };

  const handleResetSingle = () => {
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

  const handleResetReplace = () => {
    abortRef.current?.abort();
    setReplacePhase("idle");
    setReplaceResult(null);
    setReplaceError(null);
    setSubjectError(null);
    setBackgroundError(null);
    setSubjectAsset((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setBackgroundAsset((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  };

  // Mode A request
  const handleRemoveBackground = async () => {
    if (!selectedFile) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setError(null);
    setPhase("processing");

    const formData = new FormData();
    formData.append("mode", "remove-background");
    formData.append("image", selectedFile);

    try {
      const response = await apiFetch("/api/processing/remove-background", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        const apiError = await apiErrorFromResponse(response);

        setPhase("error");
        setError(
          apiError.missingEnvVars.length > 0
            ? {
                code: apiError.code,
                message: apiError.message,
                missingEnvVars: apiError.missingEnvVars,
              }
            : { code: apiError.code, message: apiError.message },
        );
        onCreditsChanged?.();
        return;
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("image/png")) {
        setPhase("error");
        setError({
          code: "INVALID_OUTPUT",
          message: "The server did not return a transparent PNG image.",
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
      onCreditsChanged?.();
      setViewMode("slider");
      toast.success("Background removed! Your transparent PNG is ready.");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setPhase("ready");
        toast.info("Processing cancelled.");
        onCreditsChanged?.();
        return;
      }
      setPhase("error");
      setError({
        code: "NETWORK_ERROR",
        message: "Could not reach the background removal service. Please try again.",
      });
      onCreditsChanged?.();
    }
  };

  // Mode B request (1 AI API call + Sharp compositing!)
  const handleReplaceBackground = async () => {
    let valid = true;
    if (!subjectAsset) {
      setSubjectError("Please upload a subject image first.");
      valid = false;
    }
    if (!backgroundAsset) {
      setBackgroundError("Please upload a new background image first.");
      valid = false;
    }
    if (!valid || !subjectAsset || !backgroundAsset) {
      toast.error("Please upload both a subject image and a new background image.");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setReplaceError(null);
    setReplacePhase("processing");
    setActiveStageIdx(0);

    const formData = new FormData();
    formData.append("mode", "replace-background");
    formData.append("subject", subjectAsset.file);
    formData.append("background", backgroundAsset.file);
    formData.append("outputFormat", "png");
    formData.append("returnParts", "1");
    formData.append("scale", String(DEFAULT_COMPOSITE_TRANSFORM.scale));
    formData.append("offsetX", String(DEFAULT_COMPOSITE_TRANSFORM.offsetX));
    formData.append("offsetY", String(DEFAULT_COMPOSITE_TRANSFORM.offsetY));
    formData.append("rotation", String(DEFAULT_COMPOSITE_TRANSFORM.rotation));
    formData.append("shadowIntensity", String(DEFAULT_COMPOSITE_TRANSFORM.shadowIntensity));
    formData.append("shadowBlur", String(DEFAULT_COMPOSITE_TRANSFORM.shadowBlur));
    formData.append("brightness", String(DEFAULT_COMPOSITE_TRANSFORM.brightness));
    formData.append("contrast", String(DEFAULT_COMPOSITE_TRANSFORM.contrast));
    formData.append("tone", String(DEFAULT_COMPOSITE_TRANSFORM.tone));
    formData.append("warmth", String(DEFAULT_COMPOSITE_TRANSFORM.warmth));

    try {
      const response = await apiFetch("/api/processing/remove-background", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        const apiError = await apiErrorFromResponse(response);

        setReplacePhase("error");
        setReplaceError(
          apiError.missingEnvVars.length > 0
            ? {
                code: apiError.code,
                message: apiError.message,
                missingEnvVars: apiError.missingEnvVars,
              }
            : { code: apiError.code, message: apiError.message },
        );
        onCreditsChanged?.();
        return;
      }

      const data = (await response.json().catch(() => null)) as
        | (ReplaceCompositeResult & { ok: true })
        | null;

      if (!data) {
        setReplacePhase("error");
        setReplaceError({
          code: "PROCESSING_ERROR",
          message: "Could not replace background. No credits were consumed.",
        });
        onCreditsChanged?.();
        return;
      }

      setActiveStageIdx(REPLACE_STAGES.length - 1);
      setReplaceResult(data);
      setReplacePhase("success");
      onCreditsChanged?.();
      toast.success("Background replaced! You can now adjust position & size freely.");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setReplacePhase("ready");
        toast.info("Processing cancelled.");
        onCreditsChanged?.();
        return;
      }
      setReplacePhase("error");
      setReplaceError({
        code: "NETWORK_ERROR",
        message: "Network error while contacting the server. No credits were consumed.",
      });
      onCreditsChanged?.();
    }
  };

  const handleDownloadSingle = () => {
    if (!result) return;
    const anchor = document.createElement("a");
    anchor.href = result.blobUrl;
    anchor.download = result.downloadName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    toast.success(`Downloaded ${result.downloadName}`);
  };

  const handleDropSingle = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) loadSingleFile(file);
  };

  return (
    <section
      id="workspace"
      className="relative scroll-mt-20 py-16 sm:py-24 bg-white border-y border-border/80"
    >
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        {/* Heading and workspace setup status */}
        <SectionReveal className="text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-3.5 py-1 text-xs font-semibold text-coral">
            <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
            Live Studio Workspace
          </span>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl lg:text-[2.75rem]">
            Remove or replace backgrounds in{" "}
            <span className="text-brand-gradient">one studio</span>
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-base text-muted-foreground">
            Export a crisp transparent PNG or combine your isolated subject with any new background
            image — powered by a single AI API call and Sharp compositing on the server.
          </p>

          {status && (!status.configured || (!status.compositingAvailable && mode === "replace-background")) && (
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              {!status.configured && (
                <button
                  type="button"
                  onClick={() => setSetupOpen(true)}
                  className="inline-flex items-center gap-2 rounded-full border border-coral/35 bg-muted px-4 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-secondary cursor-pointer"
                >
                  <ServerCog className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                  <span>
                    Backend API not configured yet —{" "}
                    <span className="text-coral underline">view setup env vars</span>
                  </span>
                </button>
              )}
              {!status.compositingAvailable && mode === "replace-background" && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-destructive/25 bg-destructive/8 px-3.5 py-1.5 text-xs font-semibold text-destructive">
                  Sharp requires a Node.js runtime
                </span>
              )}
            </div>
          )}

          {/* Workspace modes */}
          <div className="mt-7 inline-flex flex-wrap items-center justify-center gap-1 rounded-2xl border border-border bg-background p-1.5 shadow-xs">
            {(
              [
                {
                  id: "remove-background",
                  label: "Remove Background",
                  icon: Sparkles,
                },
                {
                  id: "replace-background",
                  label: "Replace Background",
                  icon: Layers,
                  badge: "New",
                },
                {
                  id: "generate-background",
                  label: "Generate Background",
                  icon: ImagePlus,
                },
              ] as const
            ).map((tab) => {
              const isActive = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setMode(tab.id)}
                  className={`relative inline-flex items-center gap-2 rounded-xl px-4 sm:px-6 py-2.5 text-sm font-bold transition-colors cursor-pointer ${
                    isActive ? "text-white" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="workspace-mode-pill"
                      transition={{ type: "spring", stiffness: 420, damping: 32 }}
                      className="absolute inset-0 rounded-xl bg-brand-gradient shadow-[0_10px_22px_-10px_rgba(227,82,82,0.52)]"
                    />
                  )}
                  <tab.icon className="relative z-10 h-4 w-4" aria-hidden="true" />
                  <span className="relative z-10">{tab.label}</span>
                  {"badge" in tab && (
                    <span
                      className={`relative z-10 hidden sm:inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isActive ? "bg-white/25 text-white" : "bg-coral/12 text-coral"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </SectionReveal>

        {/* Hidden file input for Mode A */}
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
          className="sr-only"
          aria-label="Choose an image file to remove its background"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) loadSingleFile(file);
            e.target.value = "";
          }}
        />

        {/* Workspace Card */}
        <SectionReveal delay={0.1} className="mt-8">
          <div className="rounded-[30px] border border-border bg-background p-4 sm:p-6 shadow-[0_24px_60px_-28px_rgba(227,82,82,0.28)]">
            <AnimatePresence mode="wait">
              {/* ================= MODE A: REMOVE BACKGROUND ================= */}
              {mode === "remove-background" && (
                <motion.div
                  key="mode-remove"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.25, ease: BGBAE_EASE }}
                >
                  <AnimatePresence mode="wait">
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
                        onDrop={handleDropSingle}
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
                          {isDragging
                            ? "Drop your image right here!"
                            : "Drop an image or tap to upload"}
                        </h3>
                        <p className="mt-2 max-w-md text-sm text-muted-foreground">
                          Supports JPG, JPEG, PNG, and WebP up to{" "}
                          <strong className="font-semibold text-foreground">10 MB</strong>. Works
                          great on mobile cameras too.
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
                            or press{" "}
                            <kbd className="rounded bg-muted px-1.5 py-0.5 font-semibold text-foreground">
                              Ctrl+V
                            </kbd>
                          </span>
                        </div>

                        <p className="mt-6 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                          <ShieldCheck className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                          Validated in your browser and on the server · Images are never stored permanently
                        </p>
                      </motion.div>
                    )}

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
                              onClick={handleResetSingle}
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

                    {phase === "processing" && originalUrl && (
                      <motion.div
                        key="processing"
                        initial={{ opacity: 0, scale: 0.98 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.28, ease: BGBAE_EASE }}
                      >
                        <div className="relative overflow-hidden rounded-2xl border border-coral/35 bg-white p-2">
                          <div className="relative aspect-[16/10] sm:aspect-[16/9] max-h-[440px] w-full overflow-hidden rounded-xl bg-muted/40 flex items-center justify-center">
                            <img
                              src={originalUrl}
                              alt="Processing image"
                              className="h-full w-full object-contain opacity-65 blur-[1px]"
                            />
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-x-0 h-1 bg-brand-gradient shadow-[0_0_24px_6px_rgba(227,82,82,0.45)] animate-scan-y"
                            />
                            <div
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-white/35 to-transparent animate-sweep"
                            />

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
                                    {REMOVE_STAGES[Math.min(activeStageIdx, REMOVE_STAGES.length - 1)]}...
                                  </p>
                                  <p className="mt-0.5 text-xs text-muted-foreground">
                                    Processing securely on server · {elapsedSec.toFixed(1)}s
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

                    {phase === "success" && originalUrl && result && (
                      <motion.div
                        key="success"
                        initial={{ opacity: 0, clipPath: "inset(0% 100% 0% 0% round 20px)" }}
                        animate={{ opacity: 1, clipPath: "inset(0% 0% 0% 0% round 20px)" }}
                        transition={{ duration: 0.65, ease: BGBAE_EASE }}
                        className="space-y-4"
                      >
                        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex flex-wrap items-center gap-1 rounded-xl bg-muted p-1">
                            {(
                              [
                                { id: "slider", label: "Slider" },
                                { id: "cutout", label: "Cutout" },
                                { id: "original", label: "Original" },
                                { id: "side-by-side", label: "Side by Side", icon: Columns2 },
                              ] as const
                            ).map((vm) => (
                              <button
                                key={vm.id}
                                type="button"
                                onClick={() => setViewMode(vm.id)}
                                className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                                  viewMode === vm.id
                                    ? "bg-white text-foreground shadow-xs"
                                    : "text-muted-foreground hover:text-foreground"
                                }`}
                              >
                                {"icon" in vm && <vm.icon className="h-3.5 w-3.5" />}
                                {vm.label}
                              </button>
                            ))}
                          </div>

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
                                {result.processingMs
                                  ? ` · ${(result.processingMs / 1000).toFixed(2)}s`
                                  : ""}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={handleResetSingle}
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
                                onClick={handleDownloadSingle}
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
                            Missing:{" "}
                            <code className="font-semibold">
                              {error.missingEnvVars.join(", ")}
                            </code>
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
                          {selectedFile &&
                            error.code !== "INVALID_TYPE" &&
                            error.code !== "FILE_TOO_LARGE" && (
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
                            onClick={handleResetSingle}
                            className="h-11 rounded-xl"
                          >
                            Reset
                          </Button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              )}

              {/* ================= MODE B: REPLACE BACKGROUND ================= */}
              {mode === "replace-background" && (
                <motion.div
                  key="mode-replace"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.25, ease: BGBAE_EASE }}
                >
                  <AnimatePresence mode="wait">
                    {/* Two-image upload & ready state */}
                    {(replacePhase === "idle" || replacePhase === "ready") && (
                      <motion.div
                        key="replace-upload"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="space-y-5"
                      >
                        <div className="grid gap-4 md:grid-cols-2 lg:gap-5 relative">
                          <UploadSlotCard
                            stepLabel="Image 1 · Subject"
                            title="Subject Image"
                            description="The photo whose background will be removed by AI."
                            asset={subjectAsset}
                            errorMessage={subjectError}
                            accent="coral"
                            checkerboardPreview
                            onFileSelect={(file) => loadAssetIntoSlot(file, "subject")}
                            onRemove={() => {
                              setSubjectAsset((prev) => {
                                if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
                                return null;
                              });
                              setSubjectError(null);
                              if (!backgroundAsset) setReplacePhase("idle");
                            }}
                          />

                          {/* Center swap indicator badge (desktop) */}
                          <div
                            aria-hidden="true"
                            className="pointer-events-none hidden md:flex absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10 h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-brand-gradient text-white shadow-md"
                          >
                            <ArrowRightLeft className="h-4 w-4" />
                          </div>

                          <UploadSlotCard
                            stepLabel="Image 2 · Backdrop"
                            title="New Background Image"
                            description="The scene, texture, or color image placed behind your subject."
                            asset={backgroundAsset}
                            errorMessage={backgroundError}
                            accent="tangerine"
                            onFileSelect={(file) => loadAssetIntoSlot(file, "background")}
                            onRemove={() => {
                              setBackgroundAsset((prev) => {
                                if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
                                return null;
                              });
                              setBackgroundError(null);
                              if (!subjectAsset) setReplacePhase("idle");
                            }}
                          />
                        </div>

                        {/* Submit bar */}
                        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex items-start gap-2.5 text-xs text-muted-foreground">
                            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-coral" />
                            <span>
                              Only your <strong className="text-foreground">Subject Image</strong> is
                              sent to the AI API (1 credit max on success). Sharp combines both
                              images securely in memory on the server.
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                            {(subjectAsset || backgroundAsset) && (
                              <Button
                                type="button"
                                variant="ghost"
                                onClick={handleResetReplace}
                                className="h-11 rounded-xl"
                              >
                                Clear both
                              </Button>
                            )}
                            <motion.div
                              whileHover={{ scale: 1.02 }}
                              whileTap={{ scale: 0.97 }}
                              transition={BGBAE_SPRING}
                            >
                              <Button
                                type="button"
                                onClick={handleReplaceBackground}
                                className="h-12 rounded-2xl bg-brand-gradient px-7 text-sm font-semibold text-white border-0 shadow-[0_14px_30px_-12px_rgba(227,82,82,0.55)] hover:opacity-95"
                              >
                                <Layers className="h-4 w-4" aria-hidden="true" />
                                Replace background
                              </Button>
                            </motion.div>
                          </div>
                        </div>
                      </motion.div>
                    )}

                    {/* Processing stepper (no fake percentages!) */}
                    {replacePhase === "processing" && (
                      <motion.div
                        key="replace-processing"
                        initial={{ opacity: 0, scale: 0.98 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0 }}
                        className="rounded-2xl border border-coral/35 bg-white p-6 sm:p-10"
                      >
                        <div className="mx-auto max-w-md text-center">
                          <div className="relative mx-auto flex h-16 w-16 items-center justify-center">
                            <span className="absolute inset-0 rounded-full bg-coral/20 animate-ping" />
                            <span className="relative flex h-14 w-14 items-center justify-center rounded-full bg-brand-gradient text-white shadow-md">
                              <Loader2 className="h-7 w-7 animate-spin" />
                            </span>
                          </div>

                          <h3 className="mt-5 text-xl font-bold text-foreground">
                            Creating your new composite...
                          </h3>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Elapsed time: {elapsedSec.toFixed(1)}s · Processing securely on the server
                          </p>

                          {/* Honest stage checklist */}
                          <ul className="mt-6 space-y-2.5 text-left">
                            {REPLACE_STAGES.map((label, idx) => {
                              const done = idx < activeStageIdx;
                              const current = idx === activeStageIdx;
                              return (
                                <li
                                  key={label}
                                  className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 text-xs font-semibold transition-colors ${
                                    current
                                      ? "border-coral/40 bg-muted/70 text-foreground"
                                      : done
                                        ? "border-success/25 bg-success/6 text-success"
                                        : "border-border/70 bg-background text-muted-foreground"
                                  }`}
                                >
                                  {done ? (
                                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                                  ) : current ? (
                                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-coral" />
                                  ) : (
                                    <span className="h-4 w-4 shrink-0 rounded-full border border-border" />
                                  )}
                                  <span>{label}</span>
                                </li>
                              );
                            })}
                          </ul>

                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => abortRef.current?.abort()}
                            className="mt-6 rounded-full"
                          >
                            <X className="h-3.5 w-3.5" />
                            Cancel
                          </Button>
                        </div>
                      </motion.div>
                    )}

                    {/* Success: Live interactive composite editor */}
                    {replacePhase === "success" &&
                      replaceResult &&
                      subjectAsset &&
                      backgroundAsset && (
                        <ReplaceBackgroundEditor
                          result={replaceResult}
                          originalSubjectUrl={subjectAsset.previewUrl}
                          subjectFilename={subjectAsset.file.name}
                          backgroundUrl={backgroundAsset.previewUrl}
                          onResetAll={handleResetReplace}
                        />
                      )}

                    {/* Error state */}
                    {replacePhase === "error" && replaceError && (
                      <motion.div
                        key="replace-error"
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0 }}
                        className="rounded-2xl border border-destructive/25 bg-white p-6 sm:p-8 text-center"
                      >
                        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
                          <AlertCircle className="h-7 w-7" />
                        </div>
                        <h3 className="mt-4 text-lg font-bold text-foreground">
                          {replaceError.code === "CONFIG_MISSING"
                            ? "Backend API credentials required"
                            : replaceError.code === "RUNTIME_UNSUPPORTED"
                              ? "Sharp requires a Node.js server runtime"
                              : "Could not replace background"}
                        </h3>
                        <p className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">
                          {replaceError.message}
                        </p>
                        <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-success/10 px-3 py-1 text-xs font-semibold text-success">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          No credits were consumed for this attempt
                        </p>

                        {replaceError.missingEnvVars && replaceError.missingEnvVars.length > 0 && (
                          <div className="mx-auto mt-4 max-w-md rounded-xl border border-border bg-muted/60 px-4 py-2.5 text-xs text-foreground">
                            Missing:{" "}
                            <code className="font-semibold">
                              {replaceError.missingEnvVars.join(", ")}
                            </code>
                          </div>
                        )}

                        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                          {replaceError.code === "CONFIG_MISSING" && (
                            <Button
                              type="button"
                              onClick={() => setSetupOpen(true)}
                              className="h-11 rounded-xl bg-brand-gradient px-5 text-white border-0"
                            >
                              <ServerCog className="h-4 w-4" />
                              View setup guide
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => setReplacePhase("ready")}
                            className="h-11 rounded-xl"
                          >
                            Back to images
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={handleResetReplace}
                            className="h-11 rounded-xl"
                          >
                            Reset all
                          </Button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </motion.div>
              )}
            </AnimatePresence>
            <div className={mode === "generate-background" ? "block" : "hidden"}>
              <AIBackgroundGenerator
                canApplyBackground={canApplyGeneratedBackground}
                onApplyBackground={handleApplyGeneratedBackground}
              />
            </div>
          </div>
        </SectionReveal>
      </div>

      <SetupGuideDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        missingEnvVars={
          error?.missingEnvVars ?? replaceError?.missingEnvVars ?? status?.missingEnvVars ?? []
        }
      />
    </section>
  );
}
