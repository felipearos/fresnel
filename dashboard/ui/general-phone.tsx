/**
 * A project's General settings on a phone (#1040): what is wrong with the
 * config, its two fields as rows, and the facts about the checkout in a closed
 * fold. The project's name, limit and repositories are `project-repos-phone.tsx`.
 */
import { TriangleAlert } from "lucide-react";

import type { ProjectSettingsView } from "../contracts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { Fold } from "./fold";
import { aboutFields } from "./general-phone-model";
import { SkeletonLines } from "./loading";
import { fieldSheet, RowGroup, RowsLoading, SettingRow, type FieldOfSheet } from "./setting-row";
import type { FieldProblem, SettingsDraft } from "./settings-form-model";
import type { SettingsModel } from "./settings-model";
import { TONE_TEXT } from "./shell-parts";
import type { DetailSheetControl } from "./use-detail-sheet";

type ProjectDraft = SettingsDraft["project"];

interface ConfigField extends FieldOfSheet {
  key: keyof ProjectDraft;
  edited: boolean;
}

interface GeneralPhoneProps {
  /** Whether the rows show. The sheet stays either way, so a phone turned on its side keeps an open one. */
  phone: boolean;
  /** Held by the page, whose save bar makes way for it. */
  sheet: DetailSheetControl;
  /** Null while the settings are not read yet. */
  view: ProjectSettingsView | null;
  model: SettingsModel | null;
  draft: SettingsDraft | null;
  /** The keys the draft changes. */
  changed: readonly string[];
  problems: readonly FieldProblem[];
  readOnly: boolean;
  change: (update: (draft: SettingsDraft) => SettingsDraft) => void;
}

/** The two fields of the config draft, or null until both it and the config are there. */
function configFields({ view, draft, changed, problems, readOnly, change }: GeneralPhoneProps): ConfigField[] | null {
  const config = view?.config ?? null;
  if (view === null || config === null || draft === null) return null;
  const field = (key: keyof ProjectDraft, rest: Pick<ConfigField, "id" | "label" | "saved" | "help" | "placeholder" | "mono">): ConfigField => ({
    key,
    ...rest,
    text: readOnly ? rest.saved : draft.project[key],
    // Locked, the row and its sheet both say what the loops read.
    edited: !readOnly && changed.includes(key),
    problems: readOnly ? [] : problems.filter((problem) => problem.field.kind === key).map((problem) => problem.text),
    onChange: readOnly ? null : (text) => change((current) => ({ ...current, project: { ...current.project, [key]: text } })),
  });
  return [
    field("displayName", {
      // Not the wide page's id: a phone turned on its side draws that field behind the sheet.
      id: "settings-display-name-sheet",
      label: "Display name",
      saved: config.displayName ?? view.project,
      placeholder: view.project,
      help: "It titles the intake page.",
    }),
    field("baseBranch", {
      id: "settings-base-branch-sheet",
      label: "Base branch",
      saved: config.baseBranch,
      mono: true,
      help: "Loops branch from it and open their PRs against it. A new one must already exist on origin.",
    }),
  ];
}

export function GeneralPhone(props: GeneralPhoneProps) {
  const { phone, sheet, view, model } = props;
  const fields = configFields(props);
  const find = (key: string): ConfigField | null | undefined => {
    if (fields !== null) return fields.find((field) => field.key === key) ?? null;
    // A config that broke under an open sheet has no such field any more; anything else is still being read.
    return view !== null && view.config === null ? null : undefined;
  };
  return (
    <>
      {phone && model !== null && model.fields === null && (
        <Alert className="bg-transparent">
          <TriangleAlert className={TONE_TEXT.warn} />
          <AlertTitle>The project config has problems</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-4 [overflow-wrap:anywhere]">
              {model.problems.map((problem, index) => (
                <li key={`${index}:${problem}`} className="whitespace-pre-wrap">
                  {problem}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {/* With a broken config there is no field to show, and the list above says why. */}
      {phone && (view === null || view.config !== null) && (
        <RowGroup title="Project config">
          {fields === null ? (
            <RowsLoading count={2} />
          ) : (
            // Marked as the config draft's: the save bar goes to a problem in these, not in the rows saved on their own.
            <div data-draft-rows className="divide-y">
              {fields.map((field) => (
                <SettingRow
                  key={field.key}
                  label={field.label}
                  value={field.text === "" ? (field.placeholder ?? "Empty") : field.text}
                  mono={field.mono}
                  edited={field.edited}
                  problem={field.problems.length > 0}
                  {...sheet.row(field.key)}
                />
              ))}
            </div>
          )}
        </RowGroup>
      )}
      <DetailSheet sheet={sheet} find={find}>
        {(field) => fieldSheet(field, sheet)}
      </DetailSheet>
    </>
  );
}

/** What is only read here, last and closed. */
export function AboutCheckout({ project, model }: { project: string; model: SettingsModel | null }) {
  return (
    <Fold memory={`${project}.settings-about`} title="About this checkout" level={3} className="-mx-4 border-y px-1">
      <div className="px-3 pb-3">
        {model === null ? (
          <SkeletonLines />
        ) : (
          <DetailFields fields={aboutFields(model).map(({ label, value, mono }) => ({ label, value: mono ? <span className="font-mono text-xs">{value}</span> : value }))} />
        )}
      </div>
    </Fold>
  );
}
