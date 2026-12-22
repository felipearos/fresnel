import { Button } from "@/components/ui/button";
import { copyText } from "@/copy-text";
import { cn } from "@/lib/utils";
import { toast } from "@/toast";
import { CheckIcon, CopyIcon, XIcon } from "lucide-react";
import type { ComponentProps, HTMLAttributes } from "react";
import { memo, useEffect, useState } from "react";
import { Streamdown } from "streamdown";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: "user" | "assistant";
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group/message flex w-full flex-col gap-1.5",
      from === "user" ? "is-user ml-auto max-w-[85%] items-end" : "is-assistant",
      className
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({
  children,
  className,
  ...props
}: MessageContentProps) => (
  <div
    className={cn(
      "flex w-fit min-w-0 max-w-full flex-col gap-2 text-sm",
      "group-[.is-user]/message:rounded-2xl group-[.is-user]/message:rounded-br-md group-[.is-user]/message:border group-[.is-user]/message:bg-secondary group-[.is-user]/message:px-4 group-[.is-user]/message:py-2.5 group-[.is-user]/message:text-foreground",
      "group-[.is-assistant]/message:w-full group-[.is-assistant]/message:text-foreground",
      className
    )}
    {...props}
  >
    {children}
  </div>
);

/**
 * The quiet line under a message: when it was sent, how long it took, and
 * its actions. The actions stay out of the way until the message is hovered
 * or focused, as in T3 Code and Claude.
 */
export const MessageMeta = ({ className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex min-h-6 items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums",
      "group-[.is-user]/message:justify-end",
      className
    )}
    {...props}
  />
);

export const MessageActions = ({ className, ...props }: HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/message:opacity-100 group-hover/message:opacity-100 [@media(hover:none)]:opacity-100",
      className
    )}
    {...props}
  />
);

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

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

export const MessageResponse = memo(
  ({ className, ...props }: MessageResponseProps) => (
    <Streamdown
      className={cn(
        "size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        className
      )}
      {...props}
    />
  ),
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    nextProps.isAnimating === prevProps.isAnimating
);

MessageResponse.displayName = "MessageResponse";
