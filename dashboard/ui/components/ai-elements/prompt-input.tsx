import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ArrowUpIcon, LoaderCircleIcon } from "lucide-react";
import type { ComponentProps, KeyboardEvent } from "react";

/**
 * A prompt box in the shape agent chats share (ai-elements' PromptInput, T3
 * Code's composer): one rounded card holding the textarea and, under it, a
 * toolbar with the turn's settings on the left and the send button on the
 * right. The card, not the textarea, takes the focus ring, so the toolbar
 * reads as part of the same field.
 */
export const PromptInput = ({ className, ...props }: ComponentProps<"form">) => (
  <form
    className={cn(
      "w-full overflow-hidden rounded-2xl border border-input bg-card shadow-xs transition-[border-color,box-shadow]",
      "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30",
      "has-[textarea:disabled]:opacity-80",
      className,
    )}
    {...props}
  />
);

export type PromptInputTextareaProps = ComponentProps<"textarea"> & {
  /**
   * Called on Enter (without Shift) and on Ctrl/⌘+Enter; Shift+Enter keeps a
   * new line. On a touch screen plain Enter is a new line instead: a soft
   * keyboard has no Shift+Enter, so there the send button sends.
   */
  onSubmitKey?: () => void;
};

/** A touch screen as the primary pointer: no hardware Shift+Enter to reach for. */
const coarsePointer = (): boolean => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;

export const PromptInputTextarea = ({ className, onKeyDown, onSubmitKey, rows = 1, ...props }: PromptInputTextareaProps) => (
  <textarea
    data-slot="prompt-input-textarea"
    rows={rows}
    className={cn(
      "field-sizing-content block max-h-52 min-h-14 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-sm leading-relaxed outline-none",
      "placeholder:text-muted-foreground disabled:cursor-not-allowed",
      className,
    )}
    onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.key !== "Enter" || event.nativeEvent.isComposing) return;
      const modified = event.metaKey || event.ctrlKey;
      if (event.shiftKey && !modified) return;
      if (!modified && coarsePointer()) return;
      event.preventDefault();
      onSubmitKey?.();
    }}
    {...props}
  />
);

export const PromptInputToolbar = ({ className, ...props }: ComponentProps<"div">) => (
  <div className={cn("flex items-center justify-between gap-2 px-2 pb-2", className)} {...props} />
);

export const PromptInputTools = ({ className, ...props }: ComponentProps<"div">) => (
  <div className={cn("flex min-w-0 items-center gap-1.5", className)} {...props} />
);

export type PromptInputSubmitProps = ComponentProps<typeof Button> & {
  /** The agent is answering: the button spins, and stays unpressable. */
  busy?: boolean;
};

export const PromptInputSubmit = ({ className, busy = false, children, ...props }: PromptInputSubmitProps) => (
  <Button type="submit" size="icon" className={cn("size-8 shrink-0 rounded-full", className)} {...props}>
    {children ?? (busy ? <LoaderCircleIcon className="size-4 animate-spin" /> : <ArrowUpIcon className="size-4" />)}
  </Button>
);
