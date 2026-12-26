/**
 * The two lists of a project's Gates page, the required CI checks and the
 * files that block startup: what each one is and offers, for both widths.
 */
import type { ProjectSettingsView, SettingsSuggestionsView } from "../contracts";
import { cn } from "@/lib/utils";
import { gatesFormList, type FieldProblem, type SettingsDraft } from "./settings-form-model";
import { blockingFileOffers, listOffers } from "./settings-suggestions-model";

export interface GateList {
  key: "requiredChecks" | "refuseFiles";
  id: string;
  label: string;
  help: string;
  blurb: string;
  placeholder: string;
  mono: boolean;
  values: string[];
  saved: string[];
  /** Entries to add in a click: what the repository reports, or the usual ones. */
  offers: string[];
  offersLabel: string;
  problems: string[];
  onChange: (values: string[]) => void;
}

export function gateLists({
  view,
  draft,
  change,
  problems,
  readOnly,
  suggestions,
}: {
  view: ProjectSettingsView;
  draft: SettingsDraft;
  change: (update: (draft: SettingsDraft) => SettingsDraft) => void;
  problems: readonly FieldProblem[];
  readOnly: boolean;
  suggestions: SettingsSuggestionsView | null;
}): GateList[] {
  const list = (key: GateList["key"], rest: Omit<GateList, "key" | "values" | "saved" | "offers" | "problems" | "onChange">, offers: (values: string[]) => string[]): GateList => {
    const values = gatesFormList(draft.gates[key]);
    return {
      key,
      ...rest,
      values,
      saved: view.config?.[key] ?? [],
      offers: readOnly ? [] : offers(values),
      problems: problems.filter((problem) => problem.field.kind === key).map((problem) => problem.text),
      onChange: (next) => change((current) => ({ ...current, gates: { ...current.gates, [key]: next.join("\n") } })),
    };
  };
  return [
    list(
      "requiredChecks",
      {
        id: "settings-required-checks",
        label: "Required CI checks",
        help: "Check names (as GitHub shows them on a PR) that must be green before a loop's PR merges. A name nothing reports holds every hand-off.",
        blurb: "Must be green before a loop's PR merges.",
        placeholder: "e.g. ci / test",
        mono: false,
        offersLabel: "Seen on recent PRs",
      },
      (values) => listOffers(suggestions?.checks ?? [], values),
    ),
    list(
      "refuseFiles",
      {
        id: "settings-refuse-files",
        label: "Files that block startup",
        help: "Paths relative to the project root. If one exists, the loops refuse to start: such a file (an .env.local, say) would shadow the environment the harness injects.",
        blurb: "If one exists, loops refuse to start.",
        placeholder: "e.g. .env.local",
        mono: true,
        offersLabel: "Common",
      },
      (values) => blockingFileOffers(values, draft.setup.steps),
    ),
  ];
}

/** Whether the draft's list is not the saved one. */
export const listChanged = ({ values, saved }: GateList): boolean => values.length !== saved.length || values.some((value, index) => value !== saved[index]);

/** The names a tap adds. */
export function ListOffers({ list }: { list: GateList }) {
  const { offers, offersLabel, label, mono, values, onChange } = list;
  if (offers.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
      {offersLabel}:
      {offers.map((offer) => (
        <button
          key={offer}
          type="button"
          aria-label={`Add ${offer} to ${label}`}
          className={cn("rounded-sm px-1 underline underline-offset-2 hover:bg-muted hover:text-foreground max-md:min-h-8 max-md:px-2", mono && "font-mono")}
          onClick={() => onChange([...values, offer])}
        >
          {offer}
        </button>
      ))}
    </p>
  );
}
