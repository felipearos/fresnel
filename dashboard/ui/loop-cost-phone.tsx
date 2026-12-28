/**
 * What one loop cost, on a phone (#1011): four figures in two columns, then
 * its tasks and its models as rows. The tasks are the Usage page's own (#1036).
 */
import type { UsageReport } from "../contracts";
import { DetailFields, DetailSheet } from "./detail-sheet";
import { FIRST, Part, SectionText } from "./loop-sections-phone";
import { modelFields } from "./loop-sections-model";
import { RecordList, RecordRow } from "./record-row";
import { totalTokens } from "./spend-model";
import { DetailList, textRows } from "./spend-phone";
import { codexTokens, COST_NOTE } from "./usage";
import { compactTokens, usd } from "./usage-format";
import { PhoneTasks, PhoneTaskSheet } from "./usage-tables-phone";
import { useDetailSheet } from "./use-detail-sheet";
import type { TaskList } from "./use-task-list";

/** The Usage page's rows reach the edges of the screen; here they stand under a fold's title, as the other sections' do. */
const IN_A_FOLD = "[&_[data-page-bleed]]:mx-0! [&_[data-page-bleed]]:border-y-0! [&_[data-slot=record-row]]:px-3!";

export function PhoneLoopCost({ report, tasks, loop, repoUrl }: { report: UsageReport; tasks: TaskList; loop: string; repoUrl: string | null }) {
  const nowMs = Date.parse(report.generatedAt);
  const spend = report.loops.find((entry) => entry.loop === loop);
  const models = spend?.models ?? [];
  const taskSheet = useDetailSheet("loop-task-costs");
  const modelSheet = useDetailSheet("loop-model-costs");
  const codex = codexTokens(models);
  const codexTotal = codex.input + codex.output + codex.cacheRead + codex.cacheWrite;
  return (
    <>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-3">
        {[
          ["Last 7 days", usd(spend?.last7d ?? 0)],
          ["All logs", usd(spend?.costUsd ?? 0)],
          ["Runs with a cost", String(spend?.runs ?? 0)],
          ["Unpriced tokens", compactTokens(spend?.unpricedTokens ?? 0)],
        ].map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-lg font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
      <Part title="Cost per task">
        <div className={tasks.slice.page.all === 0 ? "px-3" : IN_A_FOLD}>
          <PhoneTasks tasks={tasks} sheet={taskSheet} showLoop={false} nowMs={nowMs} />
        </div>
      </Part>
      <Part title="By model">
        {models.length === 0 ? (
          <SectionText>No model usage recorded.</SectionText>
        ) : (
          <RecordList
            groups={[{ items: models }]}
            first={FIRST}
            itemKey={({ model }) => model}
            render={(model) => (
              <RecordRow
                title={model.model}
                facts={[`${compactTokens(totalTokens(model))} tokens`]}
                value={model.costUsd === null ? "no cost reported" : <span className="text-sm font-medium text-foreground">{usd(model.costUsd)}</span>}
                {...modelSheet.row(model.model)}
              />
            )}
          />
        )}
      </Part>
      {codexTotal > 0 && (
        <div className="px-3">
          <DetailList
            title="Codex tokens"
            rows={textRows([
              { label: "Total", value: compactTokens(codexTotal) },
              { label: "Input (uncached)", value: compactTokens(codex.input) },
              { label: "Output", value: compactTokens(codex.output) },
              { label: "Cache read", value: compactTokens(codex.cacheRead) },
            ])}
          />
        </div>
      )}
      <SectionText className="text-xs">{COST_NOTE}</SectionText>
      <PhoneTaskSheet tasks={tasks} sheet={taskSheet} repoUrl={repoUrl} nowMs={nowMs} />
      <DetailSheet sheet={modelSheet} find={(key) => models.find(({ model }) => model === key) ?? null}>
        {(model) => ({ title: model.model, body: <DetailFields fields={modelFields(model)} /> })}
      </DetailSheet>
    </>
  );
}
