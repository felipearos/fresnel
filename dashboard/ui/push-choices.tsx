/**
 * Which alerts one device gets (#873): the kinds and the projects, edited in
 * its row on the Notifications page. Any device's, not only the one in hand.
 */
import { useEffect, useId, useState } from "react";

import type { PushChoices, PushDeviceView, PushKindView } from "../contracts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { choicePatch, kindIsOn, type ChoicePatch } from "./push-model";
import { DisabledTip } from "./tip";
import { holdDraft } from "./unsaved-text";

const ROW = "flex min-h-8 items-center gap-2 text-sm";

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
  const radios = useId();
  // As it was when the form opened: a poll must not undo a tick, and only what was changed here is sent.
  const [before] = useState<PushChoices>(choices);
  const [draft, setDraft] = useState<PushChoices>(before);
  /** The ticked projects, kept while "All projects" is chosen. */
  const [listed, setListed] = useState<string[]>(before.projects ?? []);

  const patch = choicePatch(kinds, before, draft);
  const dirty = patch !== null;
  useEffect(() => (dirty ? holdDraft() : undefined), [dirty]);

  // Only a list emptied here: a device whose projects all left the host can still change its kinds.
  const noProject = patch?.projects?.length === 0;
  const canSave = dirty && !noProject && !busy && !disabled;
  const list = (ids: string[]) => {
    setListed(ids);
    setDraft({ ...draft, projects: ids });
  };
  const group = (title: string, note: string, on: boolean) => (
    <fieldset className="min-w-0">
      <legend className="text-xs font-medium">
        {title} <span className="font-normal text-muted-foreground">{note}</span>
      </legend>
      {kinds
        .filter((kind) => kind.on === on)
        .map((kind) => (
          <label key={kind.id} className={ROW}>
            <Checkbox
              checked={kindIsOn(kind, draft)}
              disabled={busy}
              onCheckedChange={(checked) => setDraft({ ...draft, kinds: { ...draft.kinds, [kind.id]: checked === true } })}
            />
            {kind.name}
          </label>
        ))}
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
        <label className={ROW}>
          <input
            type="radio"
            name={radios}
            className="accent-primary"
            checked={draft.projects === null}
            disabled={busy}
            onChange={() => setDraft({ ...draft, projects: null })}
          />
          All projects, including new ones
        </label>
        <label className={ROW}>
          <input
            type="radio"
            name={radios}
            className="accent-primary"
            checked={draft.projects !== null}
            disabled={busy || projects === null}
            onChange={() => setDraft({ ...draft, projects: listed })}
          />
          Only these projects
        </label>
        {projects === null && <p className="text-xs text-muted-foreground">The host's project list cannot be read, so none can be chosen now.</p>}
        {draft.projects !== null && projects !== null && (
          <div className="pl-6">
            {projects.map((id) => (
              <label key={id} className={ROW}>
                <Checkbox
                  checked={listed.includes(id)}
                  disabled={busy}
                  onCheckedChange={(checked) => list(projects.filter((entry) => (entry === id ? checked === true : listed.includes(entry))))}
                />
                <span className="min-w-0 break-all">{id}</span>
              </label>
            ))}
            {noProject && <p className="text-xs text-muted-foreground">Choose at least one project.</p>}
          </div>
        )}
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
