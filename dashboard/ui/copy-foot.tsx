/**
 * The action of a detail sheet whose record leaves the page as text: a
 * button as wide as the foot that copies it, and says over itself whether it
 * did. The sheet's body must show the same text, selectable, since that is the
 * way out when the copy is refused. A record with a better action has that one
 * first in the row, as `main`, and the copy steps back to an outline.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Check } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { copyText } from "./copy-text";

const COPIED_MS = 2000;

export function CopyFoot({
  text,
  label,
  main,
  variant = main === undefined ? "default" : "outline",
  onCopied,
}: {
  text: string;
  label: string;
  main?: ReactNode;
  /** For a foot whose main action stands outside this row. */
  variant?: "default" | "outline";
  onCopied?: () => void;
}) {
  const [tries, setTries] = useState(0);
  const [copied, setCopied] = useState<boolean | null>(null);
  // Only the good news goes by itself: a refusal asks for something, so it stays to be read.
  useEffect(() => {
    if (copied !== true) return;
    const timer = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied, tries]);

  const copy = () => {
    setCopied(null);
    setTries((count) => count + 1);
    void copyText(text).then((ok) => {
      setCopied(ok);
      if (ok) onCopied?.();
    });
  };

  return (
    <div className="w-full min-w-0">
      {/* Always there, so what comes into it is announced. */}
      <div role="status" className={cn("text-xs", copied !== null && "mb-2", copied === true ? "text-status-good" : "text-status-bad")}>
        {copied !== null && (
          // A new element for each try: the same words in the old one would not be spoken again.
          <p key={tries}>
            {copied && <Check aria-hidden className="mr-1 inline size-3.5 align-text-bottom" />}
            {copied ? "Copied" : "Copy failed. Select the text instead."}
          </p>
        )}
      </div>
      <div className="flex gap-2">
        {main}
        <Button type="button" variant={variant} className={cn("min-h-11", main === undefined ? "w-full" : "flex-auto")} onClick={copy}>
          {label}
        </Button>
      </div>
    </div>
  );
}
