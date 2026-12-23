import { Button } from "@/components/ui/button";
import { copyText } from "@/copy-text";
import { cn } from "@/lib/utils";
import { toast } from "@/toast";
import { CheckIcon, CopyIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

// A module of its own: `message.tsx` brings the Markdown renderer, which the shell's first load must not carry.

/** Copy `text` to the clipboard, saying for a moment whether it worked. */
export function CopyButton({ text, label = "Copy", className }: { text: string; label?: string; className?: string }) {
  // null: nothing to say; false: the copy failed.
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const said = copied === null ? label : copied ? "Copied" : "Copy failed";
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      aria-label={said}
      title={said}
      className={cn("size-6 text-muted-foreground hover:text-foreground", className)}
      onClick={() =>
        void copyText(text).then((ok) => {
          setCopied(ok);
          // An icon alone does not say what went wrong, and a title shows only on hover.
          if (!ok) toast({ tone: "error", title: "Copy failed", key: "message-copy" });
        })
      }
    >
      {copied === null ? (
        <CopyIcon className="size-3.5" />
      ) : copied ? (
        <CheckIcon className="size-3.5" />
      ) : (
        <XIcon className="size-3.5" />
      )}
    </Button>
  );
}
