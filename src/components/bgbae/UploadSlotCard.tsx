import { motion } from "framer-motion";
import { AlertCircle, ImagePlus, RefreshCw, Trash2, UploadCloud } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/image-validation";
import { BGBAE_SPRING } from "./motion";

export interface SelectedAsset {
  file: File;
  previewUrl: string;
  dimensions: { w: number; h: number } | null;
}

interface UploadSlotCardProps {
  stepLabel: string;
  title: string;
  description: string;
  asset: SelectedAsset | null;
  errorMessage?: string | null;
  accent?: "coral" | "tangerine";
  onFileSelect: (file: File) => void;
  onRemove: () => void;
  checkerboardPreview?: boolean;
}

export function UploadSlotCard({
  stepLabel,
  title,
  description,
  asset,
  errorMessage,
  accent = "coral",
  onFileSelect,
  onRemove,
  checkerboardPreview = false,
}: UploadSlotCardProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onFileSelect(file);
  };

  return (
    <div className="flex flex-col rounded-[24px] border border-border bg-white p-4 sm:p-5 shadow-[0_12px_30px_-22px_rgba(227,82,82,0.22)]">
      {/* Header */}
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
              accent === "coral"
                ? "bg-coral/12 text-coral"
                : "bg-tangerine/18 text-[#9E4E00]"
            }`}
          >
            {stepLabel}
          </span>
          <h3 className="mt-1.5 text-base font-bold text-foreground">{title}</h3>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>

      {/* Hidden file picker */}
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        className="sr-only"
        aria-label={`Upload ${title}`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFileSelect(file);
          e.target.value = "";
        }}
      />

      {!asset ? (
        <div
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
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
          aria-label={`${title} dropzone. Click, drag and drop, or press Enter to browse`}
          className={`flex min-h-[220px] flex-1 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-5 text-center transition-all duration-200 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-coral ${
            isDragging
              ? "border-coral bg-muted/90 scale-[1.01] shadow-[0_0_0_5px_rgba(227,82,82,0.12)]"
              : errorMessage
                ? "border-destructive/50 bg-destructive/4 hover:border-destructive"
                : "border-border bg-background hover:border-coral/60 hover:bg-muted/35"
          }`}
        >
          <motion.div
            animate={isDragging ? { y: -6, scale: 1.08 } : { y: 0, scale: 1 }}
            transition={BGBAE_SPRING}
            className={`mb-3.5 flex h-13 w-13 items-center justify-center rounded-2xl text-white shadow-sm ${
              accent === "coral"
                ? "bg-gradient-to-br from-[#E35252] to-[#FB7B52]"
                : "bg-gradient-to-br from-[#FB7B52] to-[#FC9E42]"
            }`}
          >
            <UploadCloud className="h-6 w-6" aria-hidden="true" />
          </motion.div>

          <p className="text-sm font-bold text-foreground">
            {isDragging ? "Drop image here" : "Drag & drop or browse"}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            JPG, JPEG, PNG, or WebP · Max 10 MB
          </p>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              inputRef.current?.click();
            }}
            className="mt-4 rounded-xl bg-white"
          >
            <ImagePlus className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
            Browse files
          </Button>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-3">
          <div
            className={`relative aspect-[4/3] w-full overflow-hidden rounded-2xl border border-border flex items-center justify-center ${
              checkerboardPreview ? "checkerboard-subtle" : "bg-muted/40"
            }`}
          >
            <img
              src={asset.previewUrl}
              alt={`${title}: ${asset.file.name}`}
              className="h-full w-full object-contain"
            />
          </div>

          <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2.5">
            <div className="min-w-0">
              <p className="truncate text-xs font-bold text-foreground">{asset.file.name}</p>
              <p className="text-[11px] text-muted-foreground">
                {formatBytes(asset.file.size)}
                {asset.dimensions ? ` · ${asset.dimensions.w} × ${asset.dimensions.h} px` : ""}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => inputRef.current?.click()}
                title={`Replace ${title}`}
                aria-label={`Replace ${title}`}
                className="rounded-lg bg-white"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={onRemove}
                title={`Remove ${title}`}
                aria-label={`Remove ${title}`}
                className="rounded-lg text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-xl border border-destructive/25 bg-destructive/8 px-3 py-2 text-xs text-destructive"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}
    </div>
  );
}
