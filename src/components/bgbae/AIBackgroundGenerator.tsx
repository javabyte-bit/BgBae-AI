import { Download, ImagePlus, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, apiJson, jsonRequest } from "@/lib/api-client";

const EXAMPLE_PROMPTS = [
  "Warm ivory studio backdrop with soft natural shadows and no objects",
  "Quiet coastal morning with pale blue water and a soft sand horizon",
  "Deep green botanical backdrop with gentle dappled sunlight",
];

type GenerateBackgroundResponse = {
  ok: true;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  imageDataUrl: string;
  imageSafety: {
    status: "unverified";
    userSafeMessage: string;
  };
};

interface AIBackgroundGeneratorProps {
  canApplyBackground: boolean;
  onApplyBackground: (file: File) => Promise<void>;
}

function imageDataUrlToFile(value: string, mimeType: GenerateBackgroundResponse["mimeType"]): File {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(value);
  if (!match || match[1] !== mimeType) throw new Error("The generated image could not be prepared.");
  const binary = atob(match[2]!);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const extension = mimeType === "image/jpeg" ? "jpg" : mimeType.split("/")[1];
  return new File([bytes], `bgbae-generated-background.${extension}`, { type: mimeType });
}

export function AIBackgroundGenerator({ canApplyBackground, onApplyBackground }: AIBackgroundGeneratorProps) {
  const [prompt, setPrompt] = useState("");
  const [generated, setGenerated] = useState<GenerateBackgroundResponse | null>(null);
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = async () => {
    const cleanPrompt = prompt.trim();
    if (cleanPrompt.length < 3 || cleanPrompt.length > 2048) {
      setError("Enter a description between 3 and 2,048 characters.");
      return;
    }

    setGenerating(true);
    setError(null);
    try {
      const response = await apiJson<GenerateBackgroundResponse>(
        "/api/ai/backgrounds/generate",
        {
          ...jsonRequest("POST", { prompt: cleanPrompt }),
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": crypto.randomUUID(),
          },
        },
      );
      if (
        response.ok !== true ||
        !["image/jpeg", "image/png", "image/webp"].includes(response.mimeType) ||
        !/^data:image\/(?:jpeg|png|webp);base64,/.test(response.imageDataUrl) ||
        response.imageSafety?.status !== "unverified" ||
        typeof response.imageSafety.userSafeMessage !== "string"
      ) {
        throw new Error("The image service returned an invalid response. Please try again.");
      }
      setGenerated(response);
    } catch (requestError) {
      setError(
        requestError instanceof ApiError || requestError instanceof Error
          ? requestError.message
          : "Could not generate a background. Please try again.",
      );
    } finally {
      setGenerating(false);
    }
  };

  const apply = async () => {
    if (!generated || !canApplyBackground || applying) return;
    setApplying(true);
    setError(null);
    try {
      await onApplyBackground(imageDataUrlToFile(generated.imageDataUrl, generated.mimeType));
    } catch (applyError) {
      setError(applyError instanceof Error ? applyError.message : "Could not apply this background.");
    } finally {
      setApplying(false);
    }
  };

  return (
    <section aria-labelledby="ai-background-title" className="space-y-5">
      <div className="rounded-2xl border border-border bg-white p-5 sm:p-6">
        <div className="flex items-center gap-2 text-coral">
          <Sparkles className="h-5 w-5" aria-hidden="true" />
          <h3 id="ai-background-title" className="text-lg font-bold text-foreground">AI Background Generator</h3>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          Describe a scene and create a background with AI. Applying it uses your existing cutout and does not run background removal again.
        </p>
        <label htmlFor="ai-background-prompt" className="mt-5 block text-sm font-semibold text-foreground">
          Describe your background
        </label>
        <Textarea
          id="ai-background-prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          maxLength={2048}
          rows={4}
          placeholder="Example: a warm ivory studio backdrop with soft natural shadows"
          className="mt-2 resize-y rounded-xl"
          disabled={generating}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          {EXAMPLE_PROMPTS.map((example) => (
            <button
              key={example}
              type="button"
              onClick={() => setPrompt(example)}
              disabled={generating}
              className="rounded-full border border-border bg-muted/50 px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-60"
            >
              {example}
            </button>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => void generate()} disabled={generating || prompt.trim().length < 3}>
            {generating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Sparkles className="mr-2 h-4 w-4" aria-hidden="true" />}
            {generating ? "Creating your background…" : generated ? "Regenerate background" : "Generate background"}
          </Button>
          <span className="text-xs text-muted-foreground">{prompt.length}/2,048</span>
        </div>
        {generating && (
          <p role="status" className="mt-4 text-sm text-muted-foreground">Creating an image from your description. This may take a little while.</p>
        )}
        {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
      </div>

      {generated && (
        <div className="rounded-2xl border border-border bg-white p-4 sm:p-5">
          <p role="note" className="mb-3 rounded-xl border border-amber-300/70 bg-amber-50 px-3 py-2 text-sm text-amber-950">
            {generated.imageSafety.userSafeMessage} Please review it before downloading or applying it.
          </p>
          <div className="overflow-hidden rounded-xl border border-border bg-muted/30">
            <img
              src={generated.imageDataUrl}
              alt={`AI generated background: ${prompt.trim()}`}
              className="max-h-[520px] w-full object-contain"
              width={generated.width}
              height={generated.height}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button type="button" onClick={() => void apply()} disabled={!canApplyBackground || applying}>
              {applying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <ImagePlus className="mr-2 h-4 w-4" aria-hidden="true" />}
              Apply Background
            </Button>
            <a
              href={generated.imageDataUrl}
              download={`bgbae-generated-background.${generated.mimeType === "image/jpeg" ? "jpg" : generated.mimeType.split("/")[1]}`}
              className="inline-flex h-10 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <Download className="mr-2 h-4 w-4" aria-hidden="true" />Download image
            </a>
            <Button type="button" variant="outline" onClick={() => void generate()} disabled={generating}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />Regenerate
            </Button>
          </div>
          {!canApplyBackground && (
            <p className="mt-3 text-xs text-muted-foreground">
              To apply this without another removal, first create a cutout in Remove Background. Your subject will stay intact.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
