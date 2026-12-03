/**
 * The setup form's Tracker and Secrets sections (#161): each a list of the
 * Slot's connector cards, the chosen one opening its form under it. The
 * cards and forms are the ones the Add connector modal draws
 * (`connector-forms.tsx`); which card is chosen, and what choosing one does,
 * is `connector-cards-model.ts`.
 */
import { Ban, CheckCircle2, KeyRound, Ticket } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SetupDefaultsView } from "../contracts";
import { ConnectorTile, DopplerConnect, DotenvPicker, OnePasswordConnect, TrackerConnect } from "./connector-forms";
import { chooseSecrets, chooseTracker, SECRETS_CARDS, secretsChoice, TRACKER_CARDS, trackerChoice } from "./connector-cards-model";
import { FormSection } from "./form-section";
import type { SetupForm, TrackerDraft } from "./onboarding-model";
import { sectionAnchor } from "./setup-form-model";

type EnvFile = NonNullable<SetupDefaultsView["envFiles"]>[number];

/** The right-hand side of a card: chosen, choosable, or shown only. */
function ChoiceAction({ chosen, choosable, note, name, onChoose }: { chosen: boolean; choosable: boolean; note?: string; name: string; onChoose: () => void }) {
  if (chosen) {
    return (
      <Badge variant="secondary" className="text-[11px]">
        Chosen
      </Badge>
    );
  }
  if (!choosable) {
    return (
      <Badge variant="outline" className="text-[11px]" title={note}>
        {note ?? "Built in"}
      </Badge>
    );
  }
  return (
    <Button type="button" size="sm" variant="outline" aria-label={`Choose ${name}`} onClick={onChoose}>
      Choose
    </Button>
  );
}

export function TrackerSlotSection({
  draft,
  onDraft,
  saved,
  onSaved,
  repo,
  children,
}: {
  draft: TrackerDraft;
  /** Takes an update too, so an answer that lands later merges into the draft as it is then. */
  onDraft: React.Dispatch<React.SetStateAction<TrackerDraft>>;
  saved: boolean;
  onSaved: (saved: boolean) => void;
  /** The repository whose issues GitHub mode reads, as the form holds it. */
  repo: string;
  /** This section's validation problems, under its cards. */
  children?: React.ReactNode;
}) {
  const chosen = trackerChoice(draft);
  const choose = (kind: TrackerDraft["kind"]) => {
    if (kind === chosen) return;
    // Another tracker's connection is not this one's: its saved token does not count.
    onSaved(false);
    onDraft(chooseTracker(draft, kind));
  };

  return (
    <FormSection id={sectionAnchor("tracker")} title="Tracker" blurb="Where the loops find and claim tickets." icon={Ticket}>
      <div className="grid content-start gap-3">
        <ul className="grid gap-2" aria-label="Where this project's tickets live">
          {TRACKER_CARDS.map((card) => {
            const on = card.choice !== null && card.choice === chosen;
            return (
              <ConnectorTile
                key={card.id}
                id={card.id}
                name={card.name}
                slotTitle={card.slotTitle}
                action={
                  <ChoiceAction chosen={on} choosable={card.choice !== null} note={card.note} name={card.name} onChoose={() => card.choice !== null && choose(card.choice)} />
                }
              >
                {on && card.choice === "github" && (
                  <p className="flex items-center gap-2 text-sm">
                    <CheckCircle2 aria-hidden className="size-4 shrink-0 text-status-good" />
                    <span>
                      Using {repo.trim() === "" ? "this repository" : <code className="font-mono">{repo.trim()}</code>}'s GitHub issues through gh.
                    </span>
                  </p>
                )}
                {on && (card.choice === "linear" || card.choice === "jira") && (
                  <TrackerConnect key={card.choice} kind={card.choice} draft={draft} onDraft={onDraft} saved={saved} onSaved={onSaved} />
                )}
              </ConnectorTile>
            );
          })}
        </ul>
        {children}
      </div>
    </FormSection>
  );
}

export function SecretsSlotSection({
  form,
  edit,
  envFiles,
  children,
}: {
  form: SetupForm;
  edit: (patch: Partial<SetupForm>) => void;
  envFiles: readonly EnvFile[];
  /** This section's validation problems, under its cards. */
  children?: React.ReactNode;
}) {
  const chosen = secretsChoice(form.secretsRunner);
  return (
    <FormSection id={sectionAnchor("secrets")} title="Secrets" blurb="Where the loops' commands read their credentials from." icon={KeyRound}>
      <div className="grid content-start gap-3">
        {chosen === null && (
          // A runner the defaults name but the form does not offer goes on the PR as it is.
          <p className="text-xs text-muted-foreground">
            Keeps the defaults' <code className="font-mono">{form.secretsRunner}</code> runner unless you choose one below.
          </p>
        )}
        <ul className="grid gap-2" aria-label="Where the loops' secrets come from">
          {SECRETS_CARDS.map((card) => {
            const on = card.choice !== null && card.choice === chosen;
            return (
              <ConnectorTile
                key={card.id}
                id={card.id}
                name={card.name}
                slotTitle={card.slotTitle}
                mark={card.id === "none" ? <Ban aria-hidden className="size-5 shrink-0" /> : undefined}
                action={
                  <ChoiceAction chosen={on} choosable={card.choice !== null} note={card.note} name={card.name} onChoose={() => card.choice !== null && edit(chooseSecrets(card.choice))} />
                }
              >
                {on && card.choice === "none" && <p className="text-xs text-muted-foreground">The loops' commands run with no secrets added.</p>}
                {on && card.choice === "dotenv" && <DotenvPicker file={form.secretsFile} onFile={(secretsFile) => edit({ secretsFile })} envFiles={envFiles} />}
                {on && card.choice === "doppler" && (
                  <DopplerConnect
                    value={{ project: form.secretsProject, config: form.secretsConfig }}
                    onChange={(patch) =>
                      edit({
                        ...(patch.project !== undefined ? { secretsProject: patch.project } : {}),
                        ...(patch.config !== undefined ? { secretsConfig: patch.config } : {}),
                      })
                    }
                  />
                )}
                {on && card.choice === "1password" && (
                  <OnePasswordConnect
                    value={{ vault: form.secretsVault, item: form.secretsItem }}
                    onChange={(patch) =>
                      edit({
                        ...(patch.vault !== undefined ? { secretsVault: patch.vault } : {}),
                        ...(patch.item !== undefined ? { secretsItem: patch.item } : {}),
                      })
                    }
                  />
                )}
              </ConnectorTile>
            );
          })}
        </ul>
        {children}
      </div>
    </FormSection>
  );
}
