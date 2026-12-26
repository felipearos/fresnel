/**
 * Which alerts one device gets (#873): the kinds and the projects, edited in
 * its row on the Notifications page. Any device's, not only the one in hand.
 * A phone edits them in a sheet (#1049), which keeps the draft itself.
 */
import { useEffect, useId, useState } from "react";

import type { PushChoices, PushDeviceView, PushKindView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Fold } from "./fold";
import { allProjects, choicePatch, type ChoiceDraft, type ChoicePatch, kindGroups, kindIsOn, newDraft, noProjectLeft, theseProjects, tickKind } from "./push-model";
import { DisabledTip } from "./tip";
import { holdDraft } from "./unsaved-text";

const ROW = "flex min-h-8 items-center gap-2 text-sm";
const THUMB_ROW = "flex min-h-11 items-center gap-3 text-sm";

interface EditingDraft {
  draft: ChoiceDraft;
  busy: boolean;
  onDraft: (draft: ChoiceDraft) => void;
}

function KindRows({ kinds, draft, busy, onDraft, row }: EditingDraft & { kinds: readonly PushKindView[]; row: string }) {
  return kinds.map((kind) => (
    <label key={kind.id} className={row}>
      <Checkbox checked={kindIsOn(kind, draft.after)} disabled={busy} onCheckedChange={(checked) => onDraft(tickKind(draft, kind.id, checked === true))} />
      {kind.name}
    </label>
  ));
}

function ProjectRows({ projects, noProject, draft, busy, onDraft, row }: EditingDraft & { projects: string[] | null; noProject: boolean; row: string }) {
  const radios = useId();
  const chosen = draft.after.projects;
  return (
    <>
      <label className={row}>
        <input type="radio" name={radios} className="accent-primary" checked={chosen === null} disabled={busy} onChange={() => onDraft(allProjects(draft))} />
        All projects, including new ones
      </label>
      <label className={row}>
        <input
          type="radio"
          name={radios}
          className="accent-primary"
          checked={chosen !== null}
          disabled={busy || projects === null}
          onChange={() => onDraft(theseProjects(draft))}
        />
        Only these projects
      </label>
      {projects === null && <p className="text-xs text-muted-foreground">The host's project list cannot be read, so none can be chosen now.</p>}
      {chosen !== null && projects !== null && (
        <div className="pl-6">
          {projects.map((id) => (
            <label key={id} className={row}>
              <Checkbox
                checked={draft.listed.includes(id)}
                disabled={busy}
                onCheckedChange={(checked) =>
                  onDraft(
                    theseProjects(
                      draft,
                      projects.filter((entry) => (entry === id ? checked === true : draft.listed.includes(entry))),
                    ),
                  )
                }
              />
              <span className="min-w-0 break-all">{id}</span>
            </label>
          ))}
          {noProject && <p className="text-xs text-muted-foreground">Choose at least one project.</p>}
        </div>
      )}
    </>
  );
}

export function ChoicesForm({
  device,
  choices,
  kinds,
  projects,
  busy,
  disabled,
  why,
  onSave,
  onClose,
}: {
  device: PushDeviceView;
  choices: PushChoices;
  kinds: PushKindView[];
  projects: string[] | null;
  busy: boolean;
  disabled: boolean;
  why: string | null;
  /** Whether it was saved, so a refusal leaves what was ticked. */
  onSave: (patch: ChoicePatch) => Promise<boolean>;
  onClose: () => void;
}) {
  // As it was when the form opened: a poll must not undo a tick, and only what was changed here is sent.
  const [draft, setDraft] = useState(() => newDraft(choices));

  const patch = choicePatch(kinds, draft.before, draft.after);
  const dirty = patch !== null;
  useEffect(() => (dirty ? holdDraft() : undefined), [dirty]);

  const noProject = noProjectLeft(patch);
  const canSave = dirty && !noProject && !busy && !disabled;
  const editing = { draft, busy, onDraft: setDraft, row: ROW };
  const group = (title: string, note: string, on: boolean) => (
    <fieldset className="min-w-0">
      <legend className="text-xs font-medium">
        {title} <span className="font-normal text-muted-foreground">{note}</span>
      </legend>
      <KindRows {...editing} kinds={kinds.filter((kind) => kind.on === on)} />
    </fieldset>
  );

  return (
    <form
      className="space-y-4 rounded-md border p-3"
      data-thumb-checks
      aria-label={`Alerts for ${device.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) void onSave(patch).then((saved) => saved && onClose());
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {group("Needs you", "on by default", true)}
        {group("For information", "off by default", false)}
      </div>
      <fieldset className="min-w-0">
        <legend className="text-xs font-medium">Projects</legend>
        <ProjectRows {...editing} projects={projects} noProject={noProject} />
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <DisabledTip why={why} disabled={!canSave}>
          <Button type="submit" size="sm" disabled={!canSave}>
            Save
          </Button>
        </DisabledTip>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** The same in a phone's sheet, whose foot has the buttons: a row for a thumb each, and what is only information folded away. */
export function ChoicesOnPhone({
  form,
  name,
  kinds,
  projects,
  noProject,
  onSubmit,
  ...editing
}: EditingDraft & { form: string; name: string; kinds: PushKindView[]; projects: string[] | null; noProject: boolean; onSubmit: () => void }) {
  return (
    <form
      id={form}
      aria-label={`Alerts for ${name}`}
      className="-mx-4 -my-3 divide-y [&_[data-slot=collapsible-trigger]]:px-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {kindGroups(kinds, editing.draft.after).map((group) => (
        <Fold key={group.id} memory={null} level={3} title={`${group.title} · ${group.count}`} startsOpen={group.id === "needs"}>
          <div className="px-4 pb-2">
            <KindRows {...editing} kinds={group.kinds} row={THUMB_ROW} />
          </div>
        </Fold>
      ))}
      <fieldset className="min-w-0 px-4 pt-3 pb-3">
        <legend className="float-left w-full text-sm font-medium">Projects</legend>
        <div className="clear-both">
          <ProjectRows {...editing} projects={projects} noProject={noProject} row={THUMB_ROW} />
        </div>
      </fieldset>
    </form>
  );
}
