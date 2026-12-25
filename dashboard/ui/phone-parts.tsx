/**
 * What a ticket and a pull request on a phone draw alike (#1015, #1016): a
 * titled part, a number that opens its ticket, and the one notice that stands
 * where the full read is missing.
 */
import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A number in a line of text that opens its ticket. Its underline says so: there is no hover here. */
export function NumberButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded-sm text-left underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      {children}
    </button>
  );
}

export function Part({ title, flush = false, children }: { title: string; /** Its rows bring their own padding. */ flush?: boolean; children: ReactNode }) {
  return (
    <section className={cn("border-t pt-2.5", flush ? "pb-0" : "px-4 pb-3")}>
      <h3 className={cn("text-xs font-medium text-muted-foreground", flush ? "px-4" : "pb-1.5")}>{title}</h3>
      {children}
    </section>
  );
}

/** Instead of the full read: why it is missing, and what to do. `message` null is the hosted dashboard, where nothing failed. */
export function UnreadNotice({
  what,
  parts,
  message,
  where,
  retry,
  busy,
}: {
  /** What could not be read, to start a sentence. */
  what: string;
  /** What the full read would have brought. */
  parts: string;
  message: string | null;
  /** The site that has it too; null with no address there. */
  where: string | null;
  retry: () => void;
  busy: boolean;
}) {
  if (message === null) {
    return (
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        {parts} are on the machine's own dashboard{where === null ? "." : `, and on ${where}.`}
      </p>
    );
  }
  return (
    <div className="flex items-center gap-2 border-t px-4 py-2 text-xs">
      <CircleAlert className="size-3.5 shrink-0 text-status-warn" aria-hidden />
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {what} could not be read in full: {message}
      </p>
      <Button variant="outline" className="h-11 shrink-0" onClick={retry} disabled={busy}>
        {busy ? "Trying…" : "Try again"}
      </Button>
    </div>
  );
}
