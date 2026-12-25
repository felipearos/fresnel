/**
 * What the wide save bar and review (`settings.tsx`) and the phone's
 * (`settings-save-phone.tsx`) both draw: the lines of each change, a
 * proposal's answer and the problems of a field.
 */
import { ExternalLink } from "lucide-react";

import { cn } from "@/lib/utils";
import { CommandNotice } from "./command";
import type { CommandError } from "./command-model";
import type { ChangeRow, ProjectSaveNotice } from "./settings-form-model";
import { TONE_TEXT } from "./shell-parts";

/** A proposal's answer, kept until it is dismissed. */
export type Sent = { kind: "done"; notice: ProjectSaveNotice } | { kind: "refused"; error: CommandError };

/** `field` is the id of the input the problems are about, for one that does not say it is invalid itself. */
export function FieldError({ id, field, problems, tone = "bad" }: { id?: string; field?: string; problems: string[]; tone?: "bad" | "warn" }) {
  if (problems.length === 0) return null;
  return (
    <ul id={id} data-field-error={tone === "bad" ? (field ?? "") : undefined} className={cn("mt-1 space-y-0.5 text-xs", TONE_TEXT[tone])}>
      {[...new Set(problems)].map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

export function SentText({ sent }: { sent: Sent }) {
  if (sent.kind === "refused") {
    return (
      <div className={TONE_TEXT.bad}>
        Not proposed: <CommandNotice error={sent.error} />
      </div>
    );
  }
  return (
    <span className={cn("whitespace-pre-line", TONE_TEXT[sent.notice.tone])}>
      {sent.notice.text}{" "}
      {sent.notice.url && (
        <a className="inline-flex items-center gap-1 underline max-md:min-h-11" href={sent.notice.url} target="_blank" rel="noreferrer">
          Open the PR
          <ExternalLink className="size-3" />
        </a>
      )}
    </span>
  );
}

export function TooLongNote() {
  return (
    <p className={cn("mt-1.5 text-xs", TONE_TEXT.warn)}>
      Too long to send from the remote page (4 KB at most). Propose fewer changes at a time, or this edit from the local dashboard.
    </p>
  );
}

export function ChangeLines({ rows }: { rows: readonly ChangeRow[] }) {
  return rows.map((row) => (
    <div key={row.key} className="space-y-1">
      <p className="text-sm font-medium">{row.label}</p>
      {(row.removed.length > 0 || row.added.length > 0) && (
        <ul className="space-y-0.5 font-mono text-xs">
          {row.removed.map((line, index) => (
            <li key={`-${index}`} className={cn("break-all", TONE_TEXT.bad)}>
              - {line}
            </li>
          ))}
          {row.added.map((line, index) => (
            <li key={`+${index}`} className={cn("break-all", TONE_TEXT.good)}>
              + {line}
            </li>
          ))}
        </ul>
      )}
      {row.reordered && (
        // The order is part of the change (gates and steps run in it), so both orders show whole.
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            { title: "Order before", lines: row.before },
            { title: "Order after", lines: row.after },
          ].map(({ title, lines }) => (
            <div key={title} className="space-y-0.5">
              <p className="text-xs text-muted-foreground">{title}</p>
              <ol className="list-decimal space-y-0.5 pl-5 font-mono text-xs">
                {lines.map((line, index) => (
                  <li key={index} className="break-all">
                    {line}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}
    </div>
  ));
}
