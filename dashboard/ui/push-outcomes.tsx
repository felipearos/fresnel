/** What the Notifications page and its phone form both say: a change's answer, and what a test alert did for each device (#872). */
import type { PushDeviceResult } from "../contracts";
import { cn } from "@/lib/utils";
import { AnswerLine } from "./command";
import { outcomeText } from "./push-model";
import { TONE_TEXT } from "./shell-parts";

/** The last answer, and what it is about: "here", "list", "test" or a device's id. */
export type Said = { where: string; line: { ok: boolean; text: string } | null } | null;

/** The answer when it is about `where`, or anywhere when that is left out. */
export function SaidAt({ said, where, about }: { said: Said; where?: string; /** Whose it is, when it stands away from its device. */ about?: string }) {
  if (said === null || said.line === null || (where !== undefined && said.where !== where)) return null;
  return (
    <AnswerLine answer={said} className={cn("text-xs [overflow-wrap:anywhere]", said.line.ok ? "text-muted-foreground" : TONE_TEXT.bad)}>
      {about === undefined ? said.line.text : `${about}: ${said.line.text}`}
    </AnswerLine>
  );
}

export type TestResult = Extract<PushDeviceResult, { action: "test" }>;

export function TestOutcomes({ tested }: { tested: TestResult }) {
  return (
    <AnswerLine answer={tested} className="text-xs break-words">
      <ul className="space-y-1">
        {tested.sent.map((outcome) => (
          <li key={outcome.id}>
            <span className="font-medium">{outcome.name}</span>{" "}
            <span className={outcome.outcome === "delivered" ? "text-muted-foreground" : TONE_TEXT.bad}>{outcomeText(outcome)}</span>
          </li>
        ))}
        {tested.skipped.map(({ id, why }) => (
          <li key={id}>
            <span className="font-medium">A device that cannot be used</span> <span className={TONE_TEXT.warn}>Skipped: {why}</span>
          </li>
        ))}
      </ul>
    </AnswerLine>
  );
}
