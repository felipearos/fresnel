/** What a test alert did for each device (#872), as the Notifications page and its phone form both say it. */
import type { PushDeviceResult } from "../contracts";
import { AnswerLine } from "./command";
import { outcomeText } from "./push-model";
import { TONE_TEXT } from "./shell-parts";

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
