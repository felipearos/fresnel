/**
 * The demo's learnings: what each fictional project's loops wrote down, and
 * the harness's own list beside it, so the Learnings page reads on every
 * project as it does on a live one. `kitchen-sink` keeps its own
 * (`showcase.ts`), which holds an entry in every state.
 *
 * Fixed facts beside the clock: each entry's date is the request's day less a
 * fixed age, so the list never ages out of "last week". Fictional by house
 * rule 5: no real repo, person or company.
 *
 * Browser-safe: it imports only erased types.
 */
import type { LearningEntryView, LearningFixedView, LearningsRead, LearningsSourceView } from "../contracts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** One open entry as it is written here: ages in days, the rest as the file's labelled lines. */
interface Draft {
  title: string;
  /** Days before the request the entry was written. */
  age: number;
  seen: string;
  workaround: string | null;
  /** The Fix line: a ticket (`#12`), `no issue yet…` for a queued one, or null. */
  fix: string | null;
  change?: string;
  verify?: string;
  /** Each recurrence: days before the request, and where. */
  again?: readonly (readonly [age: number, where: string])[];
}

const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function entryOf(draft: Draft, nowMs: number): LearningEntryView {
  const day = (age: number): string => new Date(nowMs - age * DAY_MS).toISOString().slice(0, 10); // time-format: utc-day key — a learnings heading's date
  const date = day(draft.age);
  return {
    slug: slugOf(draft.title),
    title: draft.title,
    date,
    anchor: `${slugOf(draft.title)}-${date}`,
    seen: draft.seen,
    workaround: draft.workaround,
    fix: draft.fix,
    change: draft.change ?? null,
    verify: draft.verify ?? null,
    seenAgain: (draft.again ?? []).map(([age, where]) => `${day(age)} ${where}`),
    fixPending: draft.fix !== null && /^no issue yet/i.test(draft.fix),
  };
}

interface ProjectLearnings {
  open: readonly Draft[];
  fixed: readonly LearningFixedView[];
}

/** What the harness itself has learned: the same list on every project. */
const HARNESS: ProjectLearnings = {
  open: [
    {
      title: "The correctness reviewer times out on diffs past 2 000 lines",
      age: 4,
      seen: "Three loops across two projects hit the 180s stage timeout on one large refactor each.",
      workaround: "Split the ticket, or raise the stage timeout for that one run.",
      fix: "no issue yet: needs a design for chunked review",
      change: "Review a large diff file by file.",
      again: [[1, "on storefront"]],
    },
    {
      title: "A usage limit mid-ship leaves the PR open with no owner",
      age: 6,
      seen: "A coder hit its account limit between the push and the merge wait; the PR sat green for two hours.",
      workaround: "The pr-medic adopts a green PR whose loop has been idle for 30 minutes.",
      fix: "#212",
      change: "Hand the merge wait to the pr-medic the moment a limit is marked.",
      verify: "No green PR older than 30 minutes on any project for a week.",
    },
    {
      title: "Two loops rebased onto the same red main and both parked",
      age: 9,
      seen: "Main went red at 02:10; both coders rebased within a minute and parked on the same failing test.",
      workaround: "Leave them parked: the ci-doctor's fix wakes both.",
      fix: null,
      again: [[3, "on ledger-api"]],
    },
  ],
  fixed: [
    { problem: "A parked ticket woke on a check of the wrong name", fixedBy: "#141" },
    { problem: "The claim lock outlived a supervisor killed by the OOM killer", fixedBy: "#163" },
    { problem: "A triager plan over the write cap was applied in part", fixedBy: "#188" },
  ],
};

const PROJECTS: Record<string, ProjectLearnings> = {
  storefront: {
    open: [
      {
        title: "The cart e2e flakes when the promo banner loads late",
        age: 2,
        seen: "e2e/cart.spec.ts > saves a cart by link fails about one run in eight: the banner shifts the button as it is clicked.",
        workaround: "Re-run the check once; do not touch the test from a feature branch.",
        fix: "#12034",
        change: "Reserve the banner's height so nothing moves under the click.",
        verify: "30 green runs in a row on main.",
        again: [
          [2, "on PR #34212"],
          [1, "on PR #34240"],
          [0, "on main"],
        ],
      },
      {
        title: "A server component cannot read the cart cookie during prerender",
        age: 3,
        seen: "Two tickets moved cart reads into server components and the build failed on a prerendered route.",
        workaround: "Read the cookie in the route's dynamic segment, never in a shared layout.",
        fix: "no issue yet: needs a lint rule that names the layouts",
        change: "Fail the lint gate on a cookie read under app/(static).",
      },
      {
        title: "Image tests need the AVIF encoder the CI image lacks",
        age: 5,
        seen: "lib/image.test.ts passes locally and fails in CI with 'encoder not found'.",
        workaround: "Skip the AVIF cases when the encoder is missing; the WebP ones still run.",
        fix: "#12011",
        again: [[4, "on PR #34170"]],
      },
      {
        title: "Translations land without their keys in the fallback locale",
        age: 8,
        seen: "A checkout error shipped translated in three languages and blank in the default one.",
        workaround: "Add the key to en.json in the same commit; the review stage checks for it.",
        fix: "no issue yet",
      },
      {
        title: "The preview deploy takes eleven minutes on a cold cache",
        age: 11,
        seen: "The verifier's first check-in ran before the preview was up and read the previous build.",
        workaround: "The verifier waits for the deploy's own check, not a fixed delay.",
        fix: null,
        again: [[6, "after PR #34102"]],
      },
      {
        title: "The gift card sandbox turns itself off after a quiet weekend",
        age: 7,
        seen: "Every gift card test failed on a Monday: the provider switches off a sandbox nobody has called for two days.",
        workaround: "Skip the gift card specs until the sandbox answers again; the rest of the checkout still runs.",
        fix: "an operator turns the sandbox on in the provider's console",
      },
      {
        title: "The promo banner moves the wishlist button too",
        age: 10,
        seen: "e2e/wishlist.spec.ts failed once with the same shift under the click as the cart.",
        workaround: "Re-run the check once, as for the cart.",
        fix: "duplicate of `the-cart-e2e-flakes-when-the-promo-banner-loads-late`",
      },
      {
        title: "The size guide opens under the sticky header on short screens",
        age: 13,
        seen: "Two tickets on the product page each moved the header's layer and hid the other's dialog.",
        workaround: "Open the guide in the shared dialog, which has its own layer; never raise a z-index.",
        fix: null,
        change: "Name the page's layers in one file and refuse a bare z-index.",
      },
    ],
    fixed: [
      { problem: "bun install ran out of disk in a fresh worktree", fixedBy: "#11872" },
      { problem: "The lint gate ignored .tsx files under app/", fixedBy: "#11901" },
      { problem: "Two coders edited the same generated route manifest", fixedBy: "#11933" },
      { problem: "Snapshot tests differed between the host and CI fonts", fixedBy: "#11958" },
    ],
  },
  "acme-shop": {
    open: [
      {
        title: "The discount test depends on today's date",
        age: 1,
        seen: "web/checkout.test.ts > applies the discount once fails on the last day of a month.",
        workaround: "Freeze the clock in the test; never widen the assertion.",
        fix: "#1042",
        again: [[0, "on main"]],
      },
      {
        title: "The payment sandbox rate-limits a full e2e run",
        age: 4,
        seen: "The sandbox answered 429 on the ninth checkout of one run and the PR went red.",
        workaround: "Run the payment specs serially; they share one sandbox key.",
        fix: "no issue yet: a person holds the sandbox account",
        change: "Ask the provider for a second key for CI.",
      },
      {
        title: "Guest carts are merged twice when sign-in is retried",
        age: 7,
        seen: "A sentinel issue traced a doubled cart to the sign-in retry, not to the cart code.",
        workaround: "Make the merge idempotent on the cart id; ticket filed by the sentinel.",
        fix: "#1017",
      },
    ],
    fixed: [
      { problem: "The search index was rebuilt on every test file", fixedBy: "#931" },
      { problem: "A migration ran twice when two PRs merged a minute apart", fixedBy: "#962" },
    ],
  },
  pocket: {
    open: [
      {
        title: "The Android emulator needs two minutes before the first tap",
        age: 2,
        seen: "src/list/reorder.test.tsx timed out on a cold emulator three times in one night.",
        workaround: "Wait for the boot-completed property, not a fixed sleep.",
        fix: "POC-538: wait on the property in the test setup",
        again: [[1, "on POC-552's PR"]],
      },
      {
        title: "A draft is lost when the app is killed, not just backgrounded",
        age: 5,
        seen: "The draft test covers backgrounding; a force-stop still drops the last keystrokes.",
        workaround: "Write the draft on every change, debounced to 300 ms.",
        fix: "no issue yet",
      },
      {
        title: "Linear moves a ticket back to Todo when its PR is reopened",
        age: 9,
        seen: "A reopened PR put its ticket back on the ready set while a coder still held it.",
        workaround: "The claim lease wins: a ticket with a live lease is never offered.",
        fix: null,
      },
    ],
    fixed: [
      { problem: "The iOS build cached pods across branches", fixedBy: "POC-471" },
      { problem: "Sync tests wrote to the developer's real keychain", fixedBy: "POC-489" },
    ],
  },
  "ledger-api": {
    open: [
      {
        title: "The rounding test passes on floats and fails on minor units",
        age: 1,
        seen: "The banker's-rounding ticket and the minor-units ticket each broke the other's test.",
        workaround: "Land minor units first; the rounding ticket waits on it.",
        fix: "LED-2051: blocked by LED-2044",
        again: [[0, "on LED-2051's PR"]],
      },
      {
        title: "The report queries need an index the test database lacks",
        age: 3,
        seen: "The closing-balance report took 40 s in CI and hit the step timeout.",
        workaround: "Apply migrations to the test database before the report suite.",
        fix: "no issue yet",
        change: "Run migrate in the test job's setup, not by hand.",
      },
      {
        title: "A reversal must never be edited, only reversed again",
        age: 6,
        seen: "A coder fixed a wrong reversal by updating the row; the audit log no longer matched.",
        workaround: "The review stage rejects an UPDATE on reversals.",
        fix: "LED-2019: enforce it with a database rule",
      },
      {
        title: "Jira rejects a transition the workflow does not list",
        age: 10,
        seen: "Closing a ticket from In Review failed: the workflow only allows it from Done.",
        workaround: "Move through Done; the tracker adapter now walks the workflow.",
        fix: null,
      },
    ],
    fixed: [
      { problem: "The idempotency table grew without a retention job", fixedBy: "LED-1958" },
      { problem: "Integration tests shared one database schema", fixedBy: "LED-1972" },
      { problem: "A health check opened a connection per request", fixedBy: "LED-1990" },
    ],
  },
  "tiny-cli": {
    open: [
      {
        title: "The help snapshot changes with the terminal width",
        age: 3,
        seen: "The --help snapshot differed between the host (120 columns) and CI (80).",
        workaround: "Pin COLUMNS=80 in the test's environment.",
        fix: "no issue yet",
      },
    ],
    fixed: [{ problem: "The binary was built twice per test run", fixedBy: "#12" }],
  },
  "legacy-portal": {
    open: [
      {
        title: "Main goes red whenever the session test meets a slow database",
        age: 0,
        seen: "auth/session.test.ts times out on main; every PR is waiting behind it.",
        workaround: "Hold new claims until main is green; the doctor has the case.",
        fix: "no issue yet: the doctor is still confirming it",
        again: [[0, "on main"]],
      },
      {
        title: "A stale lease keeps a ticket nobody is working",
        age: 2,
        seen: "A loop died mid-ticket and its lease stood for 40 minutes.",
        workaround: "Restart the loop: it adopts its own lease and resumes.",
        fix: null,
      },
      {
        title: "The portal's build needs Node 16 and the harness ships 22",
        age: 6,
        seen: "A fresh worktree failed to build until the version file was read.",
        workaround: "The preflight reads .nvmrc and refuses a mismatch.",
        fix: "#318",
      },
    ],
    fixed: [{ problem: "The legacy test runner swallowed its exit code", fixedBy: "#287" }],
  },
  "night-batch": {
    open: [
      {
        title: "The nightly import locks the table the tests read",
        age: 2,
        seen: "Tests run after midnight wait on the import's lock and time out.",
        workaround: "The project sleeps from 00:00 to 02:00; loops park and keep their tickets.",
        fix: "no issue yet",
      },
    ],
    fixed: [{ problem: "A parked loop lost its claim across the sleep", fixedBy: "#74" }],
  },
};

/** A project with no list of its own (one the operator added, or not set up yet): a present, empty file. */
const EMPTY: ProjectLearnings = { open: [], fixed: [] };

const sourceOf = (scope: LearningsSourceView["scope"], file: string, learnings: ProjectLearnings, nowMs: number): LearningsSourceView => ({
  scope,
  file,
  present: true,
  entries: [...learnings.open].sort((left, right) => left.age - right.age).map((draft) => entryOf(draft, nowMs)),
  fixed: learnings.fixed,
});

/** The learnings a project's page reads: its own file, then the harness's. */
export function demoLearnings(projectId: string, nowMs: number): LearningsRead {
  return {
    base: "https://github.com/example-org/harness/blob/main",
    sources: [
      sourceOf("project", `learnings/${projectId}.md`, PROJECTS[projectId] ?? EMPTY, nowMs),
      sourceOf("harness", "learnings/ralph.md", HARNESS, nowMs),
    ],
  };
}
