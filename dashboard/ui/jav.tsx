/**
 * Jav, difficulty routing: whether loops pick by difficulty label, which
 * labels the triager applies, and which loop takes which label.
 *
 * A form over `GET /api/jav` and `POST /api/jav/save`. Edits are made to a
 * client-side copy through `jav-model.ts`; the save goes through the command
 * module and is judged by `models/jav.ts`, whose problem list is shown in full when
 * it refuses.
 */
import { useEffect, useState } from "react";
import { CircleAlert, Info, Plus, RotateCcw, Sparkles, TriangleAlert, X } from "lucide-react";

import type { JavConfigView, JavSaveResult, JavView } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DEFAULT_ROUTE,
  addLabel,
  idleLoops,
  javChangedCount,
  labelHint,
  needsTriager,
  removeLabel,
  sameConfig,
  setEnabled,
  starterConfig,
  starterLabels,
  strandedLabels,
  toggleRoute,
} from "./jav-model";
import { CommandNotice, LocalOnlyNote, useCommand } from "./command";
import { DirtyNote, SaveBanner } from "./rules-ui";
import type { CommandError } from "./command-model";
import { Loading } from "./loading";
import { useJav, useTimeFormat } from "./use-reads";
import { DisabledTip } from "./tip";

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; at: Date }
  | { kind: "failed"; problems: string[] }
  | { kind: "refused"; error: CommandError };

/** What "Who takes what" says above its table, the same before the routing is read as after. */
function RoutesIntro() {
  return (
    <p className="text-sm text-muted-foreground">
      Tick the labels each loop takes. A loop can take several; several loops can share one. A loop
      with no ticks of its own takes what <span className="font-mono">any other coder</span> takes.
      Only coders are listed: a triager or a CI doctor takes no frontier work, so it holds no route.
    </p>
  );
}

/**
 * The routing sheet before its read answers: the switch's card, both
 * sections' headings and what they say, the add-label field and the footer,
 * all disabled; placeholders only for what the read holds (on or off, the
 * labels, the loops and their ticks, where the routing is saved).
 */
function JavLoading() {
  return (
    <Loading label="Loading the routing…">
      {/* Disabled as a whole: nothing here is the routing yet, so nothing may be ticked or typed. */}
      <fieldset disabled className="pointer-events-none min-w-0 space-y-6">
        <div className="flex items-start gap-3 rounded-md border p-4">
          <Skeleton className="mt-0.5 size-4 shrink-0 rounded-[4px]" />
          <div className="flex-1 space-y-1.5">
            <span className="block text-sm font-medium">Route tickets by difficulty</span>
            <Skeleton className="h-3.5 w-full" />
            <Skeleton className="h-3.5 w-2/3" />
          </div>
        </div>

        <section className="space-y-3">
          <h3 className="text-sm font-medium">Difficulty labels</h3>
          <p className="text-sm text-muted-foreground">The GitHub labels your triager applies to ready-for-agent tickets.</p>
          <div className="flex flex-wrap gap-2">
            {["w-28", "w-32", "w-24"].map((width) => (
              <Skeleton key={width} className={`h-5 ${width} rounded-md`} />
            ))}
          </div>
          <div className="flex gap-2">
            <Input placeholder="difficulty:medium" className="max-w-xs font-mono" />
            <Button size="sm" variant="outline">
              <Plus />
              Add
            </Button>
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-medium">Who takes what</h3>
          <RoutesIntro />
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Loop</TableHead>
                {[0, 1, 2].map((column) => (
                  <TableHead key={column} className="text-center">
                    <Skeleton className="mx-auto h-3.5 w-24" />
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {["w-16", "w-12", "w-20", "w-28"].map((width) => (
                <TableRow key={width} className="hover:bg-transparent">
                  <TableCell>
                    <Skeleton className={`h-3.5 ${width}`} />
                  </TableCell>
                  {[0, 1, 2].map((column) => (
                    <TableCell key={column} className="text-center">
                      <Skeleton className="mx-auto size-4 rounded-[4px]" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>

        <div className="flex gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          <div className="flex-1 space-y-1.5 pt-0.5">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>

        <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
          <Button size="sm">Save routing</Button>
          <LocalOnlyNote route="/api/jav/save" />
          <Button size="sm" variant="ghost">
            <RotateCcw />
            Discard
          </Button>
        </div>
      </fieldset>
    </Loading>
  );
}

/**
 * `intake` is what the routing page cannot work out for itself: how many ready
 * tickets carry no difficulty label, and which loops could label them. Both
 * come from the dashboard feed the caller already polls — `models/jav.ts` knows the
 * roster but not the backlog, so asking it would need a tracker census per
 * page open.
 */
export function JavSettings({
  intake = { untriaged: null, triagers: [] },
  onDirtyChange,
}: {
  intake?: { untriaged: number | null; triagers: readonly string[] };
  onDirtyChange?: (dirty: number) => void;
} = {}) {
  const tf = useTimeFormat();
  // The read goes through the store (#614); the save goes through the command module (#621).
  const jav = useJav();
  const read = jav.read.state === "loading" ? null : jav.read.data;
  // Only a read that never landed replaces the form: a failed re-read after a save keeps it.
  const loadError = jav.read.state === "error" && jav.read.data === null ? jav.read.message : null;
  const [draft, setDraft] = useState<JavConfigView | null>(null);
  const [newLabel, setNewLabel] = useState("");
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  // The snapshot a save just replaced on the server: until the re-read lands,
  // it is not judged against the draft, so the page does not flash "Unsaved
  // changes" or the old routing's problems over a save that went through.
  const [superseded, setSuperseded] = useState<JavView | null>(null);
  const saving = useCommand("/api/jav/save");

  // Seeded per snapshot, not per render, so edits survive until a new read lands.
  useEffect(() => {
    if (read) setDraft(read.config);
  }, [read]);

  // At least 1 whenever the configs differ at all (a reorder counts no label or tick), so the note never says "no unsaved" over an enabled Save.
  // Judged exactly as `dirty` below (a failed re-read ends the wait too), so the note and the close guard never disagree with Save.
  const waiting = read !== null && read === superseded && jav.read.state !== "error";
  const changes = read && draft && !waiting && !sameConfig(draft, read.config) ? Math.max(1, javChangedCount(draft, read.config)) : 0;
  useEffect(() => onDirtyChange?.(changes), [changes, onDirtyChange]);

  if (loadError) {
    return (
      <Alert variant="destructive" className="bg-transparent">
        <CircleAlert />
        <AlertTitle>The routing could not be read</AlertTitle>
        <AlertDescription>
          <p className="whitespace-pre-wrap">{loadError}</p>
        </AlertDescription>
      </Alert>
    );
  }

  if (!read || !draft) return <JavLoading />;

  // A failed re-read keeps the superseded data as its last, so it must end the wait too, or Save would stay held.
  const pending = waiting;
  const dirty = !pending && !sameConfig(draft, read.config);
  const starter = starterLabels(draft, read.reserved);
  const edit = (next: JavConfigView) => {
    setDraft(next);
    if (save.kind !== "saving") setSave({ kind: "idle" });
  };
  const hint = labelHint(draft, read.reserved, newLabel);
  const stranded = draft.enabled ? strandedLabels(draft, read.loops) : [];
  const idle = draft.enabled ? idleLoops(draft, read.loops) : [];
  const noTriager = needsTriager(draft, intake);

  const submitLabel = () => {
    if (hint !== null || newLabel.trim() === "") return;
    edit(addLabel(draft, newLabel));
    setNewLabel("");
  };

  const commit = async () => {
    setSave({ kind: "saving" });
    const result = await saving.send<Partial<JavSaveResult>>({ config: draft });
    if (!result.ok) {
      setSave(result.error.kind === "Aborted" ? { kind: "idle" } : { kind: "refused", error: result.error });
      return;
    }
    // The route refuses an invalid routing with a 400 (above); a 2xx reading `valid: false` is held to the same list.
    const body = result.value ?? {};
    if (!body.valid) {
      setSave({ kind: "failed", problems: body.problems ?? ["the save answered nothing"] });
      return;
    }
    setSuperseded(read);
    setSave({ kind: "saved", at: new Date() });
    jav.reload();
  };

  return (
    <div className="space-y-6">
      {save.kind === "saved" && !dirty && (
        <SaveBanner notice={{ tone: "good", text: `Saved at ${tf.timeSeconds(save.at)}. Loops use it from their next ticket.` }} />
      )}
      {read.problems.length > 0 && !dirty && !pending && (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>This project's routing has problems, so every loop's pick is failing</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {read.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <label className="flex cursor-pointer items-start gap-3 rounded-md border p-4">
        <Checkbox
          className="mt-0.5"
          checked={draft.enabled}
          onCheckedChange={(checked) => edit(setEnabled(draft, checked === true, read.reserved))}
        />
        <span className="space-y-1">
          <span className="block text-sm font-medium">Route tickets by difficulty</span>
          <span className="block text-sm text-muted-foreground">
            {draft.enabled
              ? "Each loop picks only tickets carrying a label it takes. Tickets with none of these labels wait for triage."
              : "Off: every loop picks from the whole frontier. Labels and routes below are kept for when you turn it on."}
          </span>
        </span>
      </label>

      {draft.labels.length === 0 && starter.length > 0 && (
        <section className="space-y-2 border p-4">
          <h3 className="text-sm font-medium">Start from the usual labels</h3>
          <p className="text-sm text-muted-foreground">
            Adds{" "}
            {starter.map((label, index) => (
              <span key={label}>
                {index > 0 && (index === starter.length - 1 ? " and " : ", ")}
                <span className="font-mono">{label}</span>
              </span>
            ))}
            , taken by every coder through the <span className="font-mono">any other coder</span> row. To specialise a loop, tick
            the labels it should take on its own row: it then takes only those.
          </p>
          <Button size="sm" onClick={() => edit(starterConfig(draft, read.reserved))}>
            <Sparkles />
            Use {starter.map((label) => label.replace(/^difficulty:/, "")).join(" / ")}
          </Button>
        </section>
      )}

      <section className="space-y-3">
        <h3 className="text-sm font-medium">Difficulty labels</h3>
        <p className="text-sm text-muted-foreground">The GitHub labels your triager applies to ready-for-agent tickets.</p>
        <div className="flex flex-wrap gap-2">
          {draft.labels.length === 0 && <span className="text-sm text-muted-foreground">No labels yet.</span>}
          {draft.labels.map((label) => (
            <Badge key={label} variant="outline" className="gap-1 font-mono font-normal">
              {label}
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${label}`}
                className="size-auto rounded-sm border-0 text-muted-foreground hover:bg-transparent hover:text-foreground dark:hover:bg-transparent"
                onClick={() => edit(removeLabel(draft, label))}
              >
                <X className="size-3" />
              </Button>
            </Badge>
          ))}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submitLabel();
          }}
        >
          <Input
            value={newLabel}
            placeholder="difficulty:medium"
            className="max-w-xs font-mono"
            aria-invalid={hint !== null}
            onChange={(event) => setNewLabel(event.target.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={hint !== null || newLabel.trim() === ""}>
            <Plus />
            Add
          </Button>
        </form>
        {hint && <p className="text-xs text-status-bad">{hint}</p>}
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium">Who takes what</h3>
        <RoutesIntro />
        {draft.labels.length === 0 ? (
          <p className="text-sm text-muted-foreground">Add a label first.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Loop</TableHead>
                {draft.labels.map((label) => (
                  <TableHead key={label} className="text-center font-mono font-normal">
                    {label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...read.loops, DEFAULT_ROUTE].map((loop) => (
                <TableRow key={loop}>
                  <TableCell className={loop === DEFAULT_ROUTE ? "text-muted-foreground" : "font-mono"}>
                    {loop === DEFAULT_ROUTE ? "any other coder" : loop}
                  </TableCell>
                  {draft.labels.map((label) => (
                    <TableCell key={label} className="text-center">
                      <Checkbox
                        className="align-middle"
                        aria-label={`${loop} takes ${label}`}
                        checked={(draft.routes[loop] ?? []).includes(label)}
                        onCheckedChange={() => edit(toggleRoute(draft, loop, label))}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {(stranded.length > 0 || idle.length > 0 || noTriager) && (
          <Alert className="bg-transparent">
            <TriangleAlert />
            <AlertTitle>Check the routing</AlertTitle>
            <AlertDescription>
              <ul className="list-disc space-y-1 pl-4">
                {stranded.map((label) => (
                  <li key={label}>
                    No loop takes <span className="font-mono">{label}</span>, so it can't be saved like this.
                  </li>
                ))}
                {idle.map((loop) => (
                  <li key={loop}>
                    <span className="font-mono">{loop}</span> takes nothing and will wait idle.
                  </li>
                ))}
                {noTriager && (
                  <li>
                    {intake.untriaged} ready{" "}
                    {intake.untriaged === 1 ? "ticket carries" : "tickets carry"} no difficulty label, and this project
                    staffs no triager. With routing on, no coder takes them — add a loop with the{" "}
                    <span className="font-mono">triager</span> role, or label them by hand.
                  </li>
                )}
              </ul>
            </AlertDescription>
          </Alert>
        )}
      </section>

      {save.kind === "failed" && (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {save.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {save.kind === "refused" && (
        <Alert variant="destructive" className="bg-transparent">
          <CircleAlert />
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription>
            <div>
              <CommandNotice error={save.error} />
            </div>
          </AlertDescription>
        </Alert>
      )}

      <div className="flex gap-2 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <p>
          Loops read this on every pick, so a save applies from their next ticket without a restart. This is{" "}
          <span className="font-mono">{read.project}</span>'s block
          {read.own ? "" : " — it has none of its own yet, so saving gives it one"} in{" "}
          <span className="font-mono break-all">{read.path}</span>; other projects' routing is untouched.
        </p>
      </div>

      <div className="sticky bottom-0 -mx-4 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background px-4 py-3">
        <DisabledTip why={saving.why} disabled={!dirty || save.kind === "saving" || saving.disabled}>
          <Button
            size="sm"
            disabled={!dirty || save.kind === "saving" || saving.disabled}
            onClick={commit}
          >
            {save.kind === "saving" ? "Saving…" : "Save routing"}
          </Button>
        </DisabledTip>
        <LocalOnlyNote route="/api/jav/save" />
        <Button
          size="sm"
          variant="ghost"
          disabled={!dirty || save.kind === "saving"}
          onClick={() => {
            setDraft(read.config);
            setSave({ kind: "idle" });
          }}
        >
          <RotateCcw />
          Discard
        </Button>
        <DirtyNote dirty={dirty ? changes : 0} />
      </div>
    </div>
  );
}
