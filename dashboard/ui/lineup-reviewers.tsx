/**
 * The lineup editor's Reviewers section: the `reviewers` panel of each block
 * the sheet shows (the loop's own and the `default`), edited in the draft.
 *
 * Every edit is a whole new list handed to `onChange`; the editor writes it
 * into the draft with `withReviewers`, and the preview judges it like any
 * stage edit. The helpers that shape the list live in
 * `lineup-reviewers-model.ts`, tested on their own.
 */
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, CircleAlert, Plus, X } from "lucide-react";

import type { JsonObject, RuntimeSchema } from "../../lineup/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { HarnessMark, harnessName } from "./harness-marks";
import { effortName } from "./lineup-model";
import {
  MAX_REVIEWER_FALLBACK,
  MAX_REVIEWERS,
  REVIEW_AXES,
  addReviewer,
  moveReviewer,
  parseFallback,
  removeReviewer,
  reviewersOf,
  updateReviewer,
  axesOf,
  type ReviewerEntry,
  type ReviewerPatch,
} from "./lineup-reviewers-model";

/** The stage whose runner and effort rules a reviewer follows: it runs the correctness axis. */
const REVIEW_STAGE = "review.correctness";
const NO_EFFORT = "__none";

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export interface PanelBlock {
  /** The draft key the panel is written under: the loop's name, or `default`. */
  key: string;
  title: string;
  /** What runs when this block names no panel. */
  inherits: string;
}

export function ReviewersSection({
  blocks,
  draft,
  schema,
  efforts,
  problems,
  onChange,
}: {
  blocks: readonly PanelBlock[];
  draft: JsonObject;
  schema: RuntimeSchema;
  /** The effort levels offered, for a runner the schema passes an effort to. */
  efforts: (runner: string) => string[];
  /** The resolver's problems with a panel, any block's. */
  problems: readonly string[];
  onChange: (blockKey: string, entries: ReviewerEntry[] | null) => void;
}) {
  return (
    <section className="space-y-3 max-md:space-y-2" aria-label="Reviewers">
      <div>
        <h3 className="text-sm font-semibold">Reviewers</h3>
        <p className="text-xs text-muted-foreground">Who reviews each pull request before it ships, and on which axes.</p>
      </div>
      {blocks.map((block) => {
        const node = draft[block.key];
        const entries = isObject(node) ? reviewersOf(node) : null;
        return (
          <div key={block.key} className="border" role="group" aria-label={`${block.title} reviewers`}>
            <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs max-md:py-0.5">
              <span className="font-semibold">{block.title}</span>
              {entries === null ? (
                <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs" onClick={() => onChange(block.key, addReviewer([]))}>
                  <Plus className="size-3.5" />
                  Add a reviewers panel
                </Button>
              ) : (
                <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs" onClick={() => onChange(block.key, null)}>
                  <X className="size-3.5" />
                  Remove panel
                </Button>
              )}
            </div>
            {entries === null ? (
              <p className="px-3 py-2.5 text-xs text-muted-foreground max-md:py-1.5">No panel of its own: {block.inherits}.</p>
            ) : (
              <div className="divide-y">
                {entries.map((entry, index) => (
                  <ReviewerRow
                    key={index}
                    entry={entry}
                    index={index}
                    count={entries.length}
                    schema={schema}
                    efforts={efforts}
                    onPatch={(patch) => onChange(block.key, updateReviewer(entries, index, patch))}
                    onMove={(delta) => onChange(block.key, moveReviewer(entries, index, delta))}
                    onRemove={() => onChange(block.key, removeReviewer(entries, index))}
                  />
                ))}
                <div className="px-3 py-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1.5 text-xs"
                    disabled={entries.length >= MAX_REVIEWERS}
                    onClick={() => onChange(block.key, addReviewer(entries))}
                  >
                    <Plus className="size-3.5" />
                    {entries.length >= MAX_REVIEWERS ? `Add reviewer (at most ${MAX_REVIEWERS})` : "Add reviewer"}
                  </Button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {problems.length > 0 && (
        <div role="alert" className="flex items-start gap-2.5 border border-l-2 border-status-bad/35 border-l-status-bad bg-status-bad/[0.05] px-3 py-2.5 text-sm">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-status-bad" />
          <div className="min-w-0 space-y-1">
            <p className="font-semibold text-status-bad">These reviewers can't be saved yet</p>
            <ul className="list-disc space-y-1 pl-4 break-words text-muted-foreground">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

function ReviewerRow({
  entry,
  index,
  count,
  schema,
  efforts,
  onPatch,
  onMove,
  onRemove,
}: {
  entry: ReviewerEntry;
  index: number;
  count: number;
  schema: RuntimeSchema;
  efforts: (runner: string) => string[];
  onPatch: (patch: ReviewerPatch) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const runners = schema.runnersFor[REVIEW_STAGE] ?? schema.runners;
  // A runner the file names but the schema does not list is still shown, so the select never reads blank.
  const runnerChoices = entry.runner === "" || runners.includes(entry.runner) ? runners : [...runners, entry.runner];
  const effortChoices = efforts(entry.runner);
  const takesEffort = effortChoices.length > 0;
  const label = entry.name === "" ? `reviewer ${index + 1}` : entry.name;
  // The fallback list is parsed when the field is left, not per keystroke:
  // parsing "a," as it is typed would drop the comma under the cursor.
  const joined = (entry.fallback ?? []).join(", ");
  const [fallbackText, setFallbackText] = useState(joined);
  useEffect(() => setFallbackText(joined), [joined]);
  const toggleAxis = (axis: string) => {
    const axes = axesOf(entry);
    onPatch({ axes: axes.includes(axis) ? axes.filter((item) => item !== axis) : [...axes, axis] });
  };

  return (
    <div className="grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_9.5rem_minmax(0,1.4fr)_7.5rem_auto]">
      <Input aria-label={`Name of ${label}`} className="h-8 text-xs" value={entry.name} onChange={(event) => onPatch({ name: event.target.value })} />
      <Select value={entry.runner} onValueChange={(runner) => onPatch({ runner })}>
        <SelectTrigger aria-label={`Harness for ${label}`} className="h-8 text-xs">
          <SelectValue placeholder="Harness">
            {entry.runner !== "" && (
              <>
                <HarnessMark runner={entry.runner} className="size-3.5" />
                {harnessName(entry.runner)}
              </>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {runnerChoices.map((option) => (
            <SelectItem key={option} value={option}>
              <HarnessMark runner={option} className="size-3.5" />
              {harnessName(option)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input aria-label={`Model for ${label}`} className="h-8 text-xs" value={entry.model} onChange={(event) => onPatch({ model: event.target.value })} />
      {takesEffort || entry.effort !== undefined ? (
        <Select value={entry.effort ?? NO_EFFORT} onValueChange={(value) => onPatch({ effort: value === NO_EFFORT ? null : value })}>
          <SelectTrigger aria-label={`Effort for ${label}`} className="h-8 text-xs">
            <SelectValue>{entry.effort === undefined ? "Default" : effortName(entry.effort)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_EFFORT}>Default</SelectItem>
            {[...new Set([...effortChoices, ...(entry.effort !== undefined ? [entry.effort] : [])])].map((option) => (
              <SelectItem key={option} value={option}>
                {effortName(option)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="self-center px-2 text-xs text-muted-foreground">No effort</span>
      )}
      <div className="flex items-center gap-0.5">
        <Button type="button" variant="ghost" size="icon" className="size-7 max-md:size-8" aria-label={`Move ${label} up`} disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp className="size-3.5" />
        </Button>
        <Button type="button" variant="ghost" size="icon" className="size-7 max-md:size-8" aria-label={`Move ${label} down`} disabled={index === count - 1} onClick={() => onMove(1)}>
          <ArrowDown className="size-3.5" />
        </Button>
        <Button type="button" variant="ghost" size="icon" className="size-7 max-md:size-8" aria-label={`Remove ${label}`} onClick={onRemove}>
          <X className="size-3.5" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs sm:col-span-5">
        <span className="text-muted-foreground">Reviews for</span>
        {REVIEW_AXES.map((axis) => (
          <label key={axis} className="inline-flex items-center gap-1.5 max-md:min-h-8 max-md:min-w-8">
            <input type="checkbox" checked={axesOf(entry).includes(axis)} onChange={() => toggleAxis(axis)} />
            {axis}
          </label>
        ))}
        <label className="inline-flex min-w-0 flex-1 items-center gap-2 max-md:basis-full max-md:flex-col max-md:items-start max-md:gap-1">
          <span className="shrink-0 text-muted-foreground">Fallback</span>
          <Input
            aria-label={`Fallback models for ${label}`}
            className="h-7 text-xs max-md:h-8 max-md:placeholder:text-xs"
            placeholder={`up to ${MAX_REVIEWER_FALLBACK} model ids, comma-separated`}
            value={fallbackText}
            onChange={(event) => setFallbackText(event.target.value)}
            onBlur={() => {
              const next = parseFallback(fallbackText);
              if (JSON.stringify(next) !== JSON.stringify(entry.fallback ?? [])) onPatch({ fallback: next });
              else setFallbackText(joined);
            }}
          />
        </label>
      </div>
    </div>
  );
}
