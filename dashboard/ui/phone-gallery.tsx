/**
 * The pieces every phone page is made of (#988), with an example of each form.
 * Part of the gallery of states (`states.tsx`), where `phone-width.e2e.test.ts`
 * measures and drives them before a page uses them.
 */
import { useState, type ReactNode } from "react";
import { Bot, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { IssueLink } from "./label";
import { RecordList, RecordRow, type RecordStatus } from "./record-row";
import { useDetailSheet } from "./use-detail-sheet";

/** Exactly 120 characters: two lines in the row, whole in the sheet. */
const LONG_TITLE = "Keep the streaming region of each member when the household moves to another country and back again within a short month";

interface Run {
  id: string;
  title: string;
  status: RecordStatus;
  minutes: number;
  /** An example of a sheet that is only read. */
  plain?: true;
}

const RUNS: readonly { heading: string; items: readonly Run[] }[] = [
  {
    heading: "Needs you",
    items: [
      { id: "long", title: LONG_TITLE, status: { tone: "bad", label: "Failed" }, minutes: 4 },
      { id: "plain", title: "Nightly backup of the shared store", status: { tone: "warn", label: "Late" }, minutes: 31, plain: true },
    ],
  },
  {
    heading: "Running",
    items: [
      { id: "index", title: "Rebuild the search index", status: { tone: "info", label: "Running" }, minutes: 12 },
      { id: "export", title: "Export the month's invoices", status: { tone: "info", label: "Running" }, minutes: 48 },
    ],
  },
  {
    heading: "Finished",
    items: ["Send the weekly summary", "Clean up old previews", "Refresh the exchange rates"].map((title, at) => ({
      id: `done-${at}`,
      title,
      status: { tone: "good" as const, label: "Passed" },
      minutes: 60 * (at + 2),
    })),
  },
];

/** The ticket the example links to: the demo's showcase project has it. */
const TICKET = 4160;

export function PhoneGallery() {
  return (
    <section id="phone-pieces" data-phone-gallery className="scroll-mt-6 space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Phone pieces</h2>
        <p className="text-sm text-muted-foreground">The row and the sheet that stand in for a table on a phone.</p>
      </div>
      <RowForms />
      <RunsExample />
      <FormExample />
    </section>
  );
}

function Example({ name, children }: { name: string; children: ReactNode }) {
  return (
    <figure className="space-y-2">
      <figcaption className="font-mono text-xs">{name}</figcaption>
      <div className="max-w-md overflow-hidden rounded-lg border">{children}</div>
    </figure>
  );
}

/** The forms that are not a tap: what a tap does is the next example's. */
function RowForms() {
  const tones = ["good", "warn", "bad", "info", "done", "quiet"] as const;
  return (
    <>
      <Example name="record row · a title and a bar">
        <RecordRow title="A row that opens nothing" bar={{ value: 0.7, label: "Used" }} />
      </Example>
      <Example name="record row · indented">
        <RecordRow title="The parent" facts={["2 children"]} />
        <RecordRow title="A child" facts={["one level in"]} indent={1} />
        <RecordRow title="A child of the child" facts={["two levels in"]} indent={2} />
      </Example>
      <Example name="record row · a strong title">
        <RecordRow title="A record nobody has read yet" strong facts={["ada", "4m"]} />
      </Example>
      <Example name="record row · the first fact gives way">
        <RecordRow
          title="A row whose last fact must be seen"
          firstGives
          facts={["a-loop-with-a-name-far-too-long-for-the-one-line-it-shares-with-the-rest", "#4160", "37m", <span className="text-status-bad">not delivered</span>]}
        />
        <RecordRow title="A row with that one fact alone" firstGives facts={["a-loop-with-a-name-far-too-long-for-the-one-line-it-has-all-to-itself"]} />
      </Example>
      <Example name="record row · every status">
        {tones.map((tone) => (
          <RecordRow key={tone} title={`A row whose status is ${tone}`} status={{ tone, label: tone }} facts={["ada"]} value="3h" />
        ))}
      </Example>
    </>
  );
}

/** A grouped list over data that changes under the open sheet. */
function RunsExample() {
  const sheet = useDetailSheet("gallery-runs");
  const [reads, setReads] = useState(1);
  const [gone, setGone] = useState<readonly string[]>([]);
  const groups = RUNS.map((group) => ({ ...group, items: group.items.filter(({ id }) => !gone.includes(id)) }));
  const runs = groups.flatMap(({ items }) => items);
  const after = (id: string): string => runs[(runs.findIndex((run) => run.id === id) + 1) % runs.length]!.id;

  const detail = (run: Run): SheetRecord => ({
    title: run.title,
    body: (
      <div className="space-y-4">
        <DetailFields
          fields={[
            { label: "Status", value: run.status.label },
            { label: "Ticket", value: <span data-thumb-links><IssueLink repoUrl="https://github.com/acme/acme" issue={TICKET} /></span> },
            { label: "Read", value: `${reads} ${reads === 1 ? "time" : "times"}` },
            { label: "Started", value: `${run.minutes} minutes ago` },
            { label: "Branch", value: `ada/${run.id}-${"a-name-with-no-space-to-break-at-".repeat(4)}end` },
            ...Array.from({ length: 12 }, (_, at) => ({ label: `Step ${at + 1}`, value: "Passed in under a minute" })),
          ]}
        />
        <Button variant="outline" className="min-h-11 w-full justify-between" onClick={() => sheet.show("log")}>
          Read the log
          <ChevronRight aria-hidden />
        </Button>
      </div>
    ),
    foot: run.plain ? undefined : (
      <>
        <Button onClick={() => setReads(reads + 1)}>Refresh</Button>
        <Button variant="outline" onClick={() => sheet.open(after(run.id))}>
          Next
        </Button>
        <Button variant="outline" className="ml-auto" onClick={() => setGone([...gone, run.id])}>
          Take off the list
        </Button>
      </>
    ),
    views: {
      log: {
        title: `Log of ${run.title}`,
        body: (
          <ol className="space-y-1 font-mono text-xs">
            {Array.from({ length: 40 }, (_, at) => (
              <li key={at}>line {at + 1} of the log</li>
            ))}
          </ol>
        ),
      },
    },
  });

  return (
    <>
      <Example name="record row · every part, opening on its log">
        <RecordRow
          title="Sweep of every leftover checkout on both hosts, whose row opens straight on its log"
          status={{ tone: "info", label: "Running" }}
          facts={["ada", "#4160", "a fact that is long enough to be cut at the end of its one line"]}
          value="12m"
          leading={<Bot className="size-5" aria-hidden />}
          bar={{ value: 0.4, label: "Done" }}
          {...sheet.row("index")}
          onOpen={() => {
            sheet.open("index");
            sheet.show("log");
          }}
        />
      </Example>
      <Example name="record list · groups, Show all, and the sheet of each row">
        <RecordList
          groups={groups}
          first={4}
          itemKey={(run) => run.id}
          render={(run) => <RecordRow title={run.title} status={run.status} facts={["ada", `read ${reads}×`]} value={`${run.minutes}m`} {...sheet.row(run.id)} />}
        />
      </Example>
      <DetailSheet sheet={sheet} find={(id) => runs.find((run) => run.id === id) ?? null}>
        {detail}
      </DetailSheet>
    </>
  );
}

const FIELDS = ["Name", "Schedule", "Time zone", "Branch", "Model", "Owner"] as const;

/** A sheet that is a form: taller than what a keyboard leaves. */
function FormExample() {
  const sheet = useDetailSheet("gallery-form");
  return (
    <>
      <Example name="detail sheet · a form">
        <RecordRow title="Nightly review" facts={["every day at 03:00"]} status={{ tone: "quiet", label: "Paused" }} {...sheet.row("nightly")} />
      </Example>
      <DetailSheet sheet={sheet} find={() => "nightly"}>
        {() => ({
          title: "Edit Nightly review",
          form: true,
          body: (
            <div className="space-y-4">
              {FIELDS.map((name) => (
                <div key={name} className="space-y-1.5">
                  <Label htmlFor={`gallery-${name}`}>{name}</Label>
                  <Input id={`gallery-${name}`} className="h-11" />
                </div>
              ))}
              <div className="space-y-1.5">
                <Label htmlFor="gallery-prompt">Prompt</Label>
                <Textarea id="gallery-prompt" rows={5} />
              </div>
            </div>
          ),
          foot: (
            <>
              <Button className="flex-1" onClick={sheet.close}>
                Save
              </Button>
              <Button variant="outline" onClick={sheet.close}>
                Cancel
              </Button>
            </>
          ),
        })}
      </DetailSheet>
    </>
  );
}
