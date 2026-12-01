/**
 * A list typed as chips: Enter or leaving the field adds what is typed as one
 * entry (commas included: see `chip-input-model.ts`), Backspace on an empty
 * field takes the last chip back, and each chip's X removes it. Used
 * where a form keeps a list of short names (check names, paths) that a
 * one-per-line textarea made easy to mistype.
 */
import { X } from "lucide-react";
import { useState } from "react";

import { cn } from "@/lib/utils";
import { chipsAfterCommit } from "./chip-input-model";

export function ChipInput({
  id,
  values,
  onChange,
  placeholder,
  mono = false,
  invalid = false,
}: {
  id?: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  mono?: boolean;
  /** Draws the field's border in the error tone, as an invalid Input does. */
  invalid?: boolean;
}) {
  const [typed, setTyped] = useState("");
  const add = (text: string) => {
    setTyped("");
    const next = chipsAfterCommit(values, text);
    if (next.length !== values.length) onChange(next);
  };
  return (
    <div
      className={cn(
        "flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border bg-transparent px-2 py-1.5 text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
        invalid && "border-destructive",
      )}
    >
      {values.map((value, index) => (
        <span
          // By position: the server does not forbid a repeated entry in a hand-written config.
          key={`${index}:${value}`}
          className={cn("inline-flex items-center gap-1 rounded-sm border bg-muted/40 py-0.5 pr-1 pl-2 text-xs", mono && "font-mono")}
        >
          {value}
          <button
            type="button"
            aria-label={`Remove ${value}`}
            className="inline-flex text-muted-foreground hover:text-foreground"
            onClick={() => onChange(values.filter((_, at) => at !== index))}
          >
            <X aria-hidden className="size-3" />
          </button>
        </span>
      ))}
      <input
        id={id}
        className={cn("min-w-32 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground", mono && "font-mono text-xs")}
        value={typed}
        placeholder={values.length === 0 ? placeholder : "Add…"}
        // A paste lands here as typed text, whole, and is committed as one entry.
        onChange={(event) => setTyped(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add(typed);
          } else if (event.key === "Backspace" && typed === "" && values.length > 0) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => add(typed)}
      />
    </div>
  );
}
