/**
 * The pieces every phone page is made of (#988), with an example of each form.
 * Part of the gallery of states (`states.tsx`), where the phone suite
 * (`demo/phone/gallery.e2e.test.ts`) measures and drives them before a page uses them.
 */
import { useParams } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { Bot, ChevronRight, House, Inbox, ListFilter } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ActionBar, BarPlaces } from "./bottom-bar";
import { DetailFields, DetailSheet, type SheetRecord } from "./detail-sheet";
import { FilterSheet, type FilterSheetProps } from "./filter-sheet";
import type { FilterGroup } from "./filter-sheet-model";
import { Fold, useFold } from "./fold";
import { IssueLink } from "./label";
import { SearchBox } from "./pager";
import { RecordList, RecordRow, type RecordStatus } from "./record-row";
import { goToPlace } from "./scroll-to-place";
import type { Tone } from "./shell-parts";
import { type Counter, SummaryStrip } from "./summary-strip";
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
        <p className="text-sm text-muted-foreground">The strip of counters, the fold, the filters, and the row and the sheet that stand in for a table on a phone.</p>
      </div>
      <StripForms />
      <FoldForms />
      <StripAndFold />
      <RowForms />
      <RunsExample />
      <GoneExample />
      <FormExample />
      <DockExample />
      <FilterExample name="filter sheet · none active" id="gallery-filters" first={NO_FILTER} />
      <FilterExample name="filter sheet · three active" id="gallery-filters-on" first={{ ...NO_FILTER, state: "failed", loops: ["ada", "bruno"], kind: "nightly" }} />
      <FilterExample name="filter sheet · a page in Spanish" id="gallery-filters-es" first={NO_FILTER} texts={SPANISH} names={SPANISH_NAMES} />
    </section>
  );
}

function Example({ name, id, children }: { name: string; id?: string; children: ReactNode }) {
  return (
    <figure id={id} className="space-y-2 outline-none">
      <figcaption className="font-mono text-xs">{name}</figcaption>
      <div className="max-w-md overflow-hidden rounded-lg border">{children}</div>
    </figure>
  );
}

/** What a page puts at the foot of the screen. Behind a button each, since they are drawn over the whole gallery. */
function DockExample() {
  const [actions, setActions] = useState(false);
  const [places, setPlaces] = useState(false);
  const [place, setPlace] = useState("home");
  return (
    <Example name="foot of the screen · on a phone" id="gallery-dock">
      <div data-thumb className="flex flex-wrap gap-2 p-3">
        <Button variant="outline" size="sm" aria-pressed={actions} onClick={() => setActions(!actions)}>
          Action bar
        </Button>
        <Button variant="outline" size="sm" aria-pressed={places} onClick={() => setPlaces(!places)}>
          Other places
        </Button>
      </div>
      {actions && (
        <ActionBar label="Actions of the example">
          <Button className="flex-1">Save</Button>
          <Button variant="outline" onClick={() => setActions(false)}>
            Discard
          </Button>
        </ActionBar>
      )}
      {places && (
        <BarPlaces
          label="Places of the example"
          places={[
            { id: "home", label: "Home", icon: House, current: place === "home", onTap: () => setPlace("home") },
            { id: "inbox", label: "Inbox", icon: Inbox, current: place === "inbox", onTap: () => setPlace("inbox"), mark: { count: 120, says: "120 waiting" } },
            { id: "views", label: "Views", icon: ListFilter, current: place === "views", onTap: () => setPlace("views") },
          ]}
        />
      )}
    </Example>
  );
}

const COUNTERS: readonly { label: string; tone?: Tone }[] = [
  { label: "need you", tone: "bad" },
  { label: "running", tone: "good" },
  { label: "waiting on CI", tone: "warn" },
  { label: "in review", tone: "info" },
  { label: "merged", tone: "done" },
  { label: "queued" },
  { label: "blocked", tone: "warn" },
  { label: "paused" },
  { label: "parked", tone: "neutral" },
  { label: "stale", tone: "warn" },
  { label: "on hold" },
  { label: "closed this week", tone: "good" },
];

/** The first `many` counters as filters, with a zero after them that must not show. Emptied, only the first counts anything. */
const filters = (many: number, full: boolean): Counter[] => [
  ...COUNTERS.slice(0, many).map((counter, at) => ({ ...counter, id: counter.label, count: full || at === 0 ? ((at * 7) % 40) + 3 : 0, filter: true as const })),
  { id: "zero", label: "of nothing", count: 0, filter: true },
];

function StripForms() {
  return (
    <>
      <FilterStrip name="summary strip · one counter" many={1} />
      <FilterStrip name="summary strip · five counters" many={5} />
      <FilterStrip name="summary strip · twelve counters" many={12} />
      <FilterStrip name="summary strip · a chosen counter" many={12} first="parked" />
      <RestStrip />
    </>
  );
}

/** The whole list has a counter of its own, last here: chosen at first, and the strip still starts at its start. */
function RestStrip() {
  const name = "summary strip · a counter of the whole list";
  const [chosen, setChosen] = useState<string | null>(null);
  return (
    <Example name={name}>
      <div className="p-3">
        <SummaryStrip label={name} counters={[...filters(5, true), { id: "all", label: "in all", count: 80, filter: true, rest: true }]} chosen={chosen ?? "all"} onChoose={setChosen} />
      </div>
    </Example>
  );
}

function FilterStrip({ name, many, first = null }: { name: string; many: number; first?: string | null }) {
  const [chosen, setChosen] = useState<string | null>(first);
  const [full, setFull] = useState(true);
  return (
    <Example name={name}>
      <div className="p-3">
        <SummaryStrip label={name} counters={filters(many, full)} chosen={chosen} onChoose={setChosen} />
      </div>
      {first !== null && (
        <Button variant="outline" className="mx-3 mb-3 min-h-11" onClick={() => setFull(!full)}>
          {full ? "Empty the counts" : "Fill the counts"}
        </Button>
      )}
    </Example>
  );
}

function FoldForms() {
  const rows = ["ada", "bruno", "carla"].map((loop) => <RecordRow key={loop} title={`Work of ${loop}`} facts={["an hour ago"]} />);
  return (
    <>
      <Example name="fold · closed">
        <Fold memory="gallery-closed" level={3} title="Support agents" count={3} summary="All idle, the last one worked an hour ago and had nothing left to do">
          {rows}
        </Fold>
      </Example>
      <Example name="fold · closed, no summary">
        <Fold memory="gallery-plain" level={3} title="Notes">
          {rows}
        </Fold>
      </Example>
      <Example name="fold · open">
        <Fold memory="gallery-open" level={3} title="Coders" count={3} summary="2 working" startsOpen>
          {rows}
        </Fold>
      </Example>
      <Example name="fold · a warning">
        <Fold memory="gallery-warn" level={3} title="Accounts" count={3} summary="1 is close to its limit" tone="warn">
          {rows}
        </Fold>
      </Example>
      <Example name="fold · a failure">
        <Fold memory="gallery-bad" level={3} title="Gates" count={3} summary="1 failed on main" tone="bad">
          {rows}
        </Fold>
      </Example>
    </>
  );
}

/** Counters that go somewhere: into a closed fold, to a place on the page, to another page. */
function StripAndFold() {
  const { project } = useParams({ from: "/p/$project/states" });
  const builds = useFold();
  const [asks, setAsks] = useState<readonly string[]>(["ask-1"]);
  return (
    <Example name="summary strip · its counters lead into a fold">
      <div className="p-3">
        <SummaryStrip
          label="Builds"
          counters={[
            { id: "failed", count: 1, label: "failed", tone: "bad", onJump: () => builds.reveal("gallery-failed-build") },
            { id: "builds", count: 30, label: "builds", onJump: () => builds.reveal() },
            { id: "records", count: 7, label: "records", onJump: () => goToPlace("gallery-records") },
            { id: "claims", count: 4, label: "claims", href: `/p/${encodeURIComponent(project)}/ownership` },
            { id: "retries", count: 6, value: "6/6", label: "Retries", tone: "warn", onJump: () => goToPlace("gallery-records") },
          ]}
        />
      </div>
      <Fold fold={builds} memory="gallery-builds" level={3} title="Builds" count={30} summary="1 failed" tone="bad">
        {Array.from({ length: 30 }, (_, at) => (
          <div key={at} id={at === 11 ? "gallery-failed-build" : undefined}>
            <RecordRow title={`Build ${at + 1}`} status={at === 11 ? { tone: "bad", label: "Failed" } : { tone: "good", label: "Passed" }} />
          </div>
        ))}
      </Fold>
      <Fold memory="gallery-asks" level={3} title="Questions" count={asks.length} summary="Opens again for a new one" needs={asks}>
        {asks.map((ask, at) => (
          <RecordRow key={ask} title={`Question ${at + 1}`} />
        ))}
      </Fold>
      <Button variant="outline" className="m-3 min-h-11" onClick={() => setAsks([...asks, `ask-${asks.length + 1}`])}>
        Ask something new
      </Button>
    </Example>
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
      <Example name="record row · a link to a page">
        <RecordRow title="A row that opens a page" href="/factory" facts={["ada"]} bar={{ value: 0.4, label: "Done" }} />
      </Example>
      <Example name="record row · a second line of the page's own">
        <RecordRow
          title="A row with a value at the right of line two"
          second={
            <span className="flex gap-1 text-xs leading-5 text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">ada</span>
              <span className="shrink-0">24-12</span>
            </span>
          }
        />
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
      <Example name="record row · line two on two lines">
        <RecordRow
          title="A row whose text says too little in one line"
          factLines={2}
          facts={["a question that takes more than the one line it would have, and more than the two it gets here, so that its end is cut with dots at the second"]}
        />
      </Example>
      <Example name="record row · all of line two">
        <RecordRow title="A row with no sheet to show the rest" factLines="all" facts={["a text that takes more than the one line it would have, and more than two, and is still not cut, since nothing else on the page would show how it ends"]} />
      </Example>
      <Example name="record row · all of the title">
        <RecordRow title="A row with no sheet either, and a title that takes more than the two lines it would have on a phone, and is still not cut, since nothing else on the page would show how it ends" wholeTitle facts={["Fixed by #4002"]} />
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
      <Example name="record list · groups, Show all, and the sheet of each row" id="gallery-records">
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

/** A sheet that closes with its record. The list can be read again while it is open, and that closes nothing. */
function GoneExample() {
  const sheet = useDetailSheet("gallery-gone");
  const [list, setList] = useState<"read" | "reading" | "empty">("read");
  return (
    <>
      <Example name="detail sheet · closes when its record is gone">
        {list === "empty" ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">No leftover</p>
        ) : (
          <RecordRow title="A leftover checkout" facts={["ada", "2 days"]} {...sheet.row("leftover")} />
        )}
      </Example>
      <DetailSheet sheet={sheet} whenGone="close" find={() => (list === "reading" ? undefined : list === "empty" ? null : "leftover")}>
        {() => ({
          title: "A leftover checkout",
          body: <DetailFields fields={[{ label: "Ticket", value: <span data-thumb-links><IssueLink repoUrl="https://github.com/acme/acme" issue={TICKET} /></span> }]} />,
          foot: (
            <>
              <Button variant="outline" onClick={() => setList("reading")}>
                Read again
              </Button>
              <Button className="ml-auto" onClick={() => setList("empty")}>
                Remove
              </Button>
            </>
          ),
        })}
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

const CHECKS = Array.from({ length: 9 }, (_, at) => ({
  title: `Check ${at + 1}`,
  loop: ["ada", "bruno", "carla"][at % 3]!,
  state: at % 4 === 0 ? "failed" : "passed",
  kind: at < 5 ? "nightly" : "a check that runs only when somebody asks for it by hand",
  hours: ((at * 5) % 9) + 1,
}));
type Check = (typeof CHECKS)[number];

interface CheckFilter {
  query: string;
  state: string;
  loops: string[];
  kind: string;
  sort: string;
}
const NO_FILTER: CheckFilter = { query: "", state: "all", loops: [], kind: "all", sort: "newest" };

const SPANISH: FilterSheetProps["texts"] = {
  filter: "Filtrar",
  active: (count) => `${count} ${count === 1 ? "activo" : "activos"}`,
  title: "Filtros",
  show: (count) => `Ver ${count}`,
  none: "Sin resultados",
  clear: "Limpiar",
  close: "Cerrar",
};
const SPANISH_NAMES: Readonly<Record<string, string>> = {
  State: "Estado",
  Loops: "Agentes",
  Kind: "Tipo",
  "Sort by": "Ordenar por",
  all: "todos",
  failed: "con errores",
  passed: "aprobados",
  "newest first": "primero los más recientes",
  "oldest first": "primero los más antiguos",
};

/** The button beside a search, over a list that both of them cut. */
function FilterExample({ name, id, first, texts, names = {} }: { name: string; id: string; first: CheckFilter; texts?: FilterSheetProps["texts"]; names?: Readonly<Record<string, string>> }) {
  const [filter, setFilter] = useState(first);
  const change = (next: Partial<CheckFilter>) => setFilter({ ...filter, ...next });
  const facet = (field: "state" | "loop" | "kind") =>
    [...new Set(CHECKS.map((check) => check[field]))].map((value) => ({ value, label: value, count: CHECKS.filter((check) => check[field] === value).length }));
  const every = { value: "all", label: "all" };
  const named = <T extends { label: string }>(thing: T): T => ({ ...thing, label: names[thing.label] ?? thing.label });
  const drawn: FilterGroup[] = [
    { id: "state", label: "State", kind: "one", rest: "all", value: filter.state, choices: [every, ...facet("state")], onChange: (state) => change({ state }) },
    { id: "loops", label: "Loops", kind: "many", value: filter.loops, choices: facet("loop"), onChange: (loops) => change({ loops }) },
    { id: "kind", label: "Kind", kind: "one", rest: "all", value: filter.kind, choices: [every, ...facet("kind")], onChange: (kind) => change({ kind }) },
    {
      id: "sort",
      label: "Sort by",
      kind: "sort",
      value: filter.sort,
      choices: [
        { value: "newest", label: "newest first" },
        { value: "oldest", label: "oldest first" },
      ],
      onChange: (sort) => change({ sort }),
    },
  ];
  const groups = drawn.map((group) => ({ ...named(group), choices: group.choices.map(named) }));
  const fits = (check: Check): boolean =>
    check.title.toLowerCase().includes(filter.query.toLowerCase()) &&
    (filter.state === "all" || check.state === filter.state) &&
    (filter.loops.length === 0 || filter.loops.includes(check.loop)) &&
    (filter.kind === "all" || check.kind === filter.kind);
  const shown = CHECKS.filter(fits).sort((a, b) => (filter.sort === "newest" ? a.hours - b.hours : b.hours - a.hours));
  return (
    <Example name={name}>
      <div className="flex items-center gap-2 p-3">
        {/* As tall as the button beside it. */}
        <SearchBox value={filter.query} onChange={(query) => change({ query })} placeholder="Check" label={`Search, ${name}`} className="min-w-0 flex-1 [&_input]:h-11" />
        {/* The search goes too, so Clear brings back every result; the order hides none, so it stays. */}
        <FilterSheet id={id} groups={groups} count={shown.length} onClear={() => setFilter({ ...NO_FILTER, sort: filter.sort })} texts={texts} />
      </div>
      {shown.map((check) => (
        <RecordRow key={check.title} title={check.title} facts={[check.loop, check.state]} value={`${check.hours}h`} />
      ))}
    </Example>
  );
}
