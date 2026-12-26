/**
 * The fields of the Test set's forms, and the words of a write's answer. The
 * desktop (`evals-set.tsx`) frames them in a card or under a row; a phone's
 * sheet (`evals-set-phone.tsx`) has the title and the button in its own places.
 */
import { Circle, CircleCheck, CircleDashed } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { EvalSetRowView, EvalSetWriteResult } from "../contracts";
import { CommandNotice, type useCommand } from "./command";
import { MAX_ARMS, MIN_NOISE_FLOOR_ARMS, type CaseAddForm, type CaseCheckForm, type CaseEditForm, type SetupStep } from "./evals-model";
import { Quiet } from "./label";

const Field = ({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) => (
  <label className={cn("flex flex-col gap-1 text-xs text-muted-foreground", className)}>
    <span>{label}</span>
    {children}
  </label>
);

/** A write's answer as the notice beside its button: the transport error, the CLI's refusal verbatim, or `done`. Results' "I disagree" (#876) answers the same way. */
export function writeNotice(result: Awaited<ReturnType<ReturnType<typeof useCommand>["send"]>>, refused: string, done: string): React.ReactNode {
  if (!result.ok) return <CommandNotice error={result.error} />;
  const value = result.value as EvalSetWriteResult | null;
  if (value !== null && !value.ok) return <span>{refused}: {value.why}</span>;
  return <span className="text-status-good">{done}</span>;
}

/** What Retire and Keep answer, at both widths. */
export const RETIRE_WORDS = { refused: "Not retired", done: "Retired. No run samples it from now on." };
export const keepWords = (row: Pick<EvalSetRowView, "saturation">): { refused: string; done: string } => {
  const runs = row.saturation?.window ?? 0;
  return { refused: "Not kept", done: `Kept. It is flagged again only after ${runs} more set run${runs === 1 ? "" : "s"} that every arm passes.` };
};

/** What a case is, over the form that adds one. */
export const CASE_ADD_INTRO = "A case is one or more merged PRs whose ticket a run replays. It is committed to the set with why it belongs.";

/** The add form's fields alone: `AddCaseCard` frames them on a page. */
export function CaseAddFields({ form, onChange }: { form: CaseAddForm; onChange: (form: CaseAddForm) => void }) {
  const set = (patch: Partial<CaseAddForm>) => onChange({ ...form, ...patch });
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Repository (owner/name)">
          <Input value={form.repo} onChange={(event) => set({ repo: event.target.value })} placeholder="acme/app" />
        </Field>
        <Field label="Merged PRs">
          <Input value={form.prs} onChange={(event) => set({ prs: event.target.value })} placeholder="2731, 2740" />
        </Field>
        <Field label="Tags (comma-separated)">
          <Input value={form.tags} onChange={(event) => set({ tags: event.target.value })} placeholder="ui, migration" />
        </Field>
      </div>
      <Field label="Reason">
        <Input value={form.reason} onChange={(event) => set({ reason: event.target.value })} placeholder="Why this case belongs in the set" />
      </Field>
      <Field label="Notes (optional)">
        <Textarea value={form.notes} onChange={(event) => set({ notes: event.target.value })} rows={2} />
      </Field>
    </>
  );
}

/** A case's tags and notes. */
export function CaseEditInputs({ form, notesKnown, onChange }: { form: CaseEditForm; notesKnown: boolean; onChange: (form: CaseEditForm) => void }) {
  return (
    <>
      <Field label="Tags (comma-separated)">
        <Input value={form.tags} onChange={(event) => onChange({ ...form, tags: event.target.value })} />
      </Field>
      <Field label="Notes">
        <Textarea value={form.notes} onChange={(event) => onChange({ ...form, notes: event.target.value })} rows={3} />
      </Field>
      {!notesKnown && <Quiet>Notes stay on the host for this project: a blank field leaves them as they are, and text typed here replaces them.</Quiet>}
    </>
  );
}

/** What a case is checked by: a test file or a command. */
export function CaseCheckInputs({ form, onChange, phone = false }: { form: CaseCheckForm; onChange: (form: CaseCheckForm) => void; phone?: boolean }) {
  const kind = (value: CaseCheckForm["kind"], label: string) => (
    <Button type="button" size="sm" className={cn(phone && "h-11 px-4")} variant={form.kind === value ? "secondary" : "ghost"} aria-pressed={form.kind === value} onClick={() => onChange({ ...form, kind: value })}>{label}</Button>
  );
  return (
    <>
      <div className="inline-flex gap-1">
        {kind("test", "Test file")}
        {kind("command", "Command")}
      </div>
      <Input
        value={form.value}
        onChange={(event) => onChange({ ...form, value: event.target.value })}
        aria-label={form.kind === "test" ? "Test file" : "Command"}
        placeholder={form.kind === "test" ? "src/feature.test.ts" : "bun test src/feature.test.ts"}
        className="font-mono"
      />
      <Quiet>Accepted only if it fails on the case's base and passes on its reference. Running it takes a few minutes.</Quiet>
    </>
  );
}

export const NOISE_FLOOR_ABOUT = "Identical arms on the live lineup replay every active case; how far they drift apart is the gap a later run must beat to count.";

/** How many identical arms measure the noise floor; NaN while the field is empty. */
export const NoiseArmsField = ({ arms, onChange }: { arms: number; onChange: (arms: number) => void }) => (
  <Field label={`Identical arms (${MIN_NOISE_FLOOR_ARMS}–${MAX_ARMS})`} className="w-40">
    <Input
      type="number"
      min={MIN_NOISE_FLOOR_ARMS}
      max={MAX_ARMS}
      step={1}
      value={Number.isNaN(arms) ? "" : arms}
      onChange={(event) => onChange(event.target.value === "" ? Number.NaN : Number(event.target.value))}
    />
  </Field>
);

/** How a step of the setup checklist stands. */
export const STEP_MARK: Record<SetupStep["state"], { Icon: typeof Circle; className: string }> = {
  done: { Icon: CircleCheck, className: "text-status-good" },
  partial: { Icon: CircleDashed, className: "" },
  todo: { Icon: Circle, className: "text-muted-foreground" },
};

export const StepIcon = ({ state }: { state: SetupStep["state"] }) => {
  const { Icon } = STEP_MARK[state];
  return <Icon aria-hidden="true" className="size-3.5" />;
};
