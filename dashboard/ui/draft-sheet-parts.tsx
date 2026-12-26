/**
 * What the sheets of a gate (#1041) and of a worktree setup step (#1042) both
 * hold on a phone: the name, the command, and the rows of what the project's
 * files suggest adding.
 */
import { useState, type ReactNode } from "react";
import { Plus } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { commandText } from "./gates-phone-model";
import { kebabName } from "./settings-form-model";
import { FieldError } from "./settings-save-parts";
import { TONE_TEXT } from "./shell-parts";

interface FieldProps {
  id: string;
  value: string;
  problems: string[];
  onChange: (text: string) => void;
}

/** `children` goes between the field and its problems. */
export function NameField({ id, value, problems, onChange, autoFocus, children }: FieldProps & { autoFocus: boolean; children?: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Name</Label>
      <Input
        id={id}
        className="h-11 font-mono"
        autoFocus={autoFocus}
        autoComplete="off"
        autoCapitalize="none"
        value={value}
        placeholder="name"
        aria-invalid={problems.length > 0}
        aria-describedby={problems.length > 0 ? `${id}-error` : undefined}
        onChange={(event) => onChange(kebabName(event.target.value))}
      />
      {children}
      <FieldError id={`${id}-error`} problems={problems} />
    </div>
  );
}

/** A command wraps on a phone, and stays one line of text. `warnings` refuse nothing. */
export function CommandField({ id, value, problems, warnings = [], help, onChange }: FieldProps & { warnings?: string[]; help?: string }) {
  const notes = [problems.length > 0 && `${id}-error`, warnings.length > 0 && `${id}-warning`, help !== undefined && `${id}-help`].filter((note) => note !== false);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Command</Label>
      <Textarea
        id={id}
        className="min-h-11 resize-none font-mono [overflow-wrap:anywhere]"
        // For a browser that cannot size a field by its text, which ignores this where it can: about 30 letters fit a line.
        rows={Math.max(1, Math.ceil(value.length / 30))}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="done"
        value={value}
        placeholder="command"
        aria-invalid={problems.length > 0}
        aria-describedby={notes.length > 0 ? notes.join(" ") : undefined}
        onKeyDown={(event) => {
          // The keyboard's Done, not a line: but Enter also ends a word being composed.
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        onChange={(event) => {
          // A phone's keyboard may add the line without a key that says so.
          const command = commandText(event.target.value, (event.nativeEvent as InputEvent).inputType);
          if (command !== null) onChange(command);
        }}
      />
      <FieldError id={`${id}-error`} problems={problems} />
      <FieldError id={`${id}-warning`} tone="warn" problems={warnings} />
      {help !== undefined && (
        <p id={`${id}-help`} className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          {help}
        </p>
      )}
    </div>
  );
}

interface Offer {
  key: string;
  title: string;
  command: string;
  /** The button's name, for a screen reader. */
  label: string;
  /** What the line under the list calls it once it is added. */
  name: string;
}

/** What can be added, one tap each. The sheet stays, for the next one. */
export function OfferRows({ offers, heading, empty, onAdd }: { offers: readonly Offer[]; heading: string; empty: string; onAdd: (index: number) => void }) {
  const [added, setAdded] = useState<readonly string[]>([]);
  return (
    <div className="space-y-2">
      {offers.length > 0 ? (
        <>
          <p className="text-xs text-muted-foreground">{heading}</p>
          <ul className="-mx-4 divide-y border-y">
            {offers.map(({ key, title, command, label, name }, index) => (
              <li key={key}>
                <button
                  type="button"
                  aria-label={label}
                  className="flex min-h-14 w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted"
                  onClick={() => {
                    setAdded([...added, name]);
                    onAdd(index);
                  }}
                >
                  <Plus aria-hidden className={cn("size-4 shrink-0", TONE_TEXT.info)} />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium [overflow-wrap:anywhere]">{title}</span>
                    <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{command}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        added.length === 0 && <p className="text-sm text-muted-foreground">{empty}</p>
      )}
      {/* Always there: a screen reader speaks what changes in it, not what arrives with it. */}
      <p role="status" className={cn("text-xs [overflow-wrap:anywhere]", TONE_TEXT.good)}>
        {added.length > 0 && `Added ${added.join(", ")}.`}
      </p>
    </div>
  );
}
