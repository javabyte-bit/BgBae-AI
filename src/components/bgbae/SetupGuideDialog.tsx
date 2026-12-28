import { Check, Copy, Server, ShieldAlert, Workflow } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface SetupGuideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  missingEnvVars: string[];
}

const ENV_SNIPPET = `# Only on the server (never prefix with VITE_)
# Option A (Recommended): n8n webhook workflow
N8N_WEBHOOK_URL=https://your-n8n-instance/webhook/bgbae-remove
N8N_WEBHOOK_SECRET=your-shared-secret

# Option B (Direct fallback): remove.bg server API key
REMOVE_BG_API_KEY=your_removebg_api_key

# Optional temporary image handling (removed automatically after each job)
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_cloudinary_api_key
CLOUDINARY_API_SECRET=your_cloudinary_api_secret

# Database & credit tracking (preserved existing Supabase integration)
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=your_publishable_key
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key`;

export function SetupGuideDialog({ open, onOpenChange, missingEnvVars }: SetupGuideDialogProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(ENV_SNIPPET);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl rounded-3xl border-border bg-white p-6 sm:p-7">
        <DialogHeader>
          <div className="mb-2 inline-flex h-10 w-10 items-center justify-center rounded-2xl bg-muted text-coral">
            <Workflow className="h-5 w-5" />
          </div>
          <DialogTitle className="text-xl font-bold text-foreground">
            Connect Live Background Removal Backend
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            BgBae AI never fakes background removal results or exposes API keys in the browser. Add
            your server environment variables to activate real processing via{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-foreground">
              /api/remove-background
            </code>
            .
          </DialogDescription>
        </DialogHeader>

        {missingEnvVars.length > 0 && (
          <div className="mt-2 flex items-start gap-2.5 rounded-2xl border border-coral/25 bg-coral/6 p-3.5 text-xs text-foreground">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-coral" />
            <div>
              <p className="font-semibold">Currently missing on this server:</p>
              <p className="mt-0.5 text-muted-foreground">{missingEnvVars.join(", ")}</p>
            </div>
          </div>
        )}

        <div className="mt-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Server className="h-3.5 w-3.5 text-coral" />
              Environment variables (.env / Lovable Secrets)
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={handleCopy}
              className="rounded-lg"
            >
              {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <pre className="overflow-x-auto rounded-2xl border border-border bg-[#272323] p-4 text-[11px] leading-relaxed text-[#FFFAF7]">
            <code>{ENV_SNIPPET}</code>
          </pre>
        </div>

        <div className="mt-4 rounded-2xl border border-border bg-muted/50 p-4 text-xs text-muted-foreground space-y-1.5">
          <p className="font-semibold text-foreground">n8n Webhook Contract</p>
          <p>
            Receives <code className="font-semibold text-foreground">POST multipart/form-data</code>{" "}
            with <code className="font-semibold text-foreground">image</code> (file),{" "}
            <code className="font-semibold text-foreground">filename</code>,{" "}
            <code className="font-semibold text-foreground">mimeType</code>, optional{" "}
            <code className="font-semibold text-foreground">imageUrl</code> (temporary Cloudinary
            URL), and header{" "}
            <code className="font-semibold text-foreground">X-BgBae-Secret</code>.
          </p>
          <p>
            Return either raw <code className="font-semibold text-foreground">image/png</code>{" "}
            binary, or JSON{" "}
            <code className="font-semibold text-foreground">{"{ resultUrl: \"https://...\" }"}</code>{" "}
            /{" "}
            <code className="font-semibold text-foreground">{"{ imageBase64: \"...\" }"}</code>.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
