# Ralph dashboard — local operator page

A small local-only Bun HTTP server that presents the Ralph loops on one
page: durable loop status and worktree status per loop, token usage, and each
loop's recent journal entries, served from `GET /api/dashboard` as JSON (cut
to what the overview draws at `GET /api/loops`, #67) and rendered
by a React shell at `GET /`. Each loop page also offers the loop controls —
start, pause, resume, stop, continue (approve), stop loop (deny), retry &
start, give back (abandon or release) and restart-to-apply — plus Stop now and
the recovery that follows it: pick up where it left off (Resume work) and give
the ticket back (Release). Each loop page also carries the loop's **Notifications** — every
alert it raised, and whether each plugin and the ticket got it — and its
**History**: every command, Stop now and plugin repair, with its recorded
outcome.

Observation is **read-only by construction**. The guarantee is a closed list
of declared surfaces — `COMMAND_SURFACE` (`adapter.ts`), `JAV_SURFACE`
(`jav-adapter.ts`), `INTAKE_SURFACE` (`intake-adapter.ts`) and
`PULL_DETAIL_SURFACE` (`pull-detail-adapter.ts`, the side panel's PR tab) and
`TICKET_DETAIL_SURFACE` (`ticket-detail-adapter.ts`, its ticket tab) — pinned argv by
argv in `read-only.test.ts`, so a new surface fails the test by name. The same
test reads every module of the dashboard against a few
[rules](#what-the-guard-reads). The
runtime reads are `loop-state status --json`, `observe --json`, `claim-lease
status --json`, `gh issue list --state open --json …` (or `tracker/tracker.ts list
--json` on a Linear or Jira project), `gh pr list --state open|merged --json
…`, `project-config --json`, `usage/usage.py --json --no-record`, `timeline.ts
--json`, `runners/runner-failure.ts status --json`, `frontier/next-tasks.ts --dry-run
--json`, `verifier/following.ts --json`, `frontier/github-quota.ts --json`, `sentinel/issues.ts --json`, `reviewer/pulls.ts --json`, and `git ls-tree` / `git cat-file
--batch` / `git show` / `git remote get-url origin` against the harness's
`origin/main`. Jav reads `models/jav.ts --json`, and its page has one write, `jav.ts
--save`, the only declared entry outside the read set; the intake page has two
reads, `clerk/clerk-intake.ts --json` and `clerk/clerk-intake.ts --metrics --json`. None of
those three adapters imports `node:child_process`: they run through the
executor (`executor.ts`), the one module on the read path that spawns. Beside them
the observation routes run `controls status --json` and tail the loops' own
logs for cost; they never start, stop, pause, claim, fetch, or write anything. The one
record a read renews is the host's own of the GitHub quota, by the quota CLI.

The operator's write paths are separate modules beside them. The loop controls
are `control-adapter.ts` (the loop's local command inbox and the durable
records), `dispatch.ts` (a pure, injectable layer that turns
`pause`/`resume`/`stop`/`approve`/`deny`/`retry`/`abandon`/`release` into one
command file in the loop's `.ralph/control/inbox/` and a recorded outcome),
and `control-group.ts` (the HTTP write endpoint, a thin route registry handler
over dispatch). Start and restart-to-apply are
`lifecycle-adapter.ts`, `lifecycle.ts` and `lifecycle-group.ts` (route
registry handlers) in the same shape. The **lineup editor** (`../lineup/`), mounted under `/api/lineup*`, edits
`models.json` — which model runs which stage of a loop, on which harness —
through the editor's own validate-then-atomic-write path, and nothing else; each
loop page carries its form. The feed's read mark
(`records-adapter.ts`'s `markRead`, behind `POST /api/notifications/read`) is
the one write about a loop beside the observation reads: it records which
alerts the operator has seen, and nothing about the loop. The project registry
(`projects.ts`) writes only `projects.json`, outside every checkout, and the
host settings (`host-settings.ts`, behind `host-settings-group.ts`) only
`host-settings.json` beside it, by temp file and rename. The push devices
(`push-adapter.ts`, `push-group.ts`) are changed only through `push/push.ts`.
Onboarding
(`onboarding-adapter.ts`, `onboarding.ts`, `onboarding-group.ts`, in the
lifecycle shape) clones a new project and opens its setup PR. The agent
paths (`agents-adapter.ts`, `agents.ts`, `agents-roster-group.ts`) add and
delete an agent's worktree and open the roster PR that follows, and unregister
a project; the Settings rows (`settings-group.ts`) propose config PRs, run the
config's gates, and set and clean up the worktrees folder. They share the same extraction
boundary: nothing
above the adapters imports ralph TypeScript, but for the `HARNESS` list under Architecture. The server binds `127.0.0.1`, is
never deployed, and has no imports from `src/`. It answers only to loopback,
`*.ts.net` and the names in `RALPH_DASHBOARD_HOSTS`, and refuses a write whose
`Sec-Fetch-Site` or `Origin` says another origin sent it — the page has no
login, so request authenticity is the one check it can make. A client that
sends neither header (the bridge, `curl`) is let through, and a `GET` or `HEAD`
is never refused on that signal: the `Host` check is what stands between a
rebound name and a read. `bun lineup/server.ts` run on its own is not behind this gate.

It signals exactly one kind of process, for Stop now, under limits the code
enforces (`interrupt-adapter.ts`, pinned by `read-only.test.ts`). The target is
the process group named by `.ralph/logs/supervisor.pid` in a configured root, and
nothing is ever found by pattern. The pid must be alive, must be running
`ralph.sh`, and must work in that checkout. Its group must be led by it or by
its `start.sh` wrapper, and must not be the dashboard's own. Every refusal and
signal is recorded in the checkout's `.ralph/control/signals.jsonl` before
anything is sent. No other module sends a signal.

It starts one other kind of process on the host, for the Claude accounts'
**Log in…**: `runners/claude-account.ts login` opens a terminal window on the host's
desktop running `CLAUDE_CONFIG_DIR=<dir> claude`, for the operator to type
`/login` in. The window opens on the host, so a page reached over the tailnet
can open it too; the login itself still happens at the host's screen. It needs
the dashboard's environment to name a display (`DISPLAY` or `WAYLAND_DISPLAY`,
which a systemd user service has once the graphical session has imported
them), and is refused otherwise with the line to run by hand.

## Run it

```bash
bun ~/ralph/dashboard/server.ts
```

Then open <http://127.0.0.1:8791>. The server prints the address it bound,
including the port when one is chosen for you.

## Running as services

On the host, the dashboard and the remote-dashboard bridge run as **systemd
user services**, so neither depends on someone remembering to start it. The
units live in [`remote/systemd/`](remote/systemd/):

- `ralph-dashboard.service` runs the wrapper `~/.local/bin/ralph-dashboard`
  (the server on `127.0.0.1:8791` plus its `tailscale serve` mapping) from
  the harness checkout, with `Restart=always`. Loops started from the dashboard do not
  live in its cgroup: `start.sh` runs each in a transient user scope of its
  own, `ralph-loop-<project>-<loop>.scope` (with a hash of the worktree's path
  at the end when another worktree's loop holds that name), inside
  `ralphloops.slice`, which carries the memory limit all loops share
  (`docs/operations.md`, "The memory limit all loops share"). So an oomd kill or a
  `systemctl --user kill` of the dashboard leaves them running. It still uses
  `KillMode=process`, because on a host without `systemd-run --user` `start.sh`
  falls back to `nohup setsid`, those loops do sit in its cgroup, and a restart
  must not take them down.
- `ralph-bridge.service` runs `doppler run --scope ~/doppler-new-ws --project
  software-factory --config bridge -- bun <checkout>/dashboard/remote/bridge.ts`.
  The `--scope` selects the CLI login for the Personal workspace, which holds
  `software-factory`; the checkout itself resolves to another workspace's login. It requires the dashboard and starts
  after it, runs at `Nice=10` with `IOSchedulingClass=idle`, and is capped at
  `MemoryMax=512M`. Every secret comes from Doppler; the unit holds none.

The bridge pushes each snapshot key on a per-key cadence, fast while a project
is hot (a viewer, or a new approval or error) and slow while it is idle. While
a project is hot it also holds the local dashboard's change stream for that
project open (#724, #730) and reads a key the stream names on its next tick,
so a change reaches the hosted store within about 2 s; it still never reads a
key sooner than twice its last read time. The one exception is a command
about the host (the push devices): when it ends, the next tick reads every
`_/` key, whatever its cadence. The timers stay the fallback: a
stream that is refused or drops only makes the bridge slower, and it reopens
with backoff. Idle projects are never streamed.

When three reads of a key in a row fail, the bridge marks the key with the
reason (`HTTP 500`, `not JSON`, `no answer`). The hosted page keeps the key's
last data and says it is old and why. The next good read clears the mark.

The unit files name the checkout as `@RALPH_HOME@`; the installer fills it in.

**Install.** From the deployed checkout (here `~/ralph`):

```bash
~/ralph/dashboard/remote/install-units.sh                  # both units
~/ralph/dashboard/remote/install-units.sh --dashboard-only # before the bridge exists
```

It writes the units into `~/.config/systemd/user` (`$XDG_CONFIG_HOME` if set)
with the root of the checkout it lives in, symlinks resolved, in place of
`@RALPH_HOME@` (as `%h/...` when that is under `$HOME`; run from a linked
worktree, the repository's main checkout), runs `systemctl --user
daemon-reload`, and prints the commands below without running them. It is
idempotent: rerun it after a pull that changes a unit file, or after moving the
checkout.

**Enable** (once, by the operator). A dashboard started by hand or with
`systemd-run` holds the port, or the unit name; stop it first:

```bash
systemctl --user stop ralph-dashboard.service
systemctl --user enable --now ralph-dashboard.service ralph-bridge.service
loginctl enable-linger "$USER"   # run without a login session, as the loops do
```

**Logs.**

```bash
journalctl --user -u ralph-dashboard -f
journalctl --user -u ralph-bridge -f
```

**Deploy.** Deploying the harness checkout gains one step. If the pull
also changes the hosted web app, deploy that first (see "Deploying the web app"
below). Then:

```bash
systemctl --user restart ralph-dashboard ralph-bridge
```

Running loops keep the `ralph.sh` they were started with, so restart them too
(Restart on each loop's page, which waits for the iteration to end). The page
names the ones still to do: see "The harness notice" below.

## Remote dashboard

The hosted copy of this dashboard (spec #165, go-live #176) is a Vercel app
that reads the snapshot the bridge pushes to Supabase and queues the commands
it sends back. It is live since 2026-11-10:

| Piece | Where |
| --- | --- |
| Web app | Vercel project `ralph-dashboard` (team `felipearosrs-projects`), <https://ralph-dashboard-chi.vercel.app>, region `gru1` |
| Store | Supabase project `ralph-dashboard` (org `felipe-personal`), `sa-east-1` |
| Bridge | `ralph-bridge.service` on the host (see "Running as services") |
| Caching | `vercel.json`'s `headers` give every content-hashed build artifact (the entry and each screen's chunk, #119) `Cache-Control: public, max-age=31536000, immutable`, and the manifest and icons, whose names are fixed, `no-cache`, as the local server does; the document is not cached |
| Secrets | Doppler project `software-factory` (Personal workspace): config `bridge` (the bridge's six values), `web` (`RALPH_WEB_DATABASE_URL`, copied into Vercel), `admin` (`RALPH_SUPABASE_OWNER_URL`, for schema changes only) |

**What must stay true.** Each of these was checked at go-live; recheck after
any change to the accounts:

- Vercel **Deployment Protection is Vercel Authentication on `all`**
  deployments. `all_except_custom_domains`, the default a new project gets,
  leaves the production `*.vercel.app` alias public, because Vercel counts
  that alias as one of the project's domains. Signed out, every URL must
  answer a 302 to `vercel.com/sso-api`. Protection Bypass for Automation
  stays off, so do not use `vercel curl` against it (it creates a bypass).
- Vercel holds only `RALPH_WEB_DATABASE_URL` and `RALPH_COMMAND_WAIT_MS=25000`,
  in Production. No Supabase key, no `service_role`, no owner URL. Previews get
  no database. Do not install the Supabase Vercel integration.
- One firewall rule: `POST /api/*` is rate-limited to 30 a minute per IP.
- Supabase: sign-ups disabled, Realtime `private_only` (the dashboard's
  "Allow public access" off), and schema `ralph` not among the Data API's
  exposed schemas. The only Auth user is `bridge@ralph.invalid`.
- 2FA on the Supabase, Vercel and Doppler accounts.

**The installed app behind the login.** Vercel Authentication covers every
address, the app's own files included, and none may be exempted from it. They
load all the same, because the browser asks for each with the session cookie:

- the manifest, because its link says `crossorigin="use-credentials"`. Without
  that a browser asks with no cookie and gets the login's redirect;
- the icons the manifest names and `/sw.js`, because Chromium sends the cookie
  for them by itself. So the icons are plain files, not data URIs inside the
  manifest.

When the session has ended:

- **Opening the app, or any page in it,** shows Vercel's login in the app's
  window, never a stored page and not the "No connection" page. Signing in
  returns to the address first asked for, query included.
- **A page already open** says so within one poll, in place of the machine's
  status: "Your session has ended. What you see is from <time>.", with
  **Sign in** (#860). The last data stays, marked as a failed read marks it, and
  the controls are locked with that reason. Sign in goes to the login and
  returns to the same address. Nothing is polled meanwhile. Each time the page
  becomes visible it asks once whether the session is back, so signing in from
  another tab is enough: the strip goes and everything is read again. A command
  the login answered says it was not sent, and is never sent again by itself. A
  network that fails still reads as a failed read.
- **The service worker** cannot be updated, since its script answers with the
  redirect too. The installed one stays and goes on working after the sign-in.

`remote/remote-ui.e2e.test.ts` drives Chromium through this, against a login in
`remote/preview.ts` that answers as Vercel's does. It says nothing of Safari or of a real phone. The
preview's login is another port of the same host, where Vercel's is another site.

**Provisioning from nothing.** Create the Supabase project, apply
`remote/schema.sql`, create the Auth user `bridge@ralph.invalid` (email
confirmed), then apply `remote/roles.sql` with generated `web_password` and
`bridge_password` and that user's uuid as `bridge_uid`, all as the
`postgres` owner through the session pooler (`aws-0-sa-east-1`, port 5432,
user `postgres.<ref>`). `ralph_bridge` connects through the session pooler
(5432), `ralph_web` through the transaction pooler (6543), each as
`<role>.<ref>`. Store the values in Doppler as above. Then
`install-units.sh` and `systemctl --user enable --now ralph-bridge.service`.
Within a minute `ralph.bridge` shows the lease, `local: ok` and
`wake: realtime`, and `ralph.snapshot` holds rows for every project.

**Deploying the web app.** Only by hand. `vercel.json` sets
`git.deploymentEnabled: false`, so no pull request and no push to `main`
builds or deploys, even with the Git integration connected. From a clean
checkout of the commit, so no untracked local file is uploaded:

```bash
git worktree add --detach /tmp/ralph-deploy origin/main && cd /tmp/ralph-deploy
vercel link --yes --project ralph-dashboard --scope felipearosrs-projects
vercel deploy --prod --yes --scope felipearosrs-projects
cd - && git worktree remove --force /tmp/ralph-deploy
```

Deploy the web app before you restart the bridge. A web app from before #622
answers 503 for a key the bridge marked as unreadable, where the new one serves
the kept data. Restart the bridge first, and such panels go blank until the web
app is deployed.

The bridge deploys with the harness checkout: after a pull, and after the web
app is deployed, restart it
(`systemctl --user restart ralph-dashboard ralph-bridge`).

**Kill switch.** Set `RALPH_BRIDGE_CONTROLS=off` in Doppler `software-factory/bridge` and
restart `ralph-bridge`: the page greys its controls and the bridge executes
nothing, while state keeps flowing. Stopping `ralph-bridge` takes the page
offline within 45 s.

**Rotating a password.** Generate the new one, `alter role … password …` as
the owner (or reset the Auth user's password in Supabase for the bridge's
login), update Doppler, then restart `ralph-bridge`. For `ralph_web` also
replace `RALPH_WEB_DATABASE_URL` in Vercel and redeploy.

**A paused project.** Supabase pauses a Free project after a week without
activity. The bridge's heartbeat keeps this one active; if it is ever paused
(the bridge logs connection errors and the page shows offline), restore it
from the Supabase dashboard, and the bridge recovers on its own.

**Plan limits.** Vercel Hobby is non-commercial. Move to Pro when a project
the dashboard drives does paid work, a second person needs access, or usage
passes 1 M invocations a month.

## The installed app

The dashboard installs as an app named **Fresnel** (#857): an icon on the home
screen or in the launcher, and a window of its own without the browser's bars.
It is the same page, and it needs a connection to show anything.

It has two addresses, and each is its own install:

- **The hosted dashboard**, <https://ralph-dashboard-chi.vercel.app>. It works
  from anywhere and asks for the Vercel login.
- **The local server**, through its `tailscale serve` address
  (`https://<host>.<tailnet>.ts.net`). It needs the device on the tailnet and
  no Vercel login. On the host itself, <http://127.0.0.1:8791> installs too.

A browser offers to install only over HTTPS or on loopback. Open the address,
sign in if it asks, then:

- **iPhone or iPad (Safari):** Share, then **Add to Home Screen**, then
  **Add**. Safari shows no install button of its own.
- **Android (Chrome):** the ⋮ menu, then **Add to Home screen** or
  **Install app**.
- **Desktop (Chrome or Edge):** the install icon at the right of the address
  bar, or **Install** in the browser's menu. On a Mac, Safari has
  **File → Add to Dock**.

To remove it, delete it as any other app; nothing on the host changes.

The demo and the open intake deployment (`RALPH_REMOTE_SURFACE=intake`) have no
manifest and no service worker, and are not offered as an app.
Neither is `bun run dashboard:dev`.

The icons are drawn from the landing page's mark,
`dashboard/site/public/favicon.svg`. After changing it, run
`bun run dashboard:icons` and commit the PNGs in `dashboard/app-icons/`; never
edit one by hand. A new file with a fixed name goes in the list in
`app-install.ts` and in the `no-cache` rule of `vercel.json`.

### Alerts on a phone or desktop

When a loop needs you, the host can send an encrypted push to your own devices
(#856), and a tap on it opens the loop, ticket or pull request it is about.
Turn them on once on each device, in **Settings → Factory → Notifications** (`/settings/notifications`):

- **iPhone or iPad (iOS 16.4 or newer):** add Fresnel to the home screen first
  (above); Safari allows alerts only for an app there. Open it from its icon,
  go to the page, tap **Turn on alerts**, then **Allow**.
- **Android:** open the dashboard in Chrome, installed or not, tap **Turn on
  alerts**, then **Allow**.
- **Desktop:** the same, in Chrome, Edge, Firefox, or Safari on a Mac. The
  browser may have to be running for an alert to arrive.

Then press **Send test**. It says for each device whether its push service took
the message; whether the screen showed it, only you can see. If nothing shows,
look at the system's own notification settings and its Do Not Disturb.

The page asks for permission only on that tap. Where alerts cannot be turned
on, it says why in place of the button. If you once blocked them, only the
browser's site settings can undo it. On the hosted dashboard the store needs
its [migration](#http-surface) first.

**Turn off** stops the alerts in the browser and then removes the device from
the host. A lost phone is removed from any other device, in the list. A device
that uninstalled the app leaves the list at the next send. A tap opens the
address the device was registered from, so a device that can reach both
dashboards registers on the one it should open.

**Choose alerts**, on a device's row, says which alerts it gets (#873). Any
device can be changed from any other, so a phone can be quieted from the
desktop.

- **Kinds.** "Needs you" are the alerts that wait for a person, on by default.
  "For information" is the rest, off by default. A device keeps only what was
  changed, so a kind added later starts with its own default.
- **Projects.** "All projects, including new ones" is the default. The other
  choice is a list of projects. If all of them leave the host, the device stays
  in the list and gets no project's alerts until it is set again; its row says
  so. "Gate cannot see" and "Harness out of date" are raised once for the whole
  host, so a project list does not hold them back.

The host applies the choice before it sends. The CLI verb is
`push/push.ts choose <id>`, in `docs/operations.md` with every kind. **Send
test** goes to every device, whatever it chose.

`ui/push-model.ts` holds the page's rules, `ui/push-browser.ts` the browser's
side, `ui/push-settings.tsx` the page, `ui/push-choices.tsx` a device's
choices, `ui/push-edits.ts` the changes not saved yet and `ui/push-outcomes.tsx` what
is said of a change or a test. The demo shows the page with made-up devices and
registers none.

On a phone (`ui/push-settings-phone.tsx`, #1049) the page is the host's warning, this
device with its one button, then a row for each device: this one first, then failing, silent and
unusable ones, then the rest, each with its most serious fact. A tap on a row opens
its sheet, with every fact, **Choose alerts**, **Rename** and **Remove…**, which asks
first. The alerts are chosen in the same sheet, with Save always in sight. A choice or a
name not saved stays when the sheet closes or the phone is turned: the page says whose
it is until it is saved or cancelled, and does not reload meanwhile. From `md` up the
page keeps its two cards.

### The service worker

The page registers a service worker, `/sw.js` (`app-worker/worker.ts`, #858).
It does three things:

- **It says when there is no connection.** It passes every page navigation to
  the network as it came, redirects included, so the Vercel login still works.
  When the network fails it answers a small "No connection" page held in the
  script, with **Try again** and no loop state. It leaves every other request
  alone: API reads, scripts and styles go out as if it were not there.
- **It says when a newer build is out.** The script carries the build's id, a
  hash of the whole build that the document holds too
  (`<meta name="ralph-build">`). The page looks for a newer script when it loads,
  when it becomes visible again and once an hour while open. When the ids
  differ it shows **A new version is ready**, with **Reload** and **Dismiss**.
  It never reloads by itself, since a form may hold a draft.
- **It shows the host's alerts** (#872). Every push shows a notification, since
  an iPhone withdraws a subscription whose push shows nothing: one it cannot
  read says "Fresnel: something needs you". A tap closes it and asks the open
  windows whether they can be moved. The last used one that can comes to the
  front and goes to the address by the page's own router, with no reload
  (`ui/open-address.ts`). A window whose form holds unsaved text is left alone
  (`ui/unsaved-text.ts`), and so is one that does not answer within half a
  second; with no window left it opens a new one. An address on another origin
  opens the front page instead.

**It stores nothing**: no Cache Storage, no IndexedDB. A stored page could show
old loop state as if it were live, keep a login redirect, or hold the app on an
old build, and none of these can happen with nothing stored. It is also why a
new worker may take over at once, with pages still open. Keep it that way: do
not add a cache to make the app work offline.

`/sw.js` is served `no-cache`, by the local server and by `vercel.json`. The
page registers it only when its document has `<meta name="ralph-installable">`,
and a registration that fails changes nothing else. `ui/new-version-model.ts`
holds the rules of the notice. `app-worker.e2e.test.ts` drives the first two in
chromium, and `push-alerts.e2e.test.ts` the alerts and their page.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `RALPH_DASHBOARD_PORT` | `8791` | TCP port. `0` asks the OS for an ephemeral port. |
| `RALPH_DASHBOARD_ROOTS` | unset: the [project registry](#projects) decides | Comma-separated **absolute** repo/checkout roots. When set, it overrides the registry for the run (read-only), one project per repo. It also seeds a missing registry; unset, a missing registry is seeded from the project the server is started from (`RALPH_PROJECT`, else the git toplevel of the cwd). |
| `RALPH_DASHBOARD_BUN` | the running Bun (or `bun`) | Bun executable used to invoke the ralph CLIs. |
| `RALPH_DASHBOARD_HOSTS` | unset: loopback and the tailnet only | Extra `Host` names to answer to, comma-separated. If the dashboard refuses your browser, its log names the `Host` to add — paste it in as printed, port and all — the port is ignored, so a name is allowed on whatever port the server bound. If a tailnet browser is refused after a deploy, set this in `remote/systemd/ralph-dashboard.service` and record the name here. |
| `RALPH_LINEUP_ROOTS` | the harness checkout (`RALPH_HOME`) | Comma-separated **absolute** checkout roots whose `models.json` the lineup editor edits. Point it at the harness the loops actually run from. |
| `RALPH_DASHBOARD_START` | `start.sh` in the harness | **Absolute** starter the start and restart routes run in a loop's checkout. |
| `RALPH_JOURNAL_DIR` | the project's `journal.dir` | Journal directory in the harness repo, as the loops honour it. |
| `RALPH_DASHBOARD_RECONCILE_MS` | `60000` | How often the [loop reconciler](#the-loop-reconciler-restarting-a-loop-whose-supervisor-died) passes over the registry's worktrees. **`0` switches it off** — no pass runs, not even the startup one, and a loop whose supervisor dies stays down; the migration watchdog and the `harness-behind` alert stop with it, and the log says so at startup. Set it for a second dashboard beside the live one, or for anything that boots the server without wanting it to start loops. Any other non-positive-integer value is logged and ignored. |
| `RALPH_MIGRATION_ALERT_SECONDS` | `3600` | How long a PR may carry `migration-applied` before the [migration watchdog](#the-migration-watchdog-paging-for-a-stalled-migration-applied-pr) raises one `migration-applied-stalled` alert. Not an off switch: `0` or any other non-positive-integer value is logged and falls back to the default. The watchdog runs on the reconciler's timer, so `RALPH_DASHBOARD_RECONCILE_MS=0` turns it off too. |
| `RALPH_DASHBOARD_RESTART_ATTEMPTS` | `3` | How many restart **attempts** the reconciler may make for one loop per hour. Attempts, not successes: a refused start counts, so a loop the start gate keeps refusing stops being re-attempted. |
| `RALPH_DASHBOARD_RETRY_SCHEDULE` | `5,15,45,60,60,60,60` | The gaps, in minutes, before each [retry](#the-loop-reconciler-restarting-a-loop-whose-supervisor-died) of a loop that stopped itself on a transient fault. One gap before each attempt, so its length is the attempt count. A malformed value (anything but comma-separated positive integers) is logged and falls back to the default. |

Example against a different host layout:

```bash
RALPH_DASHBOARD_ROOTS=/srv/loggd,/srv/loggd-rafa RALPH_DASHBOARD_PORT=9000 bun ~/ralph/dashboard/server.ts
```

The tool works from any working directory: roots are absolute, and the default
root is derived from the file's own location, never from `pwd`.

Snapshot reads overlap independent data sources and process up to four
worktrees at a time. Simultaneous panel, control, and usage requests share the
in-flight runtime snapshot, and each project's handler reuses its last
successful snapshot for `RUNTIME_REUSE_MS` (4 s, below the page's 5 s poll) from
when that read started, so `/api/controls` after `/api/loops` runs no second
`loop-state status` (#66). A write (any non-GET) drops the kept snapshot, the
change stream's recompute always reads fresh (bar the open-issue list's cache
below and the reads kept until their files move, the journal and the learnings
among them, #639), and the preview turns reuse off
(`runtimeReuseMs: 0`). GitHub claim reads overlap local loop reads, and the frontier retains
its separate 60-second cache; past it the last census is served at once while
one background census refreshes it, so only a root with nothing cached waits
on the ~11 s read (#114). The refreshed census reaches a page on the change
stream at that stream's next recompute (a file event or its 30 s fallback).
The open-issue list behind the claims (`issue-list-cache.ts`) is served for
20 s, then stale while one background read refreshes it; through an outage the
last list is kept for up to 5 min while the claims' `github` source still reads
`unavailable`, every operator write drops it, and so does a lease that moved
since the last read, so a loop's own claim shows its label at once. A lease
is stored before its label, so while a new lease's label has not shown yet
every poll reads the list afresh, for up to `LEASE_LABEL_WAIT_MS` (60 s) from
when that lease was first seen or until that lease is gone; not while the list
is failing, when the failed refresh's backoff decides the next read and the
wait resumes once one works. Each lease has its own deadline, so a later claim
never extends an earlier one's wait.

While the GitHub quota the host's loops share is low (#1074), these lists are
read less often, so that what is left goes to the steps that merge. The adapter
asks `frontier/github-quota.ts --json` in the background, at most once a
minute; a CLI that is missing, fails or prints something else means not low.
While it is low:

- the frontier and the two pull request lists read with it are refreshed at
  most every 10 minutes, and the last good read is served meanwhile, each list
  on its own; while one of them has never been read, all are tried every minute;
- the open-issue list is refreshed at most every 4 minutes. A refused refresh
  is still tried again after 20 s, and the last list is kept for up to 10 min;
- moving leases force a read of the issue list at most once a minute per
  project. A claim or release seen in between is owed: the first poll after the
  minute reads the list, and a new lease's label wait does not run out before it;
- an operator write still reads the issue list at once.

So a claim's label can show up to a minute late. The usual times return with
the first poll after an answer that says not low, or after the reset time the
last one named. A project whose tickets are in Linear or Jira keeps the usual
times for its issue list, which GitHub does not serve.

A malformed list is refused before it is kept. A request after a write never
joins a snapshot read that began before it. That takes the issue list off a
warm read's critical path but not below 200 ms: the per-loop reads
(`observe.ts`, `usage.py`, `runner-failure.ts`, `loop-state.ts` per worktree)
still run on every warm read, 306–516 ms on loggd on 2026-12-02, and are #125's. Within each frontier refresh, the open-issue,
closed-issue, and open-PR censuses overlap; native blocker reads start as soon
as the open issues arrive, with the existing concurrency limit.

Each observer reconciles only its selected worktree from the Git registry and
reuses that worktree's timeline for presence, avoiding peer-log reads. Published
journal history uses one listing and one `git cat-file --batch` call for up to
200 entries, once per journal commit across every observer: the first to see a
commit caches what it read (`records/journal-cache.ts`), and the others pay one
`git rev-parse` to find that cache. Reads stay bounded; an output-limit failure
preserves complete entries captured before the limit.

## Projects

The dashboard observes **projects**, listed in the registry at
`$XDG_CONFIG_HOME/ralph/projects.json` (default `~/.config/ralph/projects.json`)
as `[{ id, path, addedAt, source, worktrees? }]`. `worktrees` is the folder the
project's new agent worktrees are created in, as `<agent>-loop` (#693); absent,
they go in `~/orca/workspaces/<project>`. It is host-local, which is why it
lives here and never in `.ralph/config.json`. Every dashboard process on the machine
shares it, and so does the harness, which takes a repository off it when that
joins a project; writes (`projects.ts`) take a lock file and commit by temp-file
rename, so concurrent writers never corrupt it. A lock left by a killed writer
is cleared once it is 10 seconds old, and an edit waits up to 20 for its turn. A project's id is its repo's
directory name: a linked worktree such as `~/.local/share/ralph/workspaces/loggd/ralph-loop`
belongs to `loggd`.

Every page lives under `/p/:project/…` and every API route under
`/api/p/:project/…`; an unknown project is a 404. Unscoped legacy URLs keep
working: a page (`/loops/rafa`, `/usage`, …) redirects into the first
registered project, and an API path (`/api/loops`, …) is answered as that
project's (except `/settings/<section>`, the Factory's own **Settings** pages below).
Both this redirect and `/`'s keep the query, so `/?ticket=5` opens that ticket.
`/` opens the project last used in this browser; with none
registered it asks where the first one is (on this machine or on GitHub) and
opens the dialog on that tab. **Add project** — the dashed tile right after
the projects in the rail, the floor's header button, More on All projects on a phone, or the `a` key —
opens a dialog with two tabs:

- **Local** lists the git checkouts found on this host (a bounded scan of
  `~`, `~/Projects` and the folders registered projects sit in, three levels
  deep; ones already added are marked) and takes a path, absolute or `~/…`.
  A relative path, a missing or non-git directory, and a project already
  registered are refused with the reason, under the field. A second repo with
  the same directory name gets `<name>-2`.
- **GitHub** lists repos with `gh repo list`, or takes a pasted `owner/name` or
  GitHub URL, and clones with `gh repo clone` into `<folder>/<name>`, where
  the folder is the one most registered projects sit in (else `~`) unless
  **Change** names another. If the target exists it clones nothing and offers
  to register the existing checkout as a local project instead. After the
  clone it is exactly a local add.

A toast says the project was added, and its page leads with the setup form
when it has no Ralph config yet.

Adding projects does not multiply the dashboard's cost. Only the project the
page shows gets the **full snapshot** (`gh` issues, frontier, claims, usage
tails, timeline), on the page's 5-second poll. Every other project gets a
**health read** (`health.ts`): the adapter's local read (`loop-state status
--json` and the cached `project-config --json`) and `controls status --json`
per roster checkout whose control record moved. It runs no `gh`, and each project is read at most once
every 30 seconds however often the page asks. It yields the switcher's health
dot — `needs-you`, `degraded` (a loop stale, orphaned or unknown, or its
control record unreadable), `running`, `idle`, or `unknown` when the project
cannot be read — and a **needs-you** count: loops awaiting approval, blocked
(an operator's own pause aside), or stopped on an error, each loop counted
once. The closed switcher shows the total across other projects. Each project
has its own adapter, so its frontier cache and its `gh` reads are its own:
switching back to a project is instant while its cache is warm.

On a wide screen the **Usage** page opens with one header row: the spend scope
(this project, all projects, or this machine) and Refresh; a phone has each
beside the section it belongs to. Under that row, the **Limits** card lists
every provider's plan limits, a row each as the Connectors page lists a Slot:
UsageBar's reading where it has one, else the newest rate-limit reading across
every registered project's logs (each other project's read at most every
30s), labelled **Shared by every project**, so a quiet project never reads as
a healthy plan, and Claude's weekly limit is never drawn twice from two
sources. A meter carries UsageBar's pace mark (where usage would be by now at
an even pace), and a row whose pace runs dry before its reset says so in amber
even under 75%. Projects whose logs could not be read sit behind a Details
disclosure. The **Spend** card follows the range switch: the range's total and
the trailing 7-day, 24-hour and 5-hour figures in one strip (each against the
range's daily average), daily bars with an average line, and the token split.
One tabbed card holds the tables: Tasks (with each task's stage split as a
bar) and Loops (with cost per run), or Projects on all projects, then Models
and Days over the Spend range. A column every row leaves empty (Codex tokens,
unpriced tokens) is hidden. The decisions live in `ui/usage-limits-model.ts`.

On a phone the Limits card is a section of short rows (#1034,
`ui/usage-limits-phone.tsx`): only the providers whose state is red or amber,
worst first, each with the window that explains its state and when that
resets; with none in trouble, the one nearest its limit. The others are in one
closed fold that counts the failed reads first. A row opens a sheet with every
window, its exact reset time, the pace, the account, the plan and the note.
Projects whose logs could not be read are an amber line under the fold, which
opens the reasons. Refresh is an icon beside the section's title. What shows,
and in what order, is decided in `ui/usage-limits-phone-model.ts`.

The Spend card is a section too on a phone (#1035, `ui/spend-phone.tsx`). The
scope is a menu beside the section's title, and there is no menu when only one
scope can be read. Under it come the range, its total with the daily average,
and the most recent figures. The machine's costs are estimates, and what their
star means is said under the total. The chart is lower, and a tap on it opens
the Days tab below. A provider that reports no cost says so beside its name.
The closed fold **Tokens and providers** holds the rest: what each provider
cost, the token split, and where the figures come from. What the section says
is decided in `ui/spend-phone-model.ts`, from the same figures as the desktop's
strip.

The tables are the section **Where it went** on a phone (#1036,
`ui/usage-tables-phone.tsx`): the same tabs, with one line for the time the
costs cover, and a row per record with its cost at the right. A tab opens with
five rows. **Show all** draws the rest, or 50 more at a time in a longer list.
A tap on a task, a loop, a project or a day opens a sheet with what the
desktop's columns and tips say; a model's row is complete, so it opens nothing.
A task's sheet links to its ticket and its loop. With more than ten tasks there
is a search box, and a Filter button for the loop. The **Cost** section of an
agent's page draws its tasks with the same rows. What they say, and the search
and the order both widths share, is decided in `ui/usage-tables-phone-model.ts`.

A project's **status** is derived on every read, never stored: `ready` once
`.ralph/config.json` is on `origin/<baseBranch>`, `setup-pending` while a PR
from `ralph-setup` is open, `needs-setup` when that PR list reads and finds
none. The base branch is the checkout's own config's, else a linked loop
worktree's config's, else the setup PR's base, else `origin/HEAD`: a
`dev`-based project whose main checkout sits behind its base reads ready with
no `gh` at all. A failed `gh pr list` is not `needs-setup`: `GET /api/setup`
answers 503 `ProjectStatusUnknown`, which is not cached, so the next read asks
again (#765). A project that is not ready fetches its base branch when read
(cached for 15s), so a merged setup PR turns it ready by itself. Start, Restart
and Resume work answer 409 `ProjectNotReady` until it is.

A project that is not ready shows setup in place of its agents: while it needs
setup, a form pre-filled from git (base branch, origin), `gh` (repo, login),
`package.json` scripts (`test`, `typecheck`, `lint`, run by the lockfile's
package manager), the repo name, secrets `none` and loops `["ralph"]`. Its
header is a checklist of the four sections (Repository, Loops & merging,
Tracker, Secrets), each done or saying what is left, a click from its section.
Repository is one summary row while git and gh supplied its values, and asks
only for one they could not (a guessed base branch, a missing gh login), with
the fix. Loops & merging groups what runs before a loop opens its PR (the
gates, as chips with an editor behind **Edit**) and before it merges: **Wait
for CI checks**, a tick list of the checks the base branch reported, or
**Merge when the gates pass**, which is the acknowledgement an empty
`requiredChecks` needs. Tracker and Secrets are lists of connector cards
(`ui/setup-connectors.tsx`); the chosen card opens the same form the Add
connector modal draws (`ui/connector-forms.tsx`), and Local is shown, never
chosen. Linear and Jira **Connect** in one step (tested, then
the token saved on this host); a single team or project is picked for you.
Secrets offers the root's dotenv files, marked by whether git ignores them,
Doppler, through the host's own `doppler login`, or 1Password, through the
host's own `op` sign-in (the vault picked, the item typed). The candidate is checked a
moment after each edit by running `project-config --json` against it in a
scratch root, and each problem shows under its section in plain words; one
button opens the PR. While the PR is open the card follows it: opened, CI (its
checks counted from `gh pr view`), the merge, the loops starting, and a recap
of the config read from the local `ralph-setup` branch.

Submitting refuses a dirty main checkout, and a `ralph-setup` branch on origin that the dashboard did not push; one it did push (an attempt
whose `gh pr create` failed) is resumed by opening its PR. Otherwise it switches the main checkout to
`ralph-setup` from `origin/<baseBranch>`, writes the config and the prompt,
coder and plan templates from `examples/`, commits (without hooks: a fresh
clone has no dependencies installed), pushes, runs `gh pr create`, and switches
back. An attempt that fails before its commit unstages what it added and puts
every file back as it was, ignored files included.

## Host settings

Settings has two scopes, listed side by side in the sidebar it switches to
(`ui/settings-nav.tsx`, sections in `ui/settings-sections.ts`). **Factory**,
at `/settings/<section>`, is what applies to the whole factory on this
machine: General (the time zone and the loops' memory limit), Claude accounts (the logins every project's
agents pick from), Automations and Notifications (the phones and desktops that
[get the host's alerts](#alerts-on-a-phone-or-desktop)). **Projects** lists every project, each
opening to its own pages at `/p/:project/settings/<section>`: General, Gates,
Worktrees, Agents (which account each agent runs on, tagged Factory default,
Project default or Override), Connectors, Prompts and the Danger zone. The
sidebar footer's **Settings** opens the project's General page, and the gear in
the header of All projects opens the Factory's, as More does there on a phone; with no
project registered yet the Factory pages draw in a bare shell. On a phone both
open the page itself, and its title opens the sections. `/settings`,
`/p/:project/settings`, and the old `/p/:project/automations` and
`/p/:project/connectors` redirect to their new pages.

On a phone (#1038) the header's title is a button, and its sheet
(`ui/settings-menu-phone.tsx`) lists every section, the scope of the page on
screen first: a project's seven or the Factory's four. **Another project** is a
second view, and opens the same section there. Unsent edits are counted beside
their section and stay on the way to another section of the project; a move that
would lose them asks first. What is listed, and in which order, is in
`ui/settings-menu-model.ts`. A project's section starts with one line
(`ui/settings-top-line.tsx`) in place of the title, the intro and the scope
chip: the repositories to choose from, where there are several and the section
is of one, and where changes go (Changes open a PR, Saved on this machine, or
Read only). In the Danger zone **Remove project** opens a sheet
(`ui/danger-phone.tsx`): nothing is sent before its red button, and a refusal
shows in the sheet, which stays open; one that comes after it was closed is
under the button.

Factory General's first setting is **Time zone**: Automatic (each viewer's browser
zone, the default) or a named IANA zone picked from a searchable list, with
the current time and UTC offset in that zone beside it.

Its second is **Loop memory**, the limit all loops of the machine share on
`ralphloops.slice`: Default (50% of the memory, 25% of the swap), Off, or
Custom with a size for each, in whole percentages of the machine's or gigabytes
(`12G`). Memory takes 10% to 100% or at least 4G, swap 0% to 100% or 0G and up;
a size out of range is refused with the reason. It applies when a loop next
starts, and every running loop in the slice then shares it. The rule for a size
is `loop-memory.ts`, which the page and the server both use, and `start.sh`
reads the setting through `loop/loop-memory.ts`. What the limit does, its kill
of last resort, what does not count towards it and how to read it are in
`docs/operations.md`, "The memory limit all loops share".

Both values are stored once for the host in
`$XDG_CONFIG_HOME/ralph/host-settings.json` (default
`~/.config/ralph/host-settings.json`) as
`{ "version": 1, "timeZone": …, "loopMemory": … }`,
so every browser and the remote page read the same ones (`/api/host-settings`
below). Each section saves only its own field and the server keeps the other.
The page's hook `useTimeZone()` (`ui/use-reads.ts`) gives the
effective zone, the stored one or the browser's under Automatic.

On a phone (`ui/host-settings-phone.tsx`, #1050) the two are flat groups on one
screen: a select, the fields of its choice, and a line that says what is set
now. The prose is behind each heading's help. **Save** is drawn only while its
own setting has a change, under it, with any problem above; when a new limit
applies is said while it waits. The remote page shows both values as text and
says once that they are changed on the machine.

A project's General page also has its **Repositories** (#926, `ui/project-repos.tsx`,
the local page only): the project's name, and each repository with its label,
folder and where its setup stands. **Add repository** picks a checkout or clones
one, then shows the harness's own plan, whose short names and labels can be
changed; **Remove** shows its plan too. The confirm button works only while the
plan on screen is the answer to what is typed, and a refusal is shown in the
harness's words. A repository that is not set up has its setup form in its row,
without the tracker, which is the project's. Where the project's agents have no
worktree yet, the row has **Create their worktrees** (#927). In the backlog, a ticket in For you
because no repository is clear has **Send to…**, which labels it; on a phone its
sheet has a button for each repository.

On a phone General is rows (#1040): each setting shows its value and opens a
sheet (`ui/setting-row.tsx`, for any settings page). The config's fields
(`ui/general-phone.tsx`) keep what is typed when the sheet closes and go out
with the save bar; the project's name and limit (`ui/project-repos-phone.tsx`)
have a **Save**, and the sheet stays open with the reason when it is refused.
A repository's sheet has its folder, what is wrong, its setup form, and
**Remove from project**, which shows the plan first. What a row says is in
`ui/general-phone-model.ts`; what both widths do is in `ui/project-repos-shared.tsx`.

On a phone Gates (`ui/gates-phone.tsx`, #1041) opens on how the last run went,
"Failed at test, 2 of 5 passed", with **Run all** or **Stop** beside it, then a
row per gate in run order. A gate's sheet has its state, exit code and time; its
output, open at the last lines when it failed; the name and the command, which
wraps but stays one line of text; **Run** or **Stop** at the foot; and **Remove
gate**, which only edits the draft. **Add gate** offers what `package.json` has,
or a blank one. Required CI checks and Files that block startup are a row each,
with their chips in a sheet. A row of the draft has no name of its own while one
is typed, so `ui/draft-row-ids.ts` gives each an id. The run's text is in
`ui/gate-run-model.ts`; both widths share the run (`ui/use-gate-run.tsx`) and the
two lists (`ui/gate-lists.tsx`).

On a phone Worktrees (`ui/worktrees-phone.tsx`, #1042) opens on the registrations
whose folder is gone, in one amber row: its sheet names the paths, asks before
it cleans up and then lists what was pruned or skipped. **Agent worktrees
folder** is a row whose sheet says while you type whether the folder can be
used, with **Reset to default** apart. Each setup step is a row (its number,
name, time limit and command, and a mark on the dependency install), edited,
moved and removed in its sheet; **Add step** offers what the main checkout
suggests, or a custom one, and one line says how much of the 150 s is left.
**Worktrees on this machine** is a fold, closed each time the page opens, whose
line counts every use; it lists the strays first, eight and then all. The order
and the counts are in `ui/settings-model.ts`, the steps' marks and time in
`ui/worktrees-phone-model.ts`. Both widths share the folder and the clean-up
(`ui/worktrees-shared.tsx`); a step's sheet shares its fields with a gate's
(`ui/draft-sheet-parts.tsx`), and its removal (`ui/use-row-removal.ts`).

On a phone a project's Agents section (`ui/agent-accounts-phone.tsx`, #1043)
opens on a card per spent account, with who waits, **Switch them** and **Try
again now**; its answer stays there after the alert is gone. Then come the
registry's problems, a row for **All agents**, a strip that filters by state,
and a row per agent: stopped, waiting, then the rest. The order is set when the
page opens and when the filter changes, so a poll moves no row. A row's sheet
has the state in full and both choices as lists; a pick saves at once and leaves
**Undo**. The order, the counts and the words are in
`ui/claude-accounts-model.ts`; saving and undoing, which the desktop's table
does too, is in `ui/claude-accounts-shared.tsx`.

On a phone Connectors (`ui/connectors-phone.tsx`, #1044) is a row per Slot with
who is connected; one with a connector that could not be read is amber and
comes first. A problem that names such a connector is in its Slot's sheet, any
other is an amber line on top (`WarnLines` in `ui/phone-parts.tsx`). The sheet has each connector's state, account and
detail, and **Add or change** opens **Add connector** on that Slot: a sheet as
tall as the screen, whose search and Slots stay while the apps scroll. A form of
`ui/add-connector.tsx` takes the place of the list, with its buttons in the foot;
the wide page draws the same form in its dialog. **Disconnect** asks under its
app, and its answer is still there when the sheet opens again. **Refresh** is on
the section's top line. A running Create with agent chat has its button above
**Add connector**, and goes on when the phone is turned.

On a phone Prompts (`ui/prompts-phone.tsx`, #1044) is a row per fragment, the
broken ones first with the reason, and a row per role's rendered prompt, "coder,
as ada". A tap opens the text over the whole screen, wrapped, so it scrolls only
down. The rows of both sections are decided in `ui/connectors-model.ts` and
`ui/prompts-model.ts`.

Every absolute time a page shows (loop panes, trails, notifications,
settings, gate runs, the project rail and the rest) goes through one
formatter, `ui/time-format.ts`, bound to that zone by `useTimeFormat()`, so a
change of setting re-times every page without a reload and full stamps name
their zone. The intake page is the exception: it stays on its fixed Chile
clock (`ui/chile-time.ts`). Relative times ("3 min ago") have no zone.
`ui/time-format-guard.test.ts` fails on any other `toLocale*String` or
`Intl.DateTimeFormat` in the UI; format numbers with `Intl.NumberFormat`.

The dashboard's own copy buttons go through `copyText()` (`ui/copy-text.ts`),
which says whether the text was copied and never throws;
`ui/copy-text.test.ts` fails on any other use of `navigator.clipboard` in the UI.

## The intake page

`/p/:project/intake` is the clerk's intake page (felipearos/ralph#459). It
stands alone, with its own shadcn navbar and collapsible sidebar, in Spanish. The Slack canvas holds at most
`clerk.rowCap` rows a section, and links here on its `Ver todo el backlog:`
line once `clerk.dashboardUrl` is set. Each table pages its rows (10, 25, 50 or 100, 25 by default); a
filter change goes back to the first page, the minute's refresh does not.

- **On a phone** Tickets is no table but a list of record rows
  (`ui/intake-phone.tsx`, #1070) in a page that scrolls as one: the summary, then
  the state, the team's key (else the intake key), who reported it and the date
  (in Historial, when it was closed). The first 15 show, and **Mostrar todos**
  opens the rest. A tap opens a sheet with every stage of the trail, every
  field and **Abrir ticket**. A first read that failed offers **Reintentar**.
  **Filtros**, beside the search, opens one sheet with the four filters and
  **Ordenar por** (#1071), and says how many filters are on; the sort and the
  search are not counted. The sort offers the board's order and every column of
  the desktop's table, Fecha and Hora as one; a ticket with no value goes last in
  both directions. **Limpiar filtros** there keeps the search and the sort. A
  change of tab, search, filter or sort goes back to the top of the list.
  `sortTickets` and `sortGroups` in `ui/intake-model.ts` decide the order and
  what the sheet offers.
- **Métricas on a phone** is lists too (#1072): each row of a table is a record
  with its key numbers, and a tap opens a sheet with every column of the
  desktop's table. **Ordenar** offers the order the rows came in and every column
  the desktop sorts by; each table keeps an order of its own over a change of
  tab, and the tab stays when the phone is turned. What the numbers leave out or mix in is one closed fold under the list.
  The password form is at the top of the page, where a keyboard does not cover
  it. A first read that failed offers **Reintentar**. A refused read takes the
  numbers away and closes the open sheet, and no later failure brings them
  back, only a good read. `ui/intake-metrics-model.ts` decides
  what a row and its sheet say and how they sort, `ui/intake-metrics-phone.tsx`
  draws them, and `ui/intake-metrics-tabs.tsx` has the tab rows, which the
  desktop shares.
- The navbar, filters and tabs remain visible while each table scrolls; its
  column headers stay pinned. The navbar offers **Claro**, **Oscuro** and
  **Sistema**, saving the choice in the browser and following system changes
  in Sistema mode. The sidebar switches between Tickets and Métricas and
  keeps the GitHub and Jira shortcuts at the bottom: the clerk's
  `prRepos` and its two Jira boards, read from config with each snapshot.
- **Tickets** has three tabs, each a sortable table with filters on status,
  app, difficulty and assignee kind. **Recientes** lists the rows the canvas
  shows. **Backlog** lists every open ticket. **Historial** lists the closed
  and moved tickets. The first column, **Seguimiento**, shows the furthest
  stage a report reached (PR, then the OA ticket, then the OAI ticket, then
  the Slack report) and opens a menu of every stage, oldest first, each
  linked and dated in Chile time. **Fecha** and **Hora** are the report's
  date and time in Chile; sorting either sorts by the whole timestamp.
  Long summaries end in an ellipsis and open in a full-text dialog. Priorities
  display in Spanish. Seguimiento's status glyph distinguishes draft, open,
  merged and closed PRs, plus work, review, blocked and paused states; a team
  blocker remains visible even when a PR is the furthest stage. Custom workflow
  names retain their text with an unknown-state icon. The separate Estado
  column is omitted; intake details remain in the Seguimiento menu.
- **Where the stages come from.** The Slack permalink and reporter are read
  off the ticket's `Reportado por … en Slack:` line. The OA key comes from
  the move's comment, else the sweep's record; a held move shows as
  `Pendiente de mover a OA`. The OA statuses are one Jira search per rebuild.
  The PRs are the newest of each `clerk.prRepos` repo (none when it names
  none), one `gh pr list` per repo, cached in
  `<loop>.pulls.json` beside the store for 15 min; a PR counts when its
  title, body or branch names the OAI or OA key. Open drafts are read from
  GitHub's `isDraft` field and appear as `borrador`. A failed read is a note in
  the gate's log and an emptier column, never a failed poll.
- **Métricas** has five tabs. Three summarise the reports by reporter, app and
  week: valuable vs noise, confirmation latency, override rate per field, and
  the top clerk-to-person changes. The fourth, participation, shows who
  reports and how lately. The fifth, **Precisión**, measures the clerk
  against its confirmers (`clerk/metrics.ts` `precision`): per field, the
  share of confirmed tickets left as proposed and the commonest changes; per
  week, the share confirmed with no change; and every correction (ticket,
  field, agent and person values, who, when), newest first. A ticket filed by
  hand had no proposal and is left out. It sits behind the same password.
- **Where the data comes from.** On every canvas rebuild, the clerk gate
  writes the tickets it read to `<git-common-dir>/ralph/clerk/<loop>.intake.json`.
  A live read covers only the open tickets and the last week's closed ones,
  so the file keeps what earlier rebuilds saw. `clerk/clerk-intake.ts --json`
  prints that file, and `--metrics --json` prints the `clerk/clerk-metrics.ts`
  rows. `intake-adapter.ts` runs both through the CLI read (`cli-read.ts`)
  over its injected executor, caches each for 30 s, and the bridge pushes
  them as the `intake` and `intake-metrics` snapshot keys. A read that fails
  or prints no JSON is an unavailable view with a Spanish reason, never an
  error.
- **Locally** there is no login, so the session answers `local`.
- **Remotely** the metrics are behind `RALPH_INTAKE_METRICS_PASSWORD`, checked
  in the function by `remote/intake-auth.ts`:
  - A right password gets a signed, HttpOnly session cookie that lasts 12 h.
  - A wrong one waits 1 s. After 10 wrong guesses in 15 min, that client gets
    a 429.
  - With the variable unset, the metrics are locked for everyone, and the
    page asks the team to have the operator set the password.
  - The page says it in Spanish: "Contraseña incorrecta", and on a 429 the
    Entrar button counts down the `retry-after` ("Espera 0:47"). The field is
    focused, and selected after a miss. While the metrics are locked the
    sidebar's Métricas item carries a lock; once open, one line above the
    numbers reads "Sesión abierta · Métricas calculadas HH:MM (Hora de Chile)",
    or "Sesión abierta · Calculadas HH:MM" on a phone (with the date too when
    they were computed on an earlier day, or the day alone on a phone), with
    **Cerrar sesión**, and says so when a logout fails.
- **Who can open it.** The main remote deployment sits behind Vercel
  Authentication, so only the operator can open it there. For the team, a
  second Vercel project can serve the page alone:
  - Set `RALPH_REMOTE_SURFACE=intake`, which serves the intake routes and
    nothing else, and turn Vercel Authentication off. The build reads the
    same variable and flags the shell, so every page there but
    `/p/:project/intake` shows "Página no encontrada", never the loop
    dashboard. Changing it needs a redeploy, not just a restart.
  - Point its `RALPH_WEB_DATABASE_URL` at the `ralph_intake` role, which
    `remote/intake.sql` creates. That role reads only the two intake keys,
    through `ralph.intake_snapshot`.

## HTTP surface

Paths below are shown unscoped; each is also served under `/api/p/:project`.

- `GET /api/intake` — the intake page's tickets: `IntakeView`. Open.
- `GET /api/intake/metrics` — `IntakeMetricsView`. Remotely, it answers 403
  `MetricsLocked` with no password configured and 401 `Unauthorized` without
  a session.
- `GET /api/intake/session` — `{ access: "local" | "unlocked" | "locked" | "unconfigured" }`.
- `POST /api/intake/login` `{ password }`, `POST /api/intake/logout` — remote
  only. A login answers 200 with the session cookie, 401 `WrongPassword` or
  429 `RateLimited`.

- `GET /api/projects` — `{ projects: [{ id, path, addedAt, source }] }`, in
  registration order.
- `GET /api/projects/health?selected=<id>` — `{ selected, projects: [{ project,
  readAt, health, needsYou, needs: [{ loop, reason }], loops, running, problem,
  sleep }] }`: every registered project but `selected`, in registration order, from
  the local health read (no `gh`, cached 30s per project; while another
  project's page streams, that project's hub re-reads it on change and
  refreshes the cache, #729). `reason` is
  `approval`, `blocked` or `errored`. A project that cannot be read is
  `unknown` with its `problem`, never a failed response. `sleep` is
  `{ since, why, until }` while the project is asleep (the rail's moon), null awake,
  and absent when the sleep CLI could not be read; it is cached with the
  health, and a sleep or wake from the page drops that cache. Served at the
  top level, not per project.
- `GET /api/projects/sources` — `{ home, cloneParent, checkouts: [{ path,
  registered }] }`: the checkouts the add dialog offers and the folder a clone
  lands in by default. Local only.
- `POST /api/projects` — `{ source: "local", path }` (absolute or `~/…`) or
  `{ source: "github", repo, parent? }` (`parent`: the folder to clone into); 201 `{ project, status }`, or a refusal
  `{ error, message }` (`path` on `CloneTargetExists`). `status` is null when
  the project registered but its setup state could not be read. Either body may
  carry `name` (#926): one that differs from the folder's gives the project its
  file, and `nameProblem` says why it could not, with the project added all the same.
- `GET /api/repos` — `{ name, cap, repos: [{ key, slug, label, path, home, setup,
  problem }] }` (#926): the project's repositories, home first, each with the
  same `setup` as `GET /api/setup`, or null and why. `cap` is the most open pull
  requests its loops may have, or null (#928). A project of one
  repository with no file has one row, whose `key` and `label` are null.
- `POST /api/repos` — changes them through `projects/projects.ts`
  (`project-repos-adapter.ts`): `{ action: "add", path, key?, label?, homeKey?,
  homeLabel? }`, `{ action: "remove", key }`, `{ action: "rename", name }`,
  `{ action: "cap", max }` (a whole number of at least 1, or null for none) or
  `{ action: "route", ticket, repo }`, which labels a ticket for one of them. →
  `{ dryRun, steps, notes, repos }`. With `dryRun: true` the same answer says
  what it would do and nothing is written. 409 `ProjectRefused` in the harness's
  words, with `problems` when there are several; 502 `ProjectsUnavailable` when
  the CLI did not answer.
- `POST /api/repos/clone` — `{ repo, parent? }` → `{ path }`: clones and adds
  nothing. All three are local only.
- `GET /api/github/repos` — `{ repos: [{ nameWithOwner, description, isPrivate }] }`.
- `GET /api/setup` — `{ project, status, baseBranch, pr }`, or 503
  `ProjectStatusUnknown` while `gh` cannot list the setup PR. While pending,
  `pr` also carries `checks` (`{ total, passed, failed, pending }`, null when
  `gh pr view` fails) and `recap` (the setup branch's loops, required checks,
  tracker and secrets; null when the local branch cannot be read).
- `GET /api/setup/defaults` — `{ project, config, detected, checksSeen,
  checksRead, gatesFrom, envFiles }`: the pre-filled candidate; which of repo,
  owner and base branch git and gh supplied; the checks the base branch
  reported, and whether they could be read at all (an unread list never
  preselects merging without CI); where the gates came from; and the root's
  dotenv files with whether git ignores each (names only).
- `POST /api/setup/secrets/test` — `{ runner: "doppler", project? }` →
  `{ ok, workplace, projects, configs?, configsError? }` or `{ ok: false, reason, message }`:
  what the host's `doppler` CLI is signed in to. `{ runner: "1password" }` →
  `{ ok, account, vaults }`: who the host's `op` is signed in as and the vaults
  it sees, each `{ id, name }` (the picker writes a vault by id when the config
  refuses its name) (`op whoami`, `op vault list`; never an item or a value, #166). A
  whoami that says signed out while the vault list answers is the desktop
  app's integration: `ok`, with an empty `account`.
  Local only; no token crosses it.
- `POST /api/setup/validate` — `{ config }` → `{ valid, problems }`. This,
  `GET /api/setup/defaults` and `POST /api/setup` take `?repo=<key>` for another
  of the project's repositories (#926): 404 `UnknownRepository` for a key it
  does not have.
- `POST /api/setup` — `{ config }` → `{ project, branch, files, pr: { url } }`;
  422 `InvalidConfig` with `problems`; 409 `NotNeedingSetup`, `CheckoutDirty`
  or `SetupBranchExists`; 502 `SetupFailed` with the failing command's reason.
- `POST /api/start`, `/api/restart`, `/api/resume-work` — 409 `ProjectNotReady`
  (with the project's `status`) until it is `ready`; 503 `ProjectStatusUnknown`
  when the status cannot be read.
- `POST /api/projects/remove` `{ project, confirm: true }` — unregister a
  project: `{ project, outcome: "removed" | "refused", why, running }`. Only
  the registry changes; the checkout, its worktrees and the GitHub repo are
  never touched. Refused while any of the project's supervisors is alive or
  cannot be seen (`running` lists them), and when `RALPH_DASHBOARD_ROOTS`
  makes the registry read-only. Served at the top level, not per project.
- `GET /api/host-settings` — `{ version: 1, timeZone, loopMemory }`: the host's own
  settings, read from `$XDG_CONFIG_HOME/ralph/host-settings.json` (default
  `~/.config/ralph/host-settings.json`). `timeZone` is an IANA zone, or `null`
  for Automatic (each viewer's browser zone). `loopMemory` is `"off"`,
  `{ high, swap }`, or `null` for the default limit. A missing, unreadable or
  malformed file, or a bad value, reads as `null`. Served at the top level, and relayed to
  the remote page as the global snapshot `_/host-settings`.
- `POST /api/host-settings` `{ timeZone?, loopMemory? }` — change the fields
  the body carries and keep the rest (temp file and rename): the new view, or
  400 for a body with neither field or of another shape, a zone the runtime
  does not know, or a limit out of range. Local only, like the other Settings actions.
- `GET /api/harness-version` — `HarnessVersionView`: the server's last reading of
  the harness the loops run (#941), taken in the background, so it answers at
  once; `readAt` is null before the first one. About the host, so it is served
  at the top level and published once, as the global snapshot
  `_/harness-version`.
- `GET /api/push` — `PushView`: the operator's phones and desktops, as
  `push/push.ts view` lists them (#871): the public key a browser subscribes
  with, whether alerts are on, every kind of alert with its default, the ids of
  the host's projects, and each device's id, name, origin, dates, last result
  and choices (#873). Never an endpoint or a key. About the host, so it is served at
  the top level and published once, as the global snapshot `_/push`. A 502
  `PushUnavailable` when the CLI does not answer.
- `POST /api/push/devices` — one change to them, named by `action`:
  `{ action: "register", endpoint, keys: { p256dh, auth }, name, origin }`,
  `{ action: "rename", device, name }`,
  `{ action: "choose", device, kinds?, projects? }` (`kinds` maps a kind to true
  or false, `projects` is a list of ids or null for all of them, and what is not
  named stays), `{ action: "remove", device }` or `{ action: "test" }`, which sends one message to every device. Answers a
  `PushDeviceResult`; a refusal of the CLI is a 409 `PushRefused` in its
  words. An endpoint and its keys are secrets: they go to the CLI on stdin,
  and no answer, error, audit line or log repeats them. The parser
  (`parsePushDevice`) refuses an endpoint outside the push services' hosts,
  and quotes no value it refuses. Relayed as `push-device`, under the global
  project `_`: it takes the bridge's kill switch and the rate limit like any
  command, belongs to no project's loops, runs one at a time with the other
  push commands, and expires after a minute. The id field is `device` because
  the relay stamps its own `id` over the body's. When such a command ends
  (done, refused, failed or expired), the trigger `command_wipe_push_body`
  replaces its stored body with `{}`. It is never run twice: a bridge that
  restarted, or could not write how one ended, ends it as failed within
  minutes. A double click is one command only until the first has ended,
  since its body is gone by then. A store created before it needs
  `remote/migrations/20261223-push-device-command.sql`, which is safe to run
  twice; until then the remote function answers a 503 `StoreOutdated` ("the
  hosted store needs an update first…") before it tries to store the row, and
  everything else works.

- `GET /api/claude-accounts` — `ClaudeAccountsView`: the host's registered
  Claude accounts (login, address, spent-limit time), the config directories
  found but not registered, and the rule and current account of the project
  and each loop. Local only; a CLI failure is a view with `problem`.
- `POST /api/claude-accounts` — one of `{ action: "add", name, dir }`,
  `{ action: "remove" | "clear-limit" | "login", name }`,
  `{ action: "assign", target: "*" | <loop>, use, onLimit }`,
  `{ action: "assign-env", target }`, `{ action: "unassign", target }` →
  `{ ok, message, view }`; 400 on a malformed body. Each runs one verb of
  `runners/claude-account.ts`; the assignments are the host override loops read
  before their next iteration, and `login` opens a terminal on the host
  running `CLAUDE_CONFIG_DIR=<dir> claude` for the operator to type `/login`
  (refused, with the line to run by hand, without a display or a terminal).
  Local only.
- `GET /api/connectors` — `ConnectorsView`: the project's Connectors Slot
  by Slot, each `connected`, `not-connected` or `unknown`, as whom and, for
  Sentry, `via` the role whose token connects it (`sentinel` or `verifier`), read
  by running `connectors/connectors.ts --json` in the checkout holding the project's
  config (#159). Each Slot carries `several`, true only for chat and
  notifications, the one Slot that holds more than one Connector (#165). Local only, since it reads this host's credentials and
  sign-ins; a failed or malformed run is a view with no slots and a problem,
  never an error status, and a malformed slot or connector entry is left out
  with one problem naming its place. GET only.
- `POST /api/connectors/test`, `/api/connectors/save`, `/api/connectors/remove`
  — `{ connector, token?, org?, project?, host?, retryToken?, channel?, site? }` →
  `ConnectorTestResult`, `ConnectorSaveResult` or `ConnectorRemoveResult`
  (#160, #162, #163, #164, #165). `connector` is `sentry`, `posthog`, `vercel`,
  `netlify`, `buildkite`, `slack` or `discord` (its `token` is the channel
  webhook URL); `host` is PostHog's (an EU or self-hosted URL); `retryToken`
  (Buildkite's optional retry token, ≤ 4096 characters), `channel` (Slack's
  channel id, ≤ 64) and `site` (Netlify's site id or `*.netlify.app` name,
  ≤ 128) ride on stdin beside the token, and
  every secret sent is redacted from what comes back. Each runs one verb
  of the host connector store, `connectors/store.ts <verb> <connector>
  --project <id>`, the token on stdin and never in argv; `connector` must be
  one of `STORABLE_CONNECTOR_IDS` and test/save need a non-empty `token`
  (≤ 4096 characters), else 400. A refused token or a CLI failure is a 200
  `{ ok: false, message }`; no response ever holds the token. Local only.
- `POST /api/settings/connector` `{ tracker: <block> | null }` or
  `{ secrets: { runner: "doppler", project, config } | { runner: "dotenv", file } | { runner: "1password", vault, item } | { runner: "none" } }`
  or `{ slack: boolean }` or `{ discord: boolean }` or
  `{ verifierDeploy: { source: "netlify", site } }`
  — `ProposeProjectResult` (#161, #162, #164, #165, #166): propose the project's issue tracker
  (`null` is GitHub issues), secrets manager, Slack or Discord plugin (on adds
  `slack` or `discord` to `plugins`) or the verifier's Netlify deploy source (replaces
  `verifier.deploy`) as a
  config PR, exactly one per request (else 400; `from` goes only with a
  tracker or secrets disconnect). Validated by `project-config --set-connector --at
  origin/<baseBranch>` (the edit as JSON on stdin; `secrets.withhold` is
  carried over there, never set), pushed and linked again like `/api/settings/project`;
  an edit the base branch already resolves to is refused "nothing to change".
  The tracker of a project of several repositories is in its own file (#928):
  `projects.ts tracker` writes it, no PR opens, and the answer is
  `{ outcome: "saved", notes }`. Local only.
- `POST /api/setup/tracker/remove` — `TrackerRemoveResult` `{ removed }`
  (#161): deletes the project's stored Linear/Jira credential from this host
  through `tracker/tracker.ts connect-remove --project <id>`; `removed` is
  false when there was none. Takes no token. Local only, POST only.

  The Connectors page's Add connector modal connects and disconnects Linear,
  Jira, Doppler and 1Password through these two routes, drawing the same cards and forms
  as project setup (`ui/connector-forms.tsx`). Linear and Jira store their
  credential on Connect, then open the setup PR writing the tracker block;
  Doppler and 1Password open the PR writing the secrets runner. Disconnect opens the PR
  taking the block out (`{ tracker: null, from: "linear" | "jira" }` or
  `{ secrets: { runner: "none" }, from: "doppler" | "1password" }`); `from` names the card
  clicked, so a stale card (the base branch moved Linear → Jira, or Doppler →
  dotenv, since the page loaded) is refused with "reload the Connectors page"
  rather than taking out the new one. For Linear and Jira an opened or
  already open PR keeps the stored credential, since running loops still read
  the tracker until it merges and they restart; only when that PR is refused
  as nothing to change (the base branch reads no Linear or Jira tracker) does
  Disconnect ask to remove the credential, and the remove route refuses too
  while the project's checkout config still names Linear or Jira (pull the
  base branch and restart the loops first) or cannot be read. Any other
  refusal or failure keeps it. A chosen card that is not connected
  (credential missing, Doppler signed out) shows Disconnect beside Add, and so
  does a Linear or Jira the config no longer names whose credential is still
  stored (`stored: true` on the connector), so a leftover token can be
  removed. A stored credential of one tracker, chosen or not (a setup PR still
  open), holds the other's Add, and `tracker.ts connect-save` refuses to
  overwrite it with the other kind. Project setup, while the checkout has no
  `.ralph/config.json` for a loop to read, may switch it: its save passes
  `connect-save --replace`, and Disconnect removes the credential there.

  The modal's Custom section holds **Create with agent** (#167): an app name
  and a Slot open the chat sheet as a fresh session, `POST /api/chat`
  `{ create: { app, slot } }`. The server first reads the lineup: when its
  default orchestrator is not a `claude` model it can run (another runner, no
  orchestrator model, an unreadable lineup) the chat is refused, 409
  `LineupUnavailable`, and nothing is made; it never falls back to the host's
  default model. Then it makes a new clone of the harness
  (`git clone --shared`, its `.git` inside it, so nothing the agent writes is
  part of the harness's `.git`) on branch `connector/<slug>-<id>` from
  `origin/main`, outside the checkout the loops and the dashboard run from,
  runs `bun install --frozen-lockfile` in it (the turns have no network), and
  seeds the first turn with `chat-connector-seed.ts`'s prompt for that Slot.
  Its turns run on the lineup's default orchestrator model with a loop
  orchestrator's own flags and rails
  (`runners/claude-orchestrator-settings.json`, `--strict-mcp-config`) and
  skip permissions, so the boundary is the OS sandbox
  (`createSandboxSettings`, drawn like Fix's): no network, no `gh` token, no
  write to the live harness checkout, and a turn on a host without
  bubblewrap and socat is withheld. Exactly one command runs outside it,
  pinned to the chat's clone and branch:
  `<harness>/dashboard/connector-push.sh <clone> <branch>`. Not `git push`
  and `gh pr create`: those read the clone's git dir, which the agent can
  rewrite whole (a `core.sshCommand`, `core.fsmonitor` or credential helper
  there would run unsandboxed). The script trusts nothing in the clone: it
  fetches the branch into a fresh bare repo in its own temp dir, pushes it
  from there with hooks off, and opens the PR with `gh pr create --repo`,
  its title and description from the branch's first commit (no
  `--body-file`, which could post a host file). It sits in the harness, which
  the agent cannot write, so it cannot be changed under the chat. `createDenies` stay as tripwires on the obvious
  spellings: no edit under the harness, no `gh pr merge`, `gh pr comment` or
  `gh issue comment` (the queue's door), `gh pr review`, `gh api`, push to
  `main` or force-push. So the agent can commit, push and open the PR against
  the harness, but not land it; nothing it writes is active until a person
  merges that PR and the harness is deployed. No name-guard pre-push hook is
  installed in the clone: the push script runs no hook, and one would be
  agent-written code running outside the sandbox; the PR's review catches a
  client name. Its
  environment is an allowlist of the dashboard's (`createEnv`: the shell's,
  locale, config dirs and `claude`'s own), and its transcript sits beside the
  clone (`<clone>.chat-<id>.jsonl`), not inside it, so the agent's own
  test runs never see it change. Such a chat has no loop: `/mode`,
  `/stop-and-fix` and `/handback` answer 409 `CreateChat`. While one exists
  the page shows its button, which reopens the sheet; a new press (asking
  first if its agent is answering) or leaving the page ends it. The worktree
  stays after the chat ends, since its branch is the agent's work; remove it
  with `git worktree remove` once the PR is in.

- `GET /api/automations` — `AutomationsView`: every automation (its spec, its
  next slot as `automations.ts` computes it, its last run), the newest runs
  (at most `AUTOMATION_RUNS_LISTED`), and whether the systemd user timer that
  fires them is active, with the command that installs it. Local only; a CLI
  failure is a view with `problem`. Served at the top level, not per project:
  an automation reaches one project, or every one when its `project` is null.
- `POST /api/automations` — an `AutomationSpecView` (`id: null` creates) →
  `{ automation }`. The route checks the shape, the lengths and the id; the
  CLI judges the cron line, the timezone and the project, and its refusal is
  422 `AutomationRefused` with its sentence. The spec reaches the CLI on stdin.
- `POST /api/automations/remove` `{ id }` → `{ removed: true }`.
- `POST /api/automations/enabled` `{ id, enabled }` → `{ automation }`: pause
  or resume it.
- `POST /api/automations/run` `{ id }` → `{ run }`: run it now, detached; the
  answer is the run as it starts. Each of these runs one verb of
  `automations.ts` (`save`, `remove`, `enable` / `disable`, `run`); local only.

The Automations page (Factory Settings, `/settings/automations`, `ui/automations.tsx`) draws
them: an Automations tab grouped Active and Paused, a Runs tab with the last
day's and week's successes and failures, and the editor that creates or edits
one, from scratch or a template. The editor is a dialog; under 768 px it is a
full-height sheet of one column (#1046), with the timezone, grace, precheck and
worktree folded into "More options", which opens by itself when a save fails on
one of them. Only Cancel or a save closes the sheet; Escape and a tap outside do
not. The page opens on every automation; its filter narrows it to one project or
the factory-wide ones. Under 768 px both tabs are rows (#1047,
`ui/automations-phone.tsx`): a failed automation first, then a missed one, then
the soonest next run, with the paused ones in a closed fold, ten rows before
"Show all". Each tab has a strip of counters, taken after the filter and the
search, and a tap on one keeps just the rows it counts; failed and missed count
active automations only. A row opens a sheet with all its table shows. An
automation's sheet has Run now, Pause or Resume, and Edit in its foot, and
Delete apart, which asks in the sheet's second view. The answer shows in the
sheet, or in a toast when the sheet is closed; a deleted one is named over the
list. On a phone the "Factory · applies to every project" chip of all four
Factory sections is behind the header's help button. The demo answers
the read with a fixed fortnight of automations, a run in every status among
them, and refuses the writes.

### Agents

- `GET /api/agents` — `{ project, baseBranch, pending, problem }`: the agents
  whose worktree exists but whose name the project's roster does not list yet
  — worktrees whose `.ralph/loop-name` is outside the main checkout's `loops`.
  Each is `pending-merge` until `origin/<baseBranch>` names it, then `ready`,
  with its roster PR (`gh pr list --head ralph-roster/add-<name>`). A `ready`
  agent whose supervisor is alive has been started and is left out, however
  stale the main checkout's branch is. The base branch is as last fetched —
  every running loop fetches each iteration, and a Start fetches first — except
  when a roster PR reads as merged and that ref does not list its agent yet:
  then this read fetches the base branch, at most once a minute per PR. It moves
  only `origin/<baseBranch>`, never a checkout. Each agent's roster PR is looked
  up at most once a minute per process (#939), since the page polls this read
  and every loop shares the same GitHub limit; "no PR" is reused too, a failed
  lookup is not. Adding an agent, opening its PR again, merging it and
  cancelling it from the dashboard show on the next read; checks, mergeability
  and a merge or close made on GitHub can show up to a minute late. Merge and
  Cancel always ask GitHub themselves.
- `GET /api/labels` — `{ project, repo, labels, problems }`: every label the
  roster's loops need, from `loop/preflight.ts --labels --loop <name> --role
  <role>` per loop plus `ready-for-agent` and `priority:urgent` for each coder
  (its frontier reads them; its preflight does not require them), each with
  the loops that need it (`usedBy`) and whether the repository has it
  (`onRepo`, from `gh label list`), then the repository's labels no loop
  needs (`usedBy: []`). `onRepo` is `null` when the repository's labels could
  not be read; `problems` also warns when `gh label list` returned its full
  200, since a label past them reads as missing. Read-only; the Labels page
  shows it, with the `gh label create` remedy beside a missing label. Not
  relayed by the remote dashboard.
- `GET /api/settings` — `{ project, checkout: { path, addedAt }, worktreesDir,
  worktreesDefault, defaultWorktreesDir, config, problems, worktrees,
  worktreesProblem }`: the Settings page's read-only overview (`settings.ts`).
  `worktreesDir` is the folder new agent worktrees go in, `worktreesDefault`
  whether the project names none of its own, and `defaultWorktreesDir` where
  they would go without one. `config` (repo, owner, base branch, display name,
  and the `gates` as `{ name, command }` and `requiredChecks`, in the config's
  order) is null when `.ralph/config.json` fails validation, and
  `problems` then lists every problem `project-config` named. Each worktree
  carries its branch, its loop (the one its loop record names, else its
  `loop-name`, as the dashboard attributes loops) and a `use`: `unowned` when
  the Reconciliation page lists it (orphaned, prunable or unattributed) or no
  roster loop owns it, `in-use` when its supervisor is alive or cannot be
  seen, `idle` when it is dead.
  `worktrees` is null, with `worktreesProblem`, when git or loop-state could
  not be read. `settingsPrs` is the Settings page's PR strip: the project's
  settings PRs (`gh pr list --search "head:ralph-roster/project-settings-
  base:<baseBranch>"`: up to 50 open ones, asked for on their own so merged
  ones never crowd them out, and the 20 newest in any state; the branch
  carries no project, so another project on the same repository is told
  apart by its base, which the answer is filtered on again; reused for a minute and forgotten after a
  proposal), every open one and those merged in the last day, as `{ number,
  title, url, state, mergedAt }`; null when the config or gh could not be
  read. Relayed as the `settings` snapshot.
- `GET /api/settings/prompts` — `{ fragments: [{ kind, path, text, missing,
  problem }], renders: [{ role, loop, prompt, error }], problems }`: the
  Settings page's read-only Prompts section (`settings-prompts.ts`). One
  fragment per path the config names (`promptFragment`, `coderFragment`,
  `plan`), read from the checkout holding the config; `missing` when the file
  is absent, `problem` when it cannot be read or resolves outside the
  checkout. One render per distinct roster role, as the first roster loop
  holding it, through `models/models.ts --render-prompt --role <role>`: exactly what
  the harness hands a session of that role. A missing fragment or a failed
  render is drawn, never a failed request. GET only. Relayed as the `prompts`
  snapshot, at the `config` cadence, so a hot relayed project spawns one
  render per role every 30 s.
- `?repo=<key>` (#928): in a project of several repositories, `GET
  /api/settings`, `GET /api/settings/prompts`, `POST /api/settings/project`, the
  gate runs and their stop, `GET /api/settings/suggestions` and the worktree
  cleanup are about the repository it names, and about the first without it; an
  unknown one is 404 `UnknownRepository`. The settings then carry `repo` and
  `repos`, which a project of one repository's do not. Each repository has its
  own gate run. Local only: the remote page shows the first.
- `POST /api/settings/gates/run` `{ gate }` — run one of the config's gates,
  by name (the command is read from the main checkout's config at request
  time, never taken from the request), as `bash -c` in that checkout
  (`gate-run.ts`), with the dashboard's own environment: not the loop's
  secrets runner, so a gate that needs those secrets fails here. Answers at once `{ run }` with the run `running`: a full
  test gate can outlast Bun's 255 s idle timeout, so no request waits on it.
  One run per project at a time; a second start is refused 409
  `GateRunInFlight` naming the running gate, never queued. Unknown gate 404
  `UnknownGate`, unreadable config 502. The run has a 20-minute limit; past
  it the gate's whole process group is killed and the run reads `timeout`,
  never `passed` or `failed`. A run settles shortly after the gate exits even
  when a process that left the group still holds its output open. `GET` on the same path answers `{ run }`: the
  run in flight, else the project's last one (kept in memory), else null,
  with state, exit code, duration and the last 40 lines of output, ANSI
  stripped. `{ all: true }` instead of `{ gate }` is Run all: every gate of
  the config, in its order, as one run holding the project's slot, stopping
  at the first gate that does not pass (a loop does not hand work off past a
  red gate); the run's `sequence` lists each gate's state (`queued`,
  `running`, `passed`, `failed`, `timeout`, `stopped`, `skipped`), its own
  start, duration and exit code (a row's timer counts from the gate's start), and the tail marks where each gate's output starts. A config
  with no gates is 404. Both are local-only: the remote page lists the gates
  from the `settings` snapshot and offers no Run.
- `POST /api/settings/gates/stop` — stop the project's run in flight: the
  gate's whole process group gets SIGTERM, then SIGKILL past a grace, and
  the run settles `stopped` (Run all skips the gates it had not reached).
  It answers once the run has settled, `{ stopped, run }`: `stopped` is true
  only when the stop is what ended the run, false when nothing was running
  or the gate had already exited and passed. Local-only.
- `GET /api/settings/suggestions` — `{ packageManager, install, gates,
  envFiles, checks, checksProblem }`, what the Settings page offers to add
  (`settings-suggestions.ts`): the package manager the main checkout's
  lockfile names and its frozen install (`yarn install --immutable` for Yarn
  2+, told by a `.yarnrc.yml` or a `packageManager` of `yarn@2` or later), the
  check-like `package.json` scripts as gates the config lacks: `tsc`,
  `build`, and names matching `^(lint|test|typecheck|type-check|check|e2e)(:[a-z0-9-]+)?$`
  (a `test:unit` script is the gate `test-unit`), matched by name only and
  run as `<pm> run <name>`,
  the untracked top-level `.env*` files a new worktree would need copied
  (`git ls-files --others` in the main checkout, ignored ones included, names
  matching `^\.env(\.[A-Za-z0-9_-]+)*$`: a file git tracks is never offered,
  so a committed `.env` is never copied over), and the check
  names the repository reported (`reportedChecks`, reused for five minutes).
  Each part is empty on its own failure. Local-only, never collected.
- `GET /api/settings/worktrees/check?folder=` — `{ folder, problem,
  willCreate, staying }`: the registry's verdict on a worktrees folder as the
  save would give it, writing nothing, for the Settings page to show while the
  operator types, and how many agent worktrees sit in the current folder and
  stay there (paths compared resolved, so a symlink or trailing slash counts
  right; null when git could not list them). A registry that cannot be read
  is the answer's `problem`, never a 500. Local-only.
- `POST /api/settings/worktrees` `{ folder: string | null }` — set the
  project's agent worktrees folder in the project registry, or clear it back
  to the default with `null`, from the Settings page's Agent worktrees form.
  Answers `{ project, worktreesDir, worktreesDefault, defaultWorktreesDir }`.
  The registry refuses, as `409 WorktreesRefused` with its reason, a folder
  that is relative, cannot be created or written, sits inside any registered
  checkout (the project's own included) or is another project's folder, and
  any write while `RALPH_DASHBOARD_ROOTS` makes the registry read-only; a body
  without a string or null `folder` is a 400. Existing worktrees stay where
  they are: only Add agent and Create checkout after the change use it.
  Local-only, never relayed: a path only means something on this machine.
- `POST /api/settings/worktrees/cleanup` `{ paths: string[], confirm: true }`
  — remove git's registration of each listed worktree whose directory is gone
  (a stale registration makes `git worktree add` refuse that path), from the
  Settings page's Clean up worktrees control. Each path is judged on its own
  (`worktree-cleanup.ts`) and answers
  `{ project, outcome: "done" | "refused", pruned, skipped, why }`. It skips,
  with the reason, a registration git does not offer to prune (an orphaned,
  locked worktree is left for a hand, and every one is listed whether sent or
  not), one a loop runs in, one git does not report as prunable, and a sent
  path git no longer lists (`registered: false`, already out of the way). A
  registration nobody sent is neither touched nor listed, unless orphaned. A
  checkout on a volume that is not mounted reads as gone: `git worktree lock`
  it to keep it out of the cleanup. Local-only, never relayed: it changes
  this host's git.
- `POST /api/settings/project` `{ displayName?, baseBranch?, gates?, requiredChecks?, refuseFiles?, worktreeSetup? }` — propose the
  project's display name and/or base branch, from the Settings page's Edit
  form (the Worktree setup section sends `worktreeSetup` as complete steps,
  written to the config with its defaults left out; `[]` clears them). Only the keys that differ from `origin/<baseBranch>`'s config are
  proposed (an unchanged Save is refused "nothing to change"), validated by
  `project-config --set-project --at origin/<baseBranch>` (the values as JSON
  on stdin) before origin is asked anything; the commit is built and pushed as
  `ralph-roster/project-settings-<key>-<UTC stamp>` the way Add agent's roster
  PR is, `<key>` a hash of the changed values and the current base branch. A
  second Save of the same change against the same base while its PR is open
  links that PR (`reused`) and pushes nothing. A new base branch must exist on
  origin as exactly `refs/heads/<branch>` and carry a readable
  `.ralph/config.json`; when that config names another base, the PR body says
  it needs the same change. The PR targets the current base, and its body says
  to restart the loops after the merge (for a base-branch change: stop, check
  out the new base in each loop worktree, start).
  `{ outcome: "proposed" | "reused", pr } | { outcome: "refused" |
  "pr-failed", why }`; a refusal pushed nothing. Relayed by the remote
  dashboard as `settings-propose` (9B): the remote function refuses a
  malformed body with the same parser (`parseProjectEdit` in
  `command-requests.ts`, which drops the relay's own `id` and `via` stamps),
  and the machine runs this route as it does locally, so the remote page can
  only ever propose a config PR, validated the same way; nothing it sends
  merges the PR or writes the checkout. Its TTL is 5 min. Like every relayed
  body it is at most 4096 bytes with the stamps (`RELAYED_COMMAND_BODY_MAX_BYTES`):
  the remote page says so beside an edit past it and offers no Review, so it is
  proposed in parts or from the local page. Its duplicate window matches the
  whole edit, not a loop and action: a double click is one command, and a
  different edit within 3 s is its own. A store created
  before it needs `remote/migrations/20261201-settings-propose-command.sql`.
  Every other Settings write (gate runs, the worktrees folder, cleanup) and
  the suggestions and folder-check reads stay local-only.
- `POST /api/agents` `{ name }` — Add agent. The name is checked against the
  roster rules by `project-config --add-loop <name> --at origin/<baseBranch>`
  after a fetch; then `git worktree add
  ~/.local/share/ralph/workspaces/<project>/<name>-loop origin/<baseBranch>` in the main
  checkout, `.ralph/loop-name` and `.ralph/logs` written, and a PR adding the
  name to `loops`. The path is only where a NEW agent goes: an existing loop is
  found through `git worktree list` and its `.ralph/loop-name`, wherever its
  worktree lives, so loops made under the old `~/orca/workspaces/` keep
  working until they are moved.
  The PR's commit is built on `origin/<baseBranch>` in a private index
  (`read-tree`, `hash-object`, `update-index`, `write-tree`, `commit-tree`)
  and pushed as `ralph-roster/add-<name>`, so no working tree is touched and
  nothing lands on the base branch. `{ name, worktree, outcome: "added" |
  "pr-failed" | "refused", status, pr, labels, setup, why }`; a refusal
  created nothing.
  In a project of several repositories (#927, `crew.ts`) this and the next three
  act on each of them: a worktree in every one the role works in (the triager,
  the clerk and the sentinel only at home), in
  `workspaces/<project>/<key>/<name>-loop` outside home, and the roster changed
  through `projects.ts add-loop` / `remove-loop`, so no PR (`pr: null`). `repos`
  on the answer has each one's part. Delete looks at every repository before it
  touches one, and leaves the name on the roster while a worktree is left.
- `POST /api/agents/checkout` `{ name }` — Create checkout: the worktree for a
  loop `origin/<baseBranch>` ALREADY lists. The mirror of Add agent's roster
  test, and the answer to a project onboarded here, whose `loops` came from the
  setup PR: every one of those names is on the roster with no worktree, and Add
  agent refuses them for exactly that. It makes the same worktree Add agent
  makes — `git worktree add ~/.local/share/ralph/workspaces/<project>/<name>-loop
  origin/<baseBranch>`, `.ralph/loop-name`, `.ralph/logs` — and creates the
  labels the roster entry's ROLE declares, because `preflight`'s `loop-labels`
  check would otherwise deny the start. No branch is pushed and no PR opened.
  `{ name, worktree, outcome: "created" | "incomplete" | "refused", labels,
  setup, why }`; a refusal created nothing, and `incomplete` left a worktree that
  needs a hand. Both it and Add agent then run the project's `worktreeSetup`
  steps (`.ralph/config.json`, #694) in the new worktree, in order, each under
  its own limit through `gate-run.ts` (its whole process group is killed on a
  timeout), with `RALPH_MAIN_CHECKOUT` set to the main checkout. The first step
  that does not pass stops the rest, which are recorded `skipped`; the
  worktree is kept. The record, written to the worktree's
  `.ralph/logs/worktree-setup.json` (atomically) before the first step and
  after every step, comes back as `setup`
  on both answers (null when no steps are configured). A setup that did not
  pass makes Create checkout `incomplete`; Add agent still opens its roster PR
  and says in `why` that the setup needs a hand. With no steps, both behave
  exactly as before. Readiness step 9 reads an `installsDependencies` step's
  record instead of `node_modules`.
- `POST /api/agents/setup` `{ name }` — Rerun setup: the same steps again in
  `name`'s existing worktree. Refused, running nothing, when the config has no
  steps, when no worktree is `name`, for the main checkout, when its directory
  is gone, while its supervisor is alive or cannot be seen, and while a setup
  already runs there (one setup per worktree at a time, across requests). `{ name, worktree, outcome: "passed"
  | "failed" | "refused", setup, why }`. Local-only, never relayed.
- `POST /api/agents/delete` `{ name, confirm: true, deleteLabels? }` — Retire
  a roster loop (its page) or Cancel a new agent (its card).
  Refused while its supervisor is alive or cannot be seen (the `loop-state`
  read restart and Resume work use), while a worktree setup runs in it, and
  for the main checkout. Otherwise
  `git worktree remove <path>` — never `--force`, so git itself refuses a
  worktree with changes — and, when the base branch lists the name, a PR
  removing it (`ralph-roster/remove-<name>`). For a new agent the base branch
  never listed, its open roster PR is closed instead (`gh pr close
  --delete-branch`, so the name can be added again; `closedPr` says how that
  went). A PR from a fork, or into another branch, is left alone. When no
  closed PR took the `ralph-roster/add-<name>` branch with it, `branchLeft`
  says it is still on origin, where Add agent refuses the name until it is
  deleted (null: origin could not be asked). With `deleteLabels: true` its own `<name>-wip/-blocked/-done`
  labels are deleted (`deletedLabels`), but not while a roster PR may still be
  open or opened again: its lookup failed, it was left alone or would not
  close, or its branch is (or may be) still on origin (`branchLeft` true or
  null). A shared label is never touched.
- `GET /api/agents/progress?name=<name>` — Add agent's per-step record
  (`worktree`, `setup`, `labels`, `pr`, each `waiting | running | done |
  failed | skipped` with a one-line `detail`), kept in memory for the latest
  run of that name, so the dialog can show its steps while the `POST` runs.
  `{ progress: null }` before any run. Local-only.
- `POST /api/agents/merge` `{ name, confirm: true }` — squash-merge a new
  agent's open roster PR (`gh pr merge --squash`, never `--admin`: required
  checks and reviews still decide). Only a PR from this repository into the
  base branch: the lookup skips forks, whose branch names are predictable. `{ name, outcome: "merged" | "refused",
  pr, why }`. The roster PR lookup on `GET /api/agents` carries the PR's
  `checks` (`passing | pending | failing | none`) and `mergeable` from the
  same `gh pr list` call, so the card offers Merge only when it can go.
- `POST /api/agents/labels` `{ name }` — create a new agent's missing labels
  again. `POST /api/agents/roster-pr` `{ name, role }` — open its roster PR
  again: from the branch Add agent already pushed when only `gh pr create`
  failed, else as Add agent would. Both local-only.
- `POST /api/agents/start` `{ name }` — Start a pending agent. `POST
  /api/start` runs the same gate for a roster loop: a worktree whose own config
  names the loop starts as before; one that does not is refused (`outcome:
  "refused"`) until `origin/<baseBranch>` names it, after a fetch, and then its
  clean checkout is moved up to `origin/<baseBranch>` (`git checkout --detach`,
  only when clean and behind) so `ralph.sh` reads a roster that names it.
- `GET /api/agents/verifier` — `{ baseBranch, rostered, configured, rules,
  pending, configChanges }`: the verifier's rules as `origin/<baseBranch>`'s
  `verifier` block spells them (`project-config --json --at
  origin/<baseBranch>`, after a fetch; a key the block leaves out is absent,
  and the form shows its default), whether a roster loop has the verifier
  role, the open rules PR (head `ralph-roster/verifier-rules-*`), if any, and
  how a save lands (`commit` or `pr`, the config's `configChanges`). The
  Verifier sheet reads it. The open-PR lookup is a `gh pr list` (~3 s), so a
  successful answer is kept for a minute per process (#65); a save writes
  through (its own fresh check, and the PR it opens), so only a PR opened or
  closed outside the dashboard waits that minute out. An unreadable list is
  never kept and answers `pending: null`. With `?pending=skip` the lookup is
  not made at all and `pending` is `null`: the agent card's Off line reads it
  that way, on every cold load.
- `POST /api/agents/verifier` `{ rules }` — save new verifier rules.
  `project-config --set-verifier --at origin/<baseBranch>` (the rules as JSON
  on stdin) replaces only the block's rules (`enabled`, `windowHours`,
  `checkIns`, `trafficFloor`, `revert`, `follow`, `mode`), keeps its production URL,
  deploy source and Sentry project, and validates the whole file; the commit
  is built in a private index on the freshly fetched `origin/<baseBranch>`,
  as Add agent's roster commit is. Then (#787):
  - with `configChanges: "commit"` (the default), it is pushed straight to
    `refs/heads/<baseBranch>`. Its parent is the ref just fetched and the push
    is never forced, so it lands only as a fast-forward: if anything moved
    the branch meanwhile, git refuses it. Its subject names what changed
    (`ralph: verifier rules — mode observe → report`; with several changes,
    their keys) and its body lists every change. A save that changes no rule
    is refused rather than committed. If the push is refused for any reason
    — a protected branch, a non-fast-forward, the network — the same commit
    is pushed as a rules PR instead (below), and the answer carries why
    (`notCommitted`). A direct commit does not wait on an open rules PR; the
    fallback does.
  - with `configChanges: "pr"`, it is pushed as
    `ralph-roster/verifier-rules-<UTC stamp>` and proposed as a PR — a branch
    per proposal, so a merged PR's leftover head branch is no obstacle.
  One rules PR at a time: a PR, fallback or not, is refused while one is
  open.
  `{ outcome: "committed", commit: { branch, sha, subject } } | { outcome:
  "proposed", pr, notCommitted? } | { outcome: "refused" | "pr-failed", why }`;
  a refusal quotes the config validation's own sentence. The verifier reads a
  committed change on its next poll. Not relayed by the remote dashboard.
- `POST /api/agents/verifier` `{ connect, loop }` — set up a verifier the
  base branch has no block for: `project-config --connect-verifier --loop
  <loop> --at origin/<baseBranch>` (the connection — `productionUrl`,
  `deploy`, `sentry` — as JSON on stdin) writes a new block of those keys
  alone, every rule at its default (observe), plus `<loop>`'s roster entry
  with the verifier role when the roster lacks it, since a first verifier is
  refused without both. Always a PR on a `ralph-roster/verifier-rules-*`
  branch, whatever `configChanges` says: it decides which production the
  verifier reads, so a person reviews it. Refused over a block that exists
  (repointing stays a hand edit) and while a rules PR is open. Answers as a
  rules save; `POST /api/agents/sentinel` `{ connect, loop }` does the same
  for a sentinel's `reporter`. A sentinel block that exists with `enabled:
  false` (what a disconnect writes) counts as missing: connecting again
  replaces its connection keys and switches it back on, its rules kept (#160).
  A verifier block is refused even switched off: nothing disconnects one.
- `POST /api/agents/sentinel` `{ disconnect: true }` — the Add connector
  modal's Sentry or PostHog Disconnect (#160, #163): `project-config --disconnect-sentinel --at
  origin/<baseBranch>` sets `sentinel.enabled` to `false`, every other key and
  the roster entry kept (removing a rostered sentinel's role would turn a
  running loop into another role). Always a PR on a
  `ralph-roster/sentinel-rules-*` branch; refused when the base has no block,
  when it is already off, and while a rules PR is open. Answers as a rules save.
- `GET /api/agents/sentinel` — `{ baseBranch, rostered, configured, rules,
  pending, configChanges }`: the sentinel's rules as `origin/<baseBranch>`'s
  `sentinel` block spells them, whether a roster loop has the sentinel role,
  the open rules PR (head `ralph-roster/sentinel-rules-*`), if any, and how a
  save lands. The Sentinel sheet reads it; the open-PR lookup is cached and
  skippable (`?pending=skip`, the agent card's read) as for the verifier.
- `POST /api/agents/sentinel` `{ rules }` — save new sentinel rules, as the
  verifier's POST does: `project-config --set-sentinel --at origin/<baseBranch>`
  replaces only `enabled`, `lookbackHours`, `minEvents`, `minUsers`,
  `maxPerDay` and `mode`, keeps the block's `reporter` and `language`, and validates the whole
  file; the commit goes straight to the base branch (`ralph: sentinel rules —
  mode observe → file`) or, with `configChanges: "pr"` or a refused push, up
  as a rules PR. One rules PR at a time. Not relayed by the remote dashboard.
- `GET /api/agents/reviewer` — `{ baseBranch, rostered, configured, rules,
  pending, configChanges }`, the sentinel's read for the `reviewer` block
  (loggd#3618); head `ralph-roster/reviewer-rules-*`. No block is a reviewer on
  its defaults, so the sheet shows the form, never a Connect. The Reviewer
  sheet (the header's Agents menu, listed only when a reviewer is rostered) reads it.
- `POST /api/agents/reviewer` `{ rules }` — save new reviewer rules, as the
  sentinel's POST does: `project-config --set-reviewer` replaces the whole
  block's rules, `enabled`, `mode`, `settleMinutes`, `maxPerDay`, `skipAuthors`,
  `skipBranchPrefixes` and `docsPattern` (#293). The sheet edits the two lists
  one entry per line and the pattern as a regular expression, starts from the
  project's own values so a save that changes only the mode keeps them, and
  refuses a pattern that does not compile in the harness's words
  (`loop/reviewer-rules.ts`). Not relayed by the remote dashboard.
- `GET /api/sentinel` — the Sentinel panel: `{ rostered, rules, issues,
  problem }`, the checkout's sentinel rules with their defaults filled in and
  `sentinel/issues.ts --json`'s view of the issue store (each issue's state,
  counts, ticket, attempts and mode, the draft's title, and today's filed count
  against the cap and whether the cap alert went out). The CLI is not run when
  no loop is a sentinel; a store it cannot read is `problem`, never an error
  response. A snapshot, so the remote dashboard serves it too: the view carries
  no draft body and no reporter evidence.
- `GET /api/reviewer` — the Reviewer panel (#293): `{ rostered, rules, pulls,
  problem }`, the checkout's reviewer rules with their defaults filled in (its
  `maxPerDay` is the cap today's count is read against) and
  `reviewer/pulls.ts --json`'s view of the pull store: one row per pull
  request with its title, head, state, skip reason, attempts, the posted
  review's inline and outside-the-diff counts and id, and the draft's reviewer
  runs (runner, model, answered or why not), plus today's handed-out count.
  The CLI is not run when no loop is a reviewer; a store it cannot read is
  `problem`, never an empty list. A snapshot, relayed like the Sentinel's: no
  finding's text is in it.

- `GET /` — the shell. It fetches the JSON below and renders one card per
  loop, refreshing every 5 seconds — or, while the project's change stream
  (`/api/stream`, below) is open, at once on each change and otherwise only
  every 60 seconds. Its script and stylesheet are served under
  content-hashed paths next to it.
- `GET /loops/:name` — the shell again; the page routes client-side to that
  loop's detail view, so deep links and reloads work.
- `GET /api/loops` — the overview: `{ generatedAt, loops, reconciliation,
  unattributed, ownership, frontier, following, tracker }`, sent as compact
  JSON. `loops` carries exactly the project's roster (`loops` in its
  `.ralph/config.json`) in roster order, each with its `claims`; each
  `presence.recent` keeps only its newest 5 rows, with `recentTotal` the full
  count. The frontier carries no `tree`, no `prs` and no `trails`, and there is no
  `learnings` or `ciHealth` (#67).
- `GET /api/dashboard` — the full dashboard `/api/loops` is cut from, every
  field and every recent row; the remote bridge collects it as `dashboard`.
- `GET /api/loops/:name` — one loop's panel, or 404. The panel's `presence`
  carries the observer's full reading: issue history, per-stage agents, recent
  timeline activity, and the derived step, phase and warning that
  `loop/observe.ts` paints in its own frame.
- `GET /api/usage` — reported cost and plan usage across the project's loops,
  tailed from the loops' own logs (`usage.ts`). Read-only; which worktree is
  which loop comes from the local read, so it runs no `gh`. `plan` is the
  newest reading in this project's logs; `account` is `{ scope:
  "all-projects", plan, projects, unread }`, the newest reading across every
  registered project (with the `project` that reported it), the projects read
  for it, and any that could not be read, with why.
  Each loop's Codex token breakdown combines live orchestrator events with
  ledger records from all stages, without counting checkpoints twice. Codex
  tokens have no reported dollar cost; a loop with no Codex records shows an
  explicit empty state.
- `GET /api/lineup?loop=`, `POST /api/lineup/preview`, `POST /api/lineup/edit`,
  `POST /api/lineup/save`, `GET /api/roots` — the lineup editor's routes,
  documented in [`../lineup/README.md`](../lineup/README.md). Each project's
  handler is pinned to that project's keys in `models.json`: it serves the
  project's view and a save writes back those keys and no others. The page's
  Reviewers section (`ui/lineup-reviewers.tsx`, `ui/lineup-reviewers-model.ts`,
  #293) edits the `reviewers` panel of the loop's block and of the `default`
  it shows; a panel's `models.ts --validate` problems are listed beside it.
- `GET /api/jav`, `POST /api/jav/save` — Jav difficulty routing for the
  project (`../jav.ts`, reached by CLI through `jav-adapter.ts`, run with the
  project's `RALPH_PROJECT` and `RALPH_PROJECT_ID`). The read is a loud CLI
  read, so a failure is a `JavError`; the save runs the same injected
  executor with the candidate on stdin. The read returns
  `{ path, exists, project, own, config, problems, loops, reserved }`, where
  `config` is the project's block (else the `default` block, else off) and
  `loops` its roster. Save takes `{ config }`, the project's block, and
  `models/jav.ts --save` validates it against the project's roster before writing it
  under the project's key, leaving every other block as it was. A refused
  candidate gets a 400 `{ error: "JavInvalid", message, valid, problems }`
  with every problem, and the file is left untouched. The
  overview's **Agents** menu opens the form over both (**Difficulty routing**),
  whose empty state offers one-click easy/medium/hard labels that every coder
  takes.
- `GET /api/sleep`, `POST /api/sleep` — the project's sleep: one marker in
  the repo's git common directory that every loop of the project reads at its
  iteration boundary. Asleep, each loop finishes its current iteration, then
  waits before the next until the project is woken. Both routes run the
  harness's `../project-sleep.ts` (`status`, `sleep` or `wake`, with `--json`)
  through `project-sleep-adapter.ts`, in the project's registered checkout
  with `RALPH_STATE_ROOT` set to it, and answer `{ asleep, since, why, by,
  until, problem }`. The POST takes `{ "asleep": true, "why"?: "<one line>",
  "until"?: "<ISO instant>" }` to sleep (sent with `--by dashboard`, and
  `--until` when a wake time is set) or `{ "asleep": false }` to wake; both
  verbs are idempotent, so sleeping an asleep project keeps its first `since`,
  `why` and `until`. `until` is when the project wakes by itself (#133): the
  page converts the chosen time to UTC, and the route refuses with a 400 one
  without a `Z` or offset, one not in the future, or one sent with a wake.
  A malformed body is a 400 `ControlRequestError`; a CLI that
  failed or printed something unreadable is a 200 view with `problem` set,
  never a 500. Local only: the remote dashboard answers both with its 403 and
  the remote page shows no toggle. The top bar's moon (**Sleep project**)
  asks for confirmation first, with a **Wake** choice (when I wake it, in
  1/4/8 h, tomorrow at 08:00, or at a picked time) built in the global Time
  zone setting's zone, which the dialog names with the resulting instant;
  **Wake project** does not, and while asleep a strip under the top bar reads
  "Asleep since <time> — <why> — wakes Mon 7 Dec, 08:00 · in 3 h 20 m" (the
  rail tile's tooltip too). Past the wake time the project reads awake at the
  next poll with no click.
- `POST /api/learnings/file` — files one learning as a ticket now. Takes
  `{ "slug": "<entry slug>", "scope": "project" | "harness" }` and runs the
  harness's `../findings.ts file <slug> --scope <scope>` through
  `learnings-file-adapter.ts`, in the project's registered checkout with
  `RALPH_JOURNAL_HOME` set to the harness checkout the page reads the
  learnings from. Answers `{ slug, url, problem }`: `url` is the ticket, null
  with no `problem` when the entry was published as queued instead. A refusal
  (a ticket already named, missing evidence, no such entry) is a `problem`,
  answered 200. Local only: on the remote page the row says "no ticket" where
  File ticket would be. The button sits in the row's last column, and that
  cell then reads the outcome: "Filed #n" (with a check icon), "Queued" (an
  hourglass) or "Couldn't file · Retry" (the open entry says why). An entry
  already queued keeps "Queued"
  in its row and offers **File now** inside the open entry.
- `GET /api/controls` — every roster loop's control view from one runtime
  read, `{ loops: { <loop>: <control view> } }`, each view exactly what the
  per-loop route below answers. The overview's loop cards read this one route
  instead of one per loop (#615); the remote snapshot carries it as `controls`.
- `GET /api/loops/:name/control` — one loop's read-only control view, or 404
  for a name off the roster: `{ loop, generatedAt, present, worktree, run,
  loopStatus, status, channel, hold, blocked, stop, commands, pendingApprovals,
  gates, deferrals, givenUp }`. `gates` lists the gates armed before a named
  phase, `{ phase, since, why }`, in phase order. `status` leads with the most urgent recorded fact
  (`stopped`, `stop-pending`, `stop-unreachable`, `held`, `blocked`,
  `degraded`, `clear`, `unknown`). `channel.state` is `ok`, `no-record`,
  `degraded` (the record's degraded window, with `why` and `retryAt`) or
  `unreachable` (the record could not be read). A degraded or unreachable
  channel never produces a hold or a stop, and a stop's `confirmation` is the
  recorded one, so `unreachable` is never shown as `confirmed`.
- `GET /api/loops/:name/output` — the loop's live output, held open as
  server-sent events (`iteration-output.ts`), or 404 for a name off the
  roster. The source is the newest `.ralph/logs/iter-<ts>.log` in the loop's
  worktree, the formatted output `runners/stream-render.py` writes, so the pane
  follows the loop into each new iteration and, with no loop running, shows
  the last one's tail. Each `data:` line is one JSON event: `reset` (`log`,
  `reason`) clears the pane, `append` (`text`) adds whole lines, and
  `withheld` (`reason`) ends the output. Every line passes through the
  harness's own `runners/runner-failure.ts redact` filter, the `runners/runner-signals.json`
  redaction notifications use; if the filter cannot redact (it reports on
  stderr, or exits early) the output is withheld, never shown raw, and the
  stream closes with a one-minute `retry:` so an open page recovers on its
  own once the pattern file is fixed. A missing
  or truncated log is a `reset` with a reason, not an error. The follower
  stats its log once a second, lists the directory every few seconds and
  reads only appended bytes; a closed page stops it and its filter. The
  route is GET only: nothing reaches the loop's terminal, and nothing is
  started but the filter.
- `GET /api/stream` — the project's change stream (#724,
  `snapshot-stream.ts`), held open as server-sent events: a `retry: 3000`
  hint, a `: keep-alive` comment every 20 seconds, and one
  `data: {"key":"<key>","version":N}` line per change, `N` rising on each
  line of one response. The key is the route-table key of the read that
  moved (#729): `dashboard` when the snapshot's hash moves, which also names
  `controls` and `agents`; `controls`, `control/<loop>` and `history/<loop>`
  when a file in a loop's `.ralph/control` (or its `inbox/`, `processed/`)
  or its `.ralph/logs/controls.json` changes; `notifications` for
  `notifications.jsonl` and the read marks; `history/<loop>` for
  `plugin-doctor.jsonl`; `agents` when the common dir's `worktrees/` or
  `FETCH_HEAD` moves. Those file keys need no recompute and go out on their
  own 250 ms debounce. `_/health` is another registered project's health
  moving: the stream also subscribes to every other project's hub for that
  key alone, which runs only that project's local health read (at most every
  5 seconds, never its dashboard read) and refreshes its 30-second cache.
  Projects registered after a stream opened join on the page's reconnect.
  It carries invalidations only, never a body: the
  page re-reads each read through its normal route. One hub per project
  serves every open page. It is made on the first stream and stops when the
  last one closes, and it closes, ending its streams, when the project leaves
  the registry (seen on the next request, or by the hub's own tick). The hub
  watches each loop's `.ralph/logs` (but not the iteration, session,
  executor and inspector logs a running loop streams), `.ralph/control`,
  `.ralph/control/inbox`, `.ralph/control/processed`, and the git common
  directory's `ralph*` stores, `ralph/` and `worktrees/`. It debounces a change by 250 ms and recomputes one at a
  time, at least a second apart, after any read already on the wire, so it
  never hashes the state from before the change. It also recomputes on a
  30-second tick for what no file shows (a dead supervisor, an expired
  lease, GitHub). An event goes out only when a hash of the snapshot, taken
  without its `generatedAt`/`readAt` at any depth, has moved. A directory it
  cannot watch is logged once and left to the tick, and a hub that cannot be
  made is a `503 StreamUnavailable`. The remote dashboard answers this route
  with one `event: unavailable` and a one-minute `retry:`, because it relays
  no stream. Its page does not open it: it long-polls the hosted
  `GET /api/versions?since=…` (#731, `ui/version-wait.ts`) for the same keys
  instead, and each key whose version moved refreshes that key's reads as a
  stream event would. If the wait fails, the page polls as before and tries
  the wait again later, backing off.
- `POST /api/chat` — `{ "loop": "ralph", "ticket": 252 }` (the ticket is
  optional) opens an **unblocker chat** (`chat.ts`, spec #251) with the agent
  that hit the block: `{ id, session, source, why }`. `session` is the session
  the chat will fork — for a halt, the one named by the iteration log in the
  loop's `stopReason`; for a ticket, the one behind the newest iteration log
  that records a block of it. Both are resolved through the SUPERVISOR log,
  `.ralph/logs/supervisor-<run>.log`, whose `=== <Loop> iteration N/M (<ts>)
  session <uuid> ===` header is the only place the id is written; an iteration
  that ran several sessions resolves to its last. `session` is null with a
  `why` when there is nothing to resume — no stop reason, no log that records
  the block, an iteration a non-claude runner orchestrated, or several runs
  that opened an iteration in the same second and so share one iteration log —
  and the chat then starts fresh. The runner is read from the lineup the
  iteration's OWN supervisor announced, bounded by the run banner above it: a
  supervisor log is appended to across restarts, and one on this host carries
  1,972 lineups. 404 for a loop off the roster, 409 for one with no
  checkout.

  `{ "create": { "app": "Acme CRM", "slot": "ci" } }` instead opens a
  **Create with agent** chat (#167, the Connectors section above): a fresh
  session with no loop, whose answer carries `create` (app, Slot, title,
  branch, worktree, model, effort; null on a loop's chat) and `session: null`.
  Its first turn runs no `--resume` and no `--fork-session`; later turns
  resume its own session. 400 for a bad app name or Slot, or `create` beside
  `loop`/`ticket`; 409 `CreateUnavailable` when this dashboard cannot make a
  clone; 409 `LineupUnavailable` when the lineup's default orchestrator is not
  a `claude` model (nothing is made); 502 `WorktreeFailed` when the clone,
  its checkout, its `origin` or its `bun install` failed, with the reason.
- `POST /api/chat/:id/turn` — `{ "text": "why are you blocked?" }`, answered
  **202**: a turn takes as long as a model does, and the answer arrives on the
  events stream. The first turn runs `claude --resume <session>
  --fork-session`, learns the fork's id from the stream's `system/init` event,
  and every later turn resumes the fork — so the loop's own session file is
  never written. The operator's text goes in on **stdin**, never the argv, so a
  message beginning with a dash is a message and not a flag.
  The **first turn is seeded** (`chat-seed.ts`, #253): a fenced
  `operator-chat` preamble goes in front of the operator's words, saying who
  is talking, that this is a fork (or a FRESH session, and why) and that
  nothing reaches the loop unless the operator hands it back, then quoting
  the newest block record on the ticket (the frontier's `stuckReasons`), the
  loop's `stopReason`, the iteration's journal entry (by the session fragment
  in its name, else the ticket's newest) and the last 80 lines of the
  iteration log (`iteration-output.ts`'s `readLogTail`). The whole seed goes
  through its own one-shot run of the same redactor, with the same fail-closed
  checks, BEFORE `claude` is started; a redactor that complains, drops or adds
  a line, or does not finish in 30 seconds withholds the chat and no turn
  runs. Every turn runs in **Ask mode** (`ASK_MODE` in `chat.ts`), and every
  layer of it was probed with `claude -p`:
  - `--tools Read,Grep,Glob,Bash` mounts nothing else.
  - The file tools are confined to two roots, the worktree (cwd) and
    `$RALPH_HOME` (`--add-dir`). There is no bare `Read` allow rule, so
    `dontAsk` refuses any path outside them.
  - `--allowedTools` is only the `gh issue view`, `gh pr view`,
    `gh pr checks`, `git log`, `git diff`, `git show` and
    `bun $RALPH_HOME/ci/bk-log.ts` prefixes.
  - `--disallowedTools Edit,Write,NotebookEdit`.
  - `--settings` denies every `Read(...)` path in
    `runners/claude-executor-settings.json` (read at run time; a turn is withheld if
    the file cannot be read), plus `.env*`, `~/.aws` and the other
    `CHAT_READ_DENY` paths. It also sets `blockReadsOutsideWorkingDirectories`
    and denies the shell commands that print file contents (`SHELL_READERS`:
    `cat`, `grep`, `rg`, `sed`, `git grep`, …). Claude Code auto-approves
    those as read-only, and `grep -r SECRET .` printed a denied `.env` before
    they were denied. It denies `--output` (`ASK_WRITE_FLAGS`) too: the
    allowlisted `git log --output=<file>` writes.
  - `--permission-mode dontAsk` with `--permission-prompts none` means
    anything else is denied in the stream (`permission_denied`) rather than
    left waiting on a prompt nobody can answer.
  - `--setting-sources ""` stops the loop worktree's own settings being
    loaded over it.

  A turn in **Fix mode** (#254) runs instead with the loop's claude
  executor's own rails, as `runners/delegate.sh` gives them, and never more
  (`CHAT_COMMAND.fix`, `fixSettings`, `executorEnv` in `chat.ts`):
  - `--dangerously-skip-permissions --strict-mcp-config --setting-sources
    project`, the executor's flags. No `--tools`, `--allowedTools` or
    `--add-dir`: the executor gets none.
  - `--settings` denies everything `runners/claude-executor-settings.json` denies
    (read at run time; a turn is withheld if it cannot be), so commits,
    pushes, `gh`, `curl`, migrations and the Agent tool are refused. It also
    keeps Ask's `CHAT_READ_DENY`, `SHELL_READERS` and
    `blockReadsOutsideWorkingDirectories`. The executor's rails deny no
    shell reader, so without them `grep -r SECRET .` would print a `.env` to
    the browser. Under the bypass those denies are tripwires, not a
    boundary. The boundaries are the executor's own: the cleared
    environment and the redactor.
  - `claude` runs with the executor's cleared environment: `PATH` led by
    `executor-guard/bin`, `HOME`, `TERM`, `LANG` and the `XDG_*`, `TMPDIR`,
    `CLAUDE_CONFIG_DIR` and `CODEX_HOME` passthroughs. Nothing else of the
    dashboard's reaches it.
  - The turn after a mode change tells the agent its new mode in a fenced
    `operator-chat` note (`modeNotice` in `chat-seed.ts`) ahead of the
    operator's words, because the seed said Ask.
  - **Every Fix turn is refused (409) while the loop's supervisor is alive**,
    checked again before each turn, not only at the switch.

  **Both modes run under Claude Code's OS sandbox** (`SANDBOX`,
  `sandboxSettings`, `sandboxEnv` in `chat.ts`; bubblewrap and socat). The
  deny lists above stay as the second layer, and the sandbox is what an
  interpreter's `open()` or a shell write meets. Each item below was probed
  with the real CLI, and `chat-sandbox.test.ts` repeats the probe when run
  with `RALPH_TEST_LIVE_CLAUDE=1`.
  - **Fails closed.** `failIfUnavailable: true` makes the CLI refuse to start
    without its sandbox, and the chat turns that refusal into a withheld chat
    ("the OS sandbox is unavailable"). It never runs the turn unsandboxed.
    `allowUnsandboxedCommands: false` ignores the model's
    `dangerouslyDisableSandbox` retry, and `autoAllowBashIfSandboxed: false`
    leaves approval with each mode's own rules.
  - **Reads.** `blockReadsOutsideWorkingDirectories` masks home directories
    and mounted volumes from sandboxed commands, but not `/tmp`, so `/tmp`,
    `/var/tmp`, `/dev/shm` and `/run/user` are denied as well. `allowRead`
    re-opens only these:
    - the worktree;
    - `$RALPH_HOME`;
    - the git dirs a linked worktree keeps outside itself, so `git log` works;
    - the chat's private temp dir, `/tmp/ralph-chat-<id>`, set through
      `CLAUDE_CODE_TMPDIR`. The CLI's shared temp root held other sessions'
      files, which were readable before this;
    - for Fix only, `~/.bun`.

    The `Read(...)` denies apply inside the sandbox too: `grep -r` and a
    `python3` read of `.env` both fail.
  - **Ask writes nothing** outside the private temp dir. The sandbox
    `denyWrite`s the harness, the git dirs and the worktree's `.git` pointer.
    It cannot deny the worktree root, because bwrap writes its mask files
    there and a read-only cwd fails every command, so writes in the worktree
    root are refused by `dontAsk` and `ASK_WRITE_FLAGS`. The network allowlist
    is empty. The ticket's three `gh` reads and `ci/bk-log.ts` are
    `excludedCommands`: they run outside the sandbox, still only when the
    allowlist approves them, because `gh` needs its token file
    (`~/.config/gh`), which the sandbox rightly hides from everything else.
  - **Fix writes** only in the worktree, its own git dir (the index) and the
    private temp dir. Writes elsewhere under `/tmp` and to `~` fail. There is
    no network. `bun run typecheck` and a scoped `bunx vitest run` pass inside
    it in a linked worktree with its own `node_modules`, with `BUN_TMPDIR`
    pointed at the private temp dir.
  - `CLAUDE_CODE_SHELL=/bin/bash`, because the account's `$SHELL`
    (linuxbrew's zsh, under `/home`) is hidden by the home mask.
  - The per-chat temp dirs are left in `/tmp` (tmpfs, cleared at boot):
    the chat module deletes nothing.

  A turn whose `claude` never exits is killed after ten minutes (forty for a
  Create with agent turn, which writes, tests and opens a PR) rather
  than pinning the chat. 409 while a turn is still in flight, or once the
  chat is withheld.
- `POST /api/chat/:id/mode` — `{ "mode": "fix", "confirm": true }` switches
  the chat to Fix; `{ "mode": "ask" }` goes back to Ask at any time, with no
  confirmation and no check. Fix is **refused with 409 and the reason** while
  the loop's supervisor is alive (`SupervisorAlive`), when its liveness cannot
  be read (`SupervisorUnknown`: cannot tell is not stopped), and on a
  dashboard with no lifecycle adapters (`FixUnavailable`). Liveness is
  `chat-fix.ts`'s `fixGate`, the `loop-state status` read the lifecycle
  routes make (`lifecycle.ts readLiveness`). Its per-worktree answer is
  `supervisorPidMatches`, the check `loop/controls.ts ownerLiveness` makes, so
  there is not a second liveness read. 400 without the `confirm`. A turn
  already in flight keeps the rails it started with. Answers the chat's view.
- `POST /api/chat/:id/stop-and-fix` — `{ "confirm": true, "why"? }` sends the
  ordinary soft stop through the control channel (`dispatch()`'s `stop` at
  iteration scope, what the Stop button sends) **exactly once**. It marks
  `stopping — waiting for the iteration boundary` on the chat's stream and
  waits for the supervisor to exit over the restart route's window
  (`DEFAULT_RESTART_WAIT_MS`, two minutes). Fix is switched on only once the
  supervisor has exited: `{ outcome: "fix", why, mode: "fix", stopping:
  false }`. A stop still pending at the deadline answers `outcome:
  "pending"`, says so on the stream, and leaves the chat in Ask. The chat
  holds the stop's key, so pressing again waits on the same stop and sends
  no second one. A loop already stopped switches at once and is sent
  nothing. `refused` (the stop was not delivered, or the loop recorded it
  refused) and `unknown` (liveness unreadable, so nothing was sent) leave
  Ask too. Nothing is signalled; Stop now stays the only route that does.
- `POST /api/chat/:id/handback` — **Unblock & resume** (#255,
  `chat-handback.ts`): the operator's decision lands where the loop reads it,
  and the loop starts again. Two calls:
  - `{ "draft": true }` runs **one bounded turn** asking the chat for an
    operator-decision summary in three parts — what was wrong, what was
    decided, what the loop should do next — and answers `{ draft }`. It is an
    ordinary turn on the chat's own session and mode rails (gated like a Fix
    turn when the chat is in Fix; it carries the seed if it is the first
    turn), plus `CHAT_DRAFT`'s bounds: `--max-turns 1 --max-budget-usd 1`
    after the mode's flags, killed after three minutes, the text cut at 4,000
    characters. The text is the redacted stream's `result`, else the
    assistant's text blocks. **502** `DraftFailed` with the CLI's reason
    (`error_max_turns`, a spent budget) when there is none; the operator
    writes the summary instead. 409 while a turn is in flight or once the chat
    is withheld.
  - `{ "summary": "…", "confirm": true }`, with the text the operator may have
    edited (at most 8,000 characters; 400 without `confirm` or `summary`),
    runs the sequence **in order, stopping at the first failure**, and
    answers `{ loop, outcome: "resumed" | "refused" | "failed", step, why,
    ticket, steps: [{ step, outcome, why }], dirty, checkout, restart }`:
    1. `worktree` — the checkout against its role's invariant, **before
       anything external**: nothing uncommitted outside `.ralph/` (the loop's
       own state, where the transcript and draft live) for every role; HEAD
       detached for a `clean-detached` role (`roles/roles.ts`, the triager); HEAD on
       one of the loop's own `<loop>/…` branches, or detached, for a coder.
       Refused with the dirty paths in `dirty`. Skipped while the supervisor
       is alive: the checkout is then the running loop's own, and no Fix turn
       can have touched it.
    2. `comment` — `### Operator decision`, the summary, the transcript's path
       and a hidden `<!-- ralph:operator-decision chat=<id> -->` marker, on
       the chat's ticket (the one it was opened on, else the halted loop's
       own; `ticket` in `GET /api/chat/:id`).
    3. `label` — `<loop>-blocked` removed, when `gh issue view` shows it.
    4. `journal` — an entry (`**Outcome: unblocked by the operator.**`)
       drafted as `.ralph/logs/journal-draft-<stamp>-<n|none>-chat-<id>.md`
       and published by `records/publish-journal.ts`, with `RALPH_JOURNAL_HOME` set
       to the harness explicitly (`chat-handback-adapter.ts`).
    5. `restart` — `resume-work` when the record's stop is a Stop now, else
       `start`, through `lifecycle.ts`.

    A chat with no ticket skips 2 and 3 and still journals and starts.
    **Idempotent on retry**: the comment is not posted when the marker is
    already on the ticket, the label is removed only when present, the journal
    is skipped once the transcript records it `done` (and its draft keeps the
    first confirm's timestamp, so a lost answer re-publishes the same entry),
    and `start` is idempotent. One handback per chat at a time (409
    `HandbackInFlight`), and no turn runs during one. 409
    `HandbackUnavailable` on a dashboard with no lifecycle or handback
    adapters. Gated, like Start, on a ready project.

    The handback adapter owns its `Executor` (the server's 240 s one, long
    enough for the publisher's lock wait), behind `guarded()`, and answers
    with operations: `readIssue`, and `comment`, `unlabel` and `publish`,
    each `{ ok: true }` (`publish`'s also carries `said`, the publisher's
    last line) or `{ ok: false, why }` carrying the step's failure text. An executor that throws reads as that step's failure and the
    sequence stops there; nothing rejects out of the handback.
- `GET /api/chat/:id/events?after=<seq>` — the chat's stream, **long-polled**:
  it holds for up to 25 seconds and answers `{ events, next, status }` as soon
  as there is something newer than `after`. Events are `operator` (what was
  typed), `seed` (the redacted evidence preamble the first turn sent), `agent`
  (one redacted line of `claude`'s stream-json, its stderr
  marked `[stderr]`), `turn-end` and `withheld`, plus Fix mode's markers
  (#254), each carrying `mode`, the chat's mode once it has happened:
  `mode` (the chat switched; `text` says why), `fix-turn` (the next
  `operator` event's turn runs under the executor's rails, in the named
  worktree; emitted ahead of **every** Fix turn) and `stop` (Stop & fix's
  progress: the stop sent and the wait, a stop still pending at the
  deadline, a refusal, the supervisor's exit). Unblock & resume (#255)
  adds `handback`, carrying `step` (`draft`, `decision`, `worktree`,
  `comment`, `label`, `journal`, `restart`) and `outcome` (`asked`,
  `confirmed`, `done`, `already`, `skipped`, `refused`, `failed`); a
  `draft`/`done` event's text is the agent's summary and a
  `decision`/`confirmed` one's the summary the operator confirmed, and every
  other's says what the step did or why it stopped. The UI (#256,
  `ui/chat.tsx` over `ui/chat-model.ts`) draws `mode`, `stop`, `handback` and
  `withheld` as status lines and badges the turn after each `fix-turn`. Every byte has crossed the
  same `runners/runner-failure.ts redact` filter the live pane uses, and fails closed
  the same way: stderr from the filter, the filter exiting, or a line count
  that does not match withholds the chat and stops the turn. The count is made
  complete by sending an end marker through the filter, so it waits on the
  filter's flush rather than racing it.
- `GET /api/chat/:id` — the chat and everything said in it: `session` (the one
  it forked FROM), `fork` (the one later turns resume, once announced),
  `mode` (`ask` or `fix`), `stopping` (a Stop & fix is waiting on the
  boundary), `ticket` (what a handback comments on, or null),
  `handingBack` (an Unblock & resume is running), `status`, the events, the path of its durable transcript
  (`.ralph/logs/chat-<id>.jsonl` in the loop's checkout) and
  `transcriptProblem` when an append to it failed.
- `DELETE /api/chat/:id` — end it and release what it holds; **204**.
- A chat lives in the dashboard's memory and the transcript is what survives a
  restart. Nothing accumulates unwatched: the redactor is started and stopped
  **with each turn**, so an idle chat holds no process at all, and a chat
  nobody has touched for an hour is dropped when the next one starts. One
  registry serves every project, so each chat is stamped with the project that
  started it and another project's scoped path cannot read it.
- `GET /api/loops/:name/notifications` — one loop's notification feed, read
  from its checkout's `.ralph/logs/notifications.jsonl` (`loop/push-notification.ts`
  writes it): `{ loop, notifications, unread, readThrough, problem }`, newest
  first, at most 100. Each alert carries `kind`, `subject` and `body` (redacted
  by the loop through `runners/runner-signals.json` before it was written, the same
  text a plugin and a ticket comment get), `priority`, `ticket`, `iteration`,
  `at`, `read`, and `deliveries`: one per plugin it was offered to, then the
  ticket comment when the ticket was eligible, each `delivered`, `failed`
  (answered, not delivered), `skipped` (never asked: backed off from, not
  installed; nobody to send it to, marked `unasked`; or a comment the cap or a
  lapsed claim stopped) or `unconfirmed`
  (no answer recorded), with `why`. An alert no plugin got is shown as such, not
  dropped. A feed with nothing in it says why in `problem`: `missing` (nothing
  raised yet), `unreadable`, or `no-checkout`. Always a 200 for a roster loop.
- `GET /api/notifications` — every loop's feed, `recent` (the newest 50 across
  them) and the total `unread`. The overview draws it as the **Notifications**
  panel. With `?offset=&limit=` (limit at most 100), plus any of `unread=1`,
  `loop`, `kind` and `q` (words matched in the subject, body, kind, loop and
  ticket), `recent` is that page of the filtered alerts instead, and `page`
  says where it sits: `total` matching, `all` and `unread` over every alert
  the feeds hold, and the `loops` and `kinds` among them for the filter bar.
  The panel asks for 15 at a time; a server that leaves `page` out (the demo,
  the remote snapshot) gets filtered and paged on the page itself.
- `GET /api/notifications/unread` — `{ unread }`, the number of the read above
  without its feeds, which are about a megabyte. A phone draws it on every page
  (`ui/unread-alerts.ts`). `unreadIn` (`records.ts`) counts it straight from the
  records by the feed's own rules, so an alert past a loop's newest 100 is not
  in it either. The hosted function takes it from the `notifications` snapshot.
  A page whose server answers it 404 (an older one) reads the feeds instead.
- `POST /api/notifications/read` — `{ "loop": "ralph", "through": "<ISO time>" }`:
  every alert of that loop at or before `through` is read. The page sends the
  newest unread alert's time, so one raised meanwhile stays unread. The mark is
  `.ralph/control/notifications-read.json` in the loop's checkout; it only moves
  forward, and it records nothing but what the operator has seen. The
  route asks for no confirmation; the Notifications page asks before it marks
  every loop's alerts, and a loop's own page does not. Client errors are the
  control route's kinds.
- `GET /api/loops/:name/history` — the loop's audit history, `{ loop,
  generatedAt, entries, runs, problems }`, newest first, at most 100. `runs` is
  `{ runs, problem }`: the loop's last 50 runs from `.ralph/logs/runs.jsonl`
  (`loop/run-log.ts`), each with the harness version it started on, when it
  started and ended, how, why and after how many iterations. Entries are
  `command`s (the inbox's pending files and its settled ones beside their
  outcome files: `applied`, `refused`, `replayed`, `needs-reconfirmation`,
  `not-for-this-loop`, or `pending`), `signal`s (each Stop now from
  `.ralph/control/signals.jsonl`: `interrupted`, `refused` with the
  `failedCheck`, `needs-reconfirmation` when it named a replaced run,
  `survived`, or `pending` when it signalled and recorded no
  ending, with the `signals` sent) and `repair`s (each repair and Fix all from
  `.ralph/logs/plugin-doctor.jsonl`; diagnoses stay in the Fix panel). Each
  carries `detail` — the recorded answer, so a refusal says why: the lease that
  has not expired, the run that replaced the one it named, the check that failed
  — and `reason`, the operator's own, with `run`, `via` and `issue`. A record
  that is missing or unreadable adds a `problem` for its source and nothing
  else; the others still count.
- `GET /api/ownership` — the machine-wide ownership map on its own.
- `GET /api/frontier` — the project's backlog as the loops' frontier buckets
  it (`frontier/next-tasks.ts --dry-run --json`, run from the first root):
  `{ readAt, view, problem, failedAt, prs, pulls, pullsProblem, trails, tickets }`.
  `tickets` has every open ticket's `labels` and `mine`, whether it is assigned
  to the project's `owner`, off the same open-issue list as the claims; null when
  that list could not be read.
  `trails` (`ticket-trails.ts`) has one entry per `inFlight` ticket: its
  `iterations` since the claim, from the speed ledger in the git common
  directory (`loop/speed.ts`), its `waits` (each CI or merge wait on its open
  PR, from the `pr-wait-*.json` results in every root's and loop worktree's
  `.ralph/logs`), and `bounces`, the CI waits that came back red. It is
  filesystem reads only, rebuilt per snapshot rather than kept with the
  census, and the Pipeline view's chip tooltips draw it; a right click on a
  chip opens its actions (open the ticket, the PR or the failed build, go to
  the agent or the project, copy the number or links). The Pipeline's column
  headers sum each stage's health across projects (ready and held, the oldest
  claim, failing PRs and CI time, merges per hour); a click anywhere on a
  project row opens it into cards (one row at a time, a click outside folds
  it), its queue split into ready next and held by why. Each column of an open
  row scrolls on its own, and a click on a list's "+n more" shows the whole
  list in place ("Show fewer" folds it). A card is three
  lines: the number, the first label that says what the ticket is about
  (`cardLabel`) and the time on it; the title; and where it stands, in one line
  (`cardStatus`, which follows `whoActs`). Red is only for a ticket that stays
  stopped until a person moves: the operator's own blocked ones ("Blocked, needs
  you"), the ones that hold others up ("holds up 3"), and the ones nobody has.
  One a medic, or its own loop, will take by itself is amber. Above the
  table, on anything wider than a phone, two lists hold
  those tickets from every project (`stoppedTickets`), the ones in most others'
  way first: **Waiting on you** (blocked for the operator, handed to them, or
  assigned to them on the tracker, but not one they put on `hold`) and **Stuck,
  nobody on it**. A pull request closes GitHub issue numbers, so it counts for
  a card, a stage or what shipped only in a project whose tickets are GitHub
  issues (`readTickets`, below, for the Pipeline; `pullsNameTickets` in
  `ui/issue-link.ts` for the pull requests the drawer lists and for the lanes;
  each asked of the project's own tracker): on any other tracker a claimed ticket
  stays in Coding, without that pull request's CI waits. A click on a chip
  or card opens the drawer: the side panel's ticket and PR views, and a
  Pipeline tab with what went wrong (`ticketWrong`: no agent for hours, a queue
  timeout, CI reds and their checks), the PR on one line on the clock from the
  claim (CI runs and merge-queue waits where they fell, a tick where each new
  try began, and a pulsing tail for its live state since its last record), the
  trail and the ticket's label edits in words
  (`labelSteps`: `<loop>-wip` on is a claim, `<loop>-blocked` on a block);
  Left and Right (wrapping), Home and End move between its tabs. `view` carries `ready` (one staffing group per
  entry, with its spec and the ticket it offers), `occupied`, `specs`,
  `inFlight` (with the claiming `loop` when a `-wip` label names one),
  `blocked` (with `blockers`, and `foreignBlockers`, each `{ reference,
  state: open|closed|unreadable, reason? }`, for an issue in another
  repository, #577; a frontier older than that sends no field, which reads
  as none, and tree nodes carry it the same way), `gates`, `stuck`, `stuckReasons`, `untriaged`
  and `triage`; it is
  null with a `problem` when the tracker could not be read and no read ever
  had. A refresh that fails after a good one serves that last census again:
  `readAt` stays its time, `problem` says why the refresh failed and
  `failedAt` when, and the Backlog panel marks it stale. The census runs with
  `RALPH_FRONTIER_RATE_LIMIT_BUDGET_SECONDS=0`, so a GitHub throttle fails at
  once with its reason instead of sleeping past the adapter's timeout; the
  next read past the TTL retries it. Past the TTL the kept census is served at
  once while one background census refreshes it; only the first read, with
  nothing cached, waits for the census (#114). `untriaged` lists
  the ready tickets carrying none of the project's Jav labels, which no loop
  takes while routing is on — a second view of tickets already in `ready` or
  `occupied`, not a bucket of its own, and empty when the project configures no
  Jav labels. `triage` is one count per triager intake bucket (`staffing`,
  `routing`, `intake`, `oversize`); the intake hands over only the first
  non-empty one, so a count behind it is backlog nobody is stuck on, and
  `routing` is `untriaged` after the triager's eligibility fence so it is never
  larger. A missing bucket is a contract error, never a zero. `stuckReasons`
  has one entry per ticket carrying a `<loop>-blocked` label: `kind` is
  `migration` (the code is done and a person must apply a migration),
  `other`, or `unknown` (no block record on the ticket, or its comments could
  not be read), with the loop's `reason`, the `pr` and the `migration` file
  it names. `claims/block-reason.ts` reads them from the ticket's comments, one
  `gh issue view` per stuck ticket. Each entry also carries `park` (#776/#777):
  the wake condition a loop parked the ticket on, its `summary`, `budgetUntil`
  and whether it has `expired` or been escalated, or `null` when no park names
  the ticket (a frontier older than #776 sends no field, which reads as `null`).
  Beside the census the same read carries `prs`, one PR standing per ticket
  for the backlog's chips (an open PR's also has its `labels`, `branch` and
  `waitsOn`, the PR it waits for, from the store's `medicWaits`; an absent one
  is unknown), and `pulls`: every open PR, newest first, with its
  `title`, check `state`, `draft`, `head` branch, `author`, `review` decision,
  `additions`/`deletions`, the tickets it `closes` and `updatedAt`, from the
  same open `gh pr list` read. Either is null when that read failed. The
  project page's **side panel** (`ui/side-panel.tsx`, toggled from the header
  or with `]`; `/` searches the list shown, Escape goes back from a ticket or
  PR to its list) lists the tracker's open tickets (the spec trees', then any in
  flight or waiting for you outside them) and these PRs, each opening
  as its own tab. On the tabs, Left and Right move (wrapping), Home and End
  jump to the first and last, and Delete or Backspace closes the tab; a tab's
  close button shows on the active tab, on hover or focus, and always on a
  touch screen. The panel sits in a shadcn `Resizable` split that opens at 480px,
  keeps between 360px and 600px, and leaves the page at least 420px.
  The panel and its toggle appear only on the pages that draw tickets or PRs
  (`PANEL_PAGES` in `ui/side-panel-model.ts`: the agents, a loop's page, the
  backlog, CI, notifications, ownership, reconciliation and the gallery at `/states`), and there only where the page
  and the panel both fit at their minimums beside the sidebar. The page still scrolls the window; the
  panel sticks under the header. The PR list is capped at `gh`'s
  `OPEN_PULLS_LIMIT` (200), and says so when it is full. A PR
  is tied to its tickets through GitHub's `closingIssuesReferences`, so on a
  Linear or Jira project the panel shows the two lists without linking them.
  A PR's tab (`ui/pull-detail.tsx`, its own lazily loaded chunk) reads the
  PR in full from `GET /api/pull?number=N` and has three tabs, as T3 Code's PR
  panel does (T3's AI-written **Guide** tab is left out): **Summary** (checks, review decision, reviewers with their
  verdicts, labels, assignees, mergeability, the tickets it closes, the
  description, every check and every comment and review thread), **Timeline**
  (commits, comments, reviews, labels, review requests, renames, force-pushes,
  references, merge and close, oldest first) and **Code** (the patch from
  `GET /api/pull/diff?number=N`, read only when that tab opens, file by file
  with review threads on their lines). Both routes are local-only and served
  through the route registry by the PR feature group, `pull-detail-group.ts`,
  over `pull-detail-adapter.ts`, whose
  `PULL_DETAIL_SURFACE` is four read-only argv: `gh pr view --json …`,
  `gh pr diff --color never`, and `gh api --method GET --paginate --slurp`
  for the issue timeline and the review comments, each with the PR number
  appended, run in the project's checkout. Reads of one number in flight are
  shared and an answer is reused for 3s; the open tab re-reads every 30s. A failed timeline or review comments read
  costs that part only, and the part says so with the reason in its own place:
  the Timeline tab, and for the review comments the Summary's Comments section
  and the Code tab, which still draws the patch. The Timeline tab and the
  Comments section then show no count. A PR or a patch `gh` could not read at
  all is a 502, so the page keeps the last good one. The header draws a status
  badge only from what was read; when no title was, it shows the number, as
  the ticket tab's does.
  One function, `check-reading.ts`, reads
  each check for the backlog's PR state, the roster and setup banners, the
  setup counts and this tab, so they cannot disagree about one. Its rules are
  the harness's (`ci/pr-wait.ts`): cancelled, timed out and stale are failed;
  neutral and skipped are not; a value it does not know is still running. A
  cancelled Buildkite build reaches GitHub as a failure, and reads as one.
  The one exception is a failed Mergify queue rule (`Rule: <name> (queue)`)
  while `Mergify Merge Queue` runs: it is left over from an earlier queue run,
  so this tab lists it as failed but nothing counts it (`readStanding`, #930).
  Once the queue has given the PR back, it counts.
  A ticket's tab reads the ticket in full from `GET /api/ticket?number=N`,
  open or closed: its state (and how it closed), labels, assignees, author,
  description, comments and the PRs tied to it (the open PRs that close it,
  the backlog's newest PR for it, merged ones included, and any PR the
  tracker links), each opening as a PR tab. The census still supplies the
  open ticket's group, agent and why. The route is local-only, served by
  `ticket-detail-group.ts` over `ticket-detail-adapter.ts`, whose
  `TICKET_DETAIL_SURFACE` is one read-only argv, `tracker/tracker.ts view
  --json --history` with the number appended, so it works on GitHub, Linear,
  Jira and local trackers alike. `--history` adds `labelEvents`, every label
  put on or taken off (the tracker's optional `labelHistory`, GitHub's issue
  events today), or null where the tracker keeps none. A comment holding only
  the loops' hidden `<!-- ralph:… -->` markers is left out of the list, which
  says how many it left out.
  **Open in**, in the ticket's header (`ui/open-ticket-in.tsx`), takes it to
  another app. **T3 Code** is a `t3code://new` link: a new thread with the
  ticket in its composer, not sent, in the project of that repository. The
  other entries are the apps the machine's plugins can open a ticket in:
  `GET /api/ticket/openers` lists them when the menu opens, and
  `POST /api/ticket/open` `{ "number": 72, "opener": "<plugin>" }` opens one and
  answers `{ problem }`, null when it opened. Both are local-only, served by
  `ticket-open-group.ts` over `ticket-open-adapter.ts`, which runs
  `plugins/ticket-openers.ts`; the ticket's address and title are read here
  from its number. The remote page shows T3 Code alone, and a phone no menu.
  A ticket or PR number elsewhere on the project's pages (`ui/panel-link.tsx`)
  opens its tab here on a plain click; Ctrl+click (⌘ on a Mac) opens the
  tracker's or GitHub's page, and a right click offers both with their keys.
  A closed ticket or a merged PR opens a full tab too, read on demand. On a page
  without the panel the number is a plain link out.
  **A project of several repositories** (#925, `repositories.ts`): when the
  checkout's git common directory holds the project marker, the adapter reads
  the project file itself (`projectFileOf`, held to the harness's own reader by
  `contract-parity.test.ts`), runs the frontier and both `gh pr list` reads in
  every repository's clone, and joins them (`joinFrontiers`). Every report counts
  the whole backlog, so a ticket is drawn once, with the standing its own
  repository's report gives it (its `repo` key); one with no clear repository is
  under For you, with what to do on its row. `prs` and `pulls` rows carry `repo` unless
  they are the home repository's, and so do `GET /api/pull` and
  `/api/pull/diff` (`&repo=web`; 404 for a key the project does not have).
  `frontier.repos` lists the repositories, home first, each with the `problem` of
  its latest read and `staleSince` while an earlier one is shown: one that cannot
  be read is named above the backlog and costs only its own rows. `ciHealthOf` is
  each other repository's CI health, which the CI page shows one at a time. The
  backlog's rows wear their repository and can be filtered by it, and the project
  goes by the name in its file.
  An agent is one row (#927, `crew-view.ts`): `supervisors` has its supervisor in
  each repository, and the row is drawn from the one with a ticket in hand, else the
  one past its gate, else one that stopped and wants a look. Start, stop, restart and the controls go to each
  supervisor, and their answers carry `repos: [{ repo, ok, outcome, why }]`.
  With one repository none of these fields is sent and nothing here is drawn.
  **A ticket and a PR have an address** (#862): every page that carries the
  panel takes `?ticket=<number>` or `?pull=<number>`, such as
  `/p/loggd/?ticket=184` or `/p/loggd/loops/rafa?pull=1407`, cold or from inside
  the app. A number that is not a positive whole one is ignored; with both, the
  ticket wins. Beside the page it opens that tab in front, and the query goes
  once that tab is closed, another is shown, or the panel loses its room. In a
  project of several repositories `?pull=12&repo=web` names the repository by its
  key, and without `repo` it is the home one's. Where the panel does not fit, as
  on a phone, it is a full-screen sheet with a Close button instead, and the
  numbers on the page open that sheet too. A tapped number adds a history entry,
  so Back closes the sheet; what the sheet itself links to takes its place, and
  so does a ticket opened with `leavesSheet` from a detail sheet (Phone pieces). On
  the hosted dashboard the details are not relayed (the reads answer 403), so
  the tab or sheet shows what the snapshot holds (title, state, loop, checks,
  the PRs or tickets tied to it) and a link to the tracker or GitHub.
  Under 768 px the sheet has an order of its own (#1015): one bar with the
  number, Refresh and Close, and a foot (`ui/open-bar.tsx`) that opens the
  linked pull request or ticket and the tracker's or GitHub's page. A ticket
  there (`ui/ticket-phone.tsx`, decided in `ui/ticket-phone-model.ts`) opens
  with its title, where it stands and who acts next, in the Backlog's words;
  then its pull requests, its description, its latest comment with the earlier
  ones behind a tap, and the rest in a closed Details fold. When the full read
  is missing one notice says why, with Try again after a failure. A pull request
  there (`ui/pull-phone.tsx`, decided in `ui/pull-phone-model.ts`, #1016) is one
  scroll under tabs that stay. It opens with its title, its state and who acts
  next on the ticket it closes, then **In the way**: a row for each thing that
  stops it from merging, or one row that says where it stands. A tap on a
  checks or review row opens those checks or the comments. Below are the
  description, the checks with the failed and running ones first, the comments
  and a closed Details fold. The Comments fold (`ui/pull-comments-phone.tsx`,
  #1017) opens by itself when changes were requested, or to say that the review
  comments could not be read; closed, it names who spoke last and when. It holds
  the latest comment, the earlier ones behind a tap, then a row for each review
  thread, the outdated ones last, which opens in place on its folder, its quoted
  lines, wrapped, and its replies. The Timeline tab (`ui/pull-timeline-phone.tsx`,
  #1018) starts at the newest event and holds ten until "Show all"; a run of
  commits is one line that opens, and a long comment or review is cut to three
  lines. The Code tab (`ui/pull-code-phone.tsx`, #1018) opens as the list of
  files, all closed, each with its folder, its size and its count of threads. An
  open file keeps its name under the tabs, wraps its lines under their own
  indent beside one number (the old one on a removed line), and holds its
  threads between them. `Code` in `ui/pull-detail.tsx` reads the patch for both
  widths. Without the full read **In the way** comes from the
  backlog, which then says "Checks passed", never "Ready to merge". What the
  two share is in `ui/phone-parts.tsx`. A tablet or a narrow window keeps the
  panel's look.
  The read is one tracker census, so the
  adapter serves it from a 60-second cache and `readAt` says how old the
  picture is. The overview draws it as the **Backlog** panel, its stuck tickets in
  four groups: tickets under a live park that something else will end
  ("parked: waiting for …" with the budget left; a model-free probe watches
  them, so nobody here acts yet), migration blocks, blocks waiting on the
  ci-doctor (`kind: "ci-flake"` on a project with a ci-doctor, which unparks
  those itself, so nobody here acts on them), and everything else, headed
  "waits for you". A park is live until it expires, is escalated, or its budget
  passes the snapshot's own clock; a spent one is a person's again, so it falls
  back to the migration group or to "waits for you". So does a live park only a
  person can end (`hold-lifted`, `label-removed`): the probe watches it, but
  somebody has to take the label off.
  On a phone the top of the panel is two lines (#1001): the warnings as one
  (`backlogNotes` in `ui/backlog-model.ts`: "No new claims: 6 of 6 open · +2",
  heaviest first, and a tap shows each whole) and the counts as a
  `SummaryStrip`, what waits for the operator first. A count opens the section
  it goes to, and clears the search first. The key to the marks is behind the
  header's `?`, and "Read 1m ago" is the last line of the page.
  Under the strip is one row (#1006, `ui/backlog-search-phone.tsx`): the search
  box and a Filter button (`FilterSheet`), whose sheet holds Repository (in a
  project of several), Show (By spec only) and Group by. Each filter that is on
  is a chip under the row (`activeBacklogFilters` in `ui/backlog-model.ts`), and
  a tap takes that one off; Group by hides nothing, so it is none. While the
  search has text, For you and Waiting are not drawn, and the folds with a match
  are open with every match in them, in both views. By state cuts its lists with
  `searchStateRows`, and a search there adds a fold **Not queued** for the open
  tickets and specs that no list has. When nothing matches, "Show everything" clears the search, Show
  and the repository.
  Below that (#1002, `ui/backlog-phone.tsx`) **For you** takes the place of the
  stuck panels: record rows under Needs a migration, Stuck, Pull requests and To
  decide (`forYouGroups`), five at first. The stuck tickets somebody else moves
  on are in the closed **Waiting, not on you** (`waitingRows`), so each stuck
  ticket is in one of the two. A row opens a sheet with all the page knows of
  the ticket (`ticketFacts` in `ui/backlog-facts.ts`), what a desktop keeps in
  hover text included, and with Open ticket, Open PR, Ask and Send to.
  By spec is folds there too (#1004, `ui/backlog-tree-phone.tsx`): one closed
  fold per spec with its progress in a line (`treeProgress`: "#4140 · 3 open ·
  2 done · 1 ready"), then Standalone and Finished specs, ten at first. Inside,
  the spec's own row and then its tickets, 12 px in per level and 24 at most.
  A row wears one mark (`ticketMark`) and says one fact (`rowFact`: what waits
  for you, else what blocks or holds it, else who works on it), both in
  `ui/backlog-model.ts`, and opens the same sheet. A blocker in the sheet that
  has a row closes the sheet and goes to it, opening its fold and clearing a
  search or a filter that hides it.
  By state is folds of the same rows (#1005, `ui/backlog-state-phone.tsx`, from
  `stateRows`): Ready now, In flight, Occupied, Blocked, and Specs and stuck
  when there are any, all closed, each with its count and ten rows before "Show
  all". A ready group keeps
  its spec's heading, a row in flight says who works on the ticket and where its
  pull request stands (`inFlightFact`), and the tickets that gate others end
  Blocked under a heading of their own, with a triangle in place of their mark. The strip's ready, in flight, blocked and occupied open their fold and
  go to it, from either view.
- **A project's tickets** (#1248). `readTickets` in `ui/ticket-read.ts`
  joins the parallel lists of the backlog read by ticket number.
  It takes the read, which tracker the tickets live in and the roster (null for
  either while it is not known), and gives each open ticket with its state,
  spec, next actor, claim, blockers, what it frees, pull request, trail and
  labels. It also gives the closed tickets the tree still holds, the merged pull
  requests, and what is tied to a number the backlog does not hold. A merged pull
  request of a ticket left open comes apart (`landed`): it never decides who
  acts. The tree wins over the flat lists, and a ticket the tree has closed is closed. Pull requests
  count only on GitHub, with the roster known. The factory's Pipeline and Needs
  you read it, and so do the rows of the side panel, the card's drawer and the
  floor's ticket sheet (`ticketRows`). The Backlog takes only the next actor from
  it (`ticketActors`) and joins the rest itself, and the floor's lanes
  (`factory-model.ts`) match merged pull requests themselves. A new fact about a ticket goes in there.
- **Who acts next** (#942). One pure function, `whoActs` in
  `ui/blocked-model.ts`, says who has to move a ticket on and why in a line,
  and `ui/actor-line.tsx` draws it.
  The Pipeline's cards and their drawer, the Backlog's rows and the side
  panel's ticket rows show its answer, with "You" filled in. The three lists of
  what waits for the operator (the Backlog's **For you**, the factory's **Needs
  you**, for every project, and the side panel's **Needs you**), and the By spec
  tree's **For you** filter, are the
  tickets whose answer is "you" (`yours`), so they hold the same ones; only the
  factory's leaves out a `held` ticket, a decision already made. The first row
  that matches decides:

  | # | The ticket | Who acts |
  | --- | --- | --- |
  | 1 | blocked, under a park on `hold-lifted` (which never runs out) or a live one on `label-removed` | you: take the label off |
  | 2 | blocked, under any other live park | what it waits for |
  | 3 | blocked on a flaky test with no park, with a ci-doctor on the roster | the ci-doctor |
  | 4 | blocked, anything else (a migration, a spent park, no reason found) | you |
  | 5 | has a `human` reason | you |
  | 6 | its open PR has `hold` or a `<loop>-blocked` | you |
  | 7 | its open PR has a `<loop>-wip` | that loop |
  | 8 | its open PR has `waits-on-pr` and the wait is not over | the other PR |
  | 9 | its open PR is a draft with `merge-handoff` | you |
  | 10 | its open PR, not handed over nor queued, has its own coder's `<loop>-done`, or is not red and has a medic's while its coder is not running | you: merge it |
  | 11 | claimed by a `-wip` label or an assignee | that loop or person; you, when it is assigned to the project's `owner` and no loop claims it |
  | 12 | red PR with `merge-rescue` or `merge-handoff`, a pr-medic running | a medic |
  | 13 | red, ready PR on no running coder's branch, a pr-medic running | a medic may |
  | 14 | any other red PR | nobody, and what is known of why |

  Any other ticket (ready, green, testing) says nothing. Neither does a red PR
  on a ticket behind another open one (rows 12 to 14), whose claim the frontier
  does not report. A named loop whose supervisor is not alive is "not running".
  A PR whose labels could not be read decides nothing, so a failed read never
  says "nobody". The PR a `waits-on-pr` one waits for comes from the medics'
  `medicWaits` in the ci-health store, by the rule of `waitState` in
  `pr-medic/gate.ts`; until it is read the line says "another PR". On a Linear
  or Jira project the PR rows do not show, because GitHub's closing references
  tie PRs to GitHub issues only.
- On a project whose roster names a verifier, the snapshot also carries
  `following` — `{ readAt, view, problem, failedAt }`, the verifier's watch store as
  `verifier/following.ts --json` prints it (#569), on the frontier's TTL and,
  like it, served stale while one background read refreshes it past the TTL. A
  missing store is an empty `view.watches`; an unreadable store, a failed run
  or output this dashboard does not know is `view: null` with the reason in
  `problem`, never an error for the snapshot. Once a view has read, a refresh
  that fails keeps serving it with the reason in `problem` and `failedAt`
  saying when, until a later read succeeds. The project page draws it as the
  **Following** panel: watches in progress with their next check-in, finished
  verdicts (with what the watch's mode did to them), what observe mode held
  back, and the criteria marked not verifiable live. Without a verifier the
  field is absent and the CLI never runs.
- The snapshot also carries `ciHealth` — `{ readAt, view, problem }`, the
  ci-doctor's store as the dashboard reads it. Its source is three filesystem
  reads and no API call: the checkout's `.git` for the git common directory,
  `.ralph/config.json` for `ciDoctor.retry.perDay`, and
  `<git-common-dir>/ralph/ci-health.json` itself. `view` carries `main`
  (`state`, `since`, `build`, with the last two `null` on the `unknown` shape
  the classifier writes), `cases` (every case but the parked and the infra
  ones, worst first by the store's own `mainReds×3 + dequeues×2 + redBuilds`),
  `incidents` (the OPEN infra cases — `fixed` and `retired` are history and are
  left out of a list headed "open"), `parked` (one per `parked:<issue>` case,
  with its unpark history newest first, until the gate sees the ticket
  released), `retries` (`day`, `count`, `cap` and
  `today`, which says whether the count's day is the read's — the store carries
  one day and rolls it over lazily), `reverts` (open first; the store records no
  timestamp, so "recent" cannot be expressed and is not claimed), `lostTime`,
  `metrics`, `waits`, and `held` — every case an unexpired lease holds,
  whatever list draws it.
  `held` is a flat list on purpose: a parked ticket IS leasable
  (`ci-doctor/gate.ts` returns `parked:<issue>` as a work verdict) but is drawn
  in `parked` rather than in `cases`, so a reader asking what a doctor is
  working on must not depend on which list its case landed in.
  `view` is NOT null for a missing store: an absent, truncated or
  wrong-version store folds to an EMPTY view, because the store is a cache the
  next scan rebuilds and a project whose doctor has never run has nothing to
  report. `view` is null only when the checkout's `.git` could not be read at
  all, and `problem` then says so. The overview draws it on its own **CI health**
  page (`/ci`), which says so in place of the panel on a project that staffs
  no ci-doctor.
  On a phone the page opens with `ui/ci-health-phone.tsx` (#1030) in place of
  the four tiles: the repository picker with each main's colour, main's block
  (its colour, its age and which doctor holds the worst open regression), the
  counters, and "Needs you" (the open incidents and what was handed to a
  person, each ticket once). Under it are two closed folds (#1031) in place of
  the "Needs attention" card, each absent when its list is empty: **Tests** (8
  rows, then "Show all N"; the kind is in the filter sheet, and the search shows
  above 12 cases) and **Parked tickets**. Then three more folds in place of the
  other cards (#1032): **Cost**, **History** (the 14-day chart, then the
  reverts) and **The doctors**, with today's retries; for another repository of
  the project, whose doctors are not known here, that one is **Retries**. The
  chart is one slider: a touch, a slide or an arrow key picks a day, and the line
  above it says that day's numbers. The incident and handed-off counters go to
  "Needs you"; each of the others opens its fold. Every row opens the page's one
  detail sheet. What all of this says, its order and its colours are in
  `ui/ci-health-model.ts`; the cost figures and the chart's legend, lines and
  bars, which a wider screen draws too, are in `ui/ci-health-shared.tsx`.
  `lostTime.minutes` is an ESTIMATE from median red-BUILD wall time, not the
  per-job time it stands for: nothing in the store persists a job duration, so
  every surface that prints it says so.
  `metrics` is the ci-doctor's own success measure as a 14-day trend
  (felipearos/ralph#163): one entry per UTC day, oldest first and ending on the
  day of the read, each with `knownFlakeReds` (red builds whose failing tests
  were all known flakes) and `parkedOnFlake` (the day's highest count of coder
  tickets parked on a flake). The series is zero-filled rather than sparse —
  `ci-doctor/scan.ts` writes a day only when it counted something, and a chart
  with holes reads as missing data when it means nothing went wrong — so
  `recorded` carries the "the doctor has never run here" the zeros erase. Both
  counters are running MAXIMA, not tallies: the scan recomputes them from a
  72-hour window of evidence but the store keeps 30 days, so assigning would
  zero out a day the window has moved past. `CI_METRICS_TREND_DAYS` is fenced
  at or below that retention by `dashboard/contract-parity.test.ts`.
  `waits` is the median minutes one coder iteration spent waiting on CI and on
  the merge queue, over 24 hours and 7 days. It is read from the wait results
  under **every** configured root's `.ralph/logs` — `ralph.sh` redirects
  `ci/pr-wait.ts`'s stdout into one `pr-wait-<iteration>-<round>.json` per round,
  and `ci/merge-wait.ts` files its own in the same shape so an in-session queue
  wait is countable too — summed per iteration and per mode, then medianed
  across iterations. Filesystem reads only; no API call and no process. Three
  things it depends on, each fenced by a test: the `.jsonl` history beside the
  results holds the SAME records and is never read, the worktree is part of the
  iteration key because two supervisors can mint the same
  `<ts>-<pid>-<iteration>`, and the window comes from each file's mtime, since
  a `WaitResult` carries `elapsedSeconds` but no clock and the filename's stamp
  is local time. A median rather than a mean: one 25-minute timeout would move
  a mean further than the typical wait it describes. An absent `.ralph/logs` is
  no waits (a fresh checkout has none); `waits.unreadable` names only a
  directory that exists and still could not be listed, so a panel showing no
  waits can say whether nobody waited or nobody looked.
- `POST /api/control` — send one control. The body names the loop and action:

  ```json
  { "loop": "ralph", "action": "stop", "run": "run-1", "stopKind": "blocked", "why": "…", "confirm": true }
  ```

  `action` is one of `pause`, `resume`, `stop`, `approve`, `deny`,
  `arm-gate`, `disarm-gate`, `retry`, `abandon`, `release`, `retry-phase`; `run`, `why`, `id` (idempotency key) and `reconfirm`
  are optional, and `stopKind` applies only to `stop`. `scope` (`iteration`,
  the default, or `phase`) applies only to `pause` and `stop`: `phase` makes
  the command take effect at the loop's next phase boundary instead of its
  next iteration boundary. `retry-phase` runs the phase just finished again,
  and the loop accepts it only while held at a phase boundary. `arm-gate` and
  `disarm-gate` require `phase` (`select`, `implement`, `verify`, `review` or
  `finish`), the phase the gate holds the loop before, and no other action
  takes one. `abandon` and `release`
  require `issue`, the ticket whose claim they act on, and clear that
  ticket's phase ledger once they apply. No other action
  takes one. **`stop`, `abandon` and `release` require `"confirm": true`**; the
  server rejects them otherwise. When the loop's supervisor reads as `dead`,
  `retry`, `abandon` and `release` are applied at once: dispatch runs the
  loop's own `loop/controls.ts poll` as an operator (not `--supervised`), as
  the run on record, with `RALPH_PLUGINS=` and `--only
  retry,abandon,release`, so the answer is the recorded one, nothing reaches
  a plugin, and any other command waiting in the inbox is left for the next
  supervisor. It does not poll when the control record belongs to a newer run
  than the loop state names. The poll runs under `flock -n` on
  `.ralph/logs/supervisor.lock` — the lock `start.sh` takes and its wrapper
  holds for the supervisor's life — and refuses on its own when the recorded
  owner is alive, so a supervisor `start.sh` launched after the page's
  liveness read is found rather than raced, and none can start mid-poll (a
  `ralph.sh` started by hand holds no lock; the owner check only narrows it) (`start.sh` waits up
  to two seconds for the lock). Either way the command stays in the inbox for
  that supervisor, and the answer says so. Every other command, and any command
  to a live or unknown supervisor, waits for the loop's own poll. The response is dispatch's result — `outcome` is `applied`,
  `refused`, `replayed`, `needs-reconfirmation`, `not-for-this-loop` or
  `deferred`, with `recorded`, `at` and the stop confirmation — always a 200.
  Client errors are distinct: `400 ControlRequestError` (malformed body, missing
  loop or action, unknown action or stop kind, a missing or misplaced `issue`),
  `400 ConfirmationRequired`,
  `404 UnknownLoop` (not in the roster), `409 LoopNotAddressable` (a roster
  loop with no checkout).
- `POST /api/doctor` — the **Fix** panel's route:

  ```json
  { "loop": "ralph", "action": "repair", "plugin": "orca", "check": "consumer", "repair": "rebind" }
  ```

  `action` is `diagnose` (the default), `repair` (with `plugin`, `check` and
  `repair`) or `fix-all` (with `plugin`). It runs the harness's
  `plugins/plugin-doctor.ts` in the loop's checkout, with `RALPH_PLUGINS` and
  `RALPH_PROJECT_PLUGINS` removed so the project's config and the host's plugin
  list say which plugins are on, and answers `{ loop, plugins,
  steps, stopped, history, problem }`: each enabled plugin's checks (status,
  detail and the repairs a failed one offers), the repair steps just taken,
  why Fix all stopped short, and the loop's recorded diagnoses and repairs.
  `plugins` is empty when no plugin is enabled, and the page then shows no
  panel. The `disable-plugin` repair edits the project's `.ralph/config.json`
  (for a plugin only the host's list turns on it edits nothing and names the
  command that does) and **requires `"confirm": true`**. A POST even to diagnose, because a
  diagnosis is recorded and asks the plugin's backend questions. Client errors
  are the control route's kinds. The page names no plugin backend and no verb:
  the checks, their words and their repairs all arrive in the answer.
- `POST /api/start` — `{ "loop": "ralph" }`. Runs `start.sh` at the loop's
  checkout through lifecycle dispatch. No confirmation: the response's
  `outcome` is `started` (with `pid`), `already-running` (the worktree lock's
  idempotent no-op; nothing is launched) or `failed`, with `why`.
- `POST /api/restart` — restart-to-apply:

  ```json
  { "loop": "ralph", "confirm": true, "stopKind": "blocked", "why": "…", "id": "restart-1" }
  ```

  **`restart` requires `"confirm": true`**; the server rejects it otherwise.
  `run` (defaults to the observed run), `why`, `stopKind` (default `blocked`),
  `reconfirm` and `id` are optional. The response is always a 200 carrying
  `outcome` (`started`, `already-running`, `failed`, or `halted` with `halt`:
  `stop-refused`, `stop-unreachable`, `stop-pending`, `supervisor-running`,
  `supervisor-unknown`), the stop `dispatch` sent, the stop `confirmation`
  (`confirmed`/`unreachable`/`pending`), the `start` report, and the
  `checkout` report. It answers only once the sequence ends, up to about two
  minutes; re-issue with the same `id` to keep waiting.
- `GET /api/loops/:name/checkout` — `{ loop, checkout }`, the read-only
  report of what a restart would leave in place: `branch`, `dirty` and
  `changes` (`git status --porcelain`), `claims` held for the worktree,
  `midTicket`, and `unpushed` — the commits on HEAD no remote-tracking ref has
  (`git log HEAD --not --remotes`, at most 50), or null when git could not say.
- `POST /api/stop-now` — the emergency stop:

  ```json
  { "loop": "ralph", "confirm": true, "why": "the model held a turn for 40 minutes", "run": "run-1", "id": "now-1" }
  ```

  **`stop-now` requires `"confirm": true`**; the server rejects it otherwise.
  `why` (the operator's reason), `run`, `reconfirm` and `id` are optional. A
  request naming a run the loop no longer holds is `needs-reconfirmation`
  before anything is looked at. Otherwise the target is checked in order —
  `pid-file`, `alive`, `ralph.sh`, `cwd`, `group` — and the first failure is
  `refused` with the mismatch named and nothing sent. A target that passes gets
  SIGTERM to its process group, then SIGKILL if anything is still there after
  ten seconds, a child that ignored SIGTERM included. SIGKILL goes only to a
  group still provably the loop's: the re-verified supervisor or the leader the
  check accepted (by start time) is alive, or the pid counter (`/proc/loadavg`'s
  last pid) has not wrapped since the check, which is the only way the number
  could be reused while the group has members. Members of a group it cannot
  vouch for are reported, not killed.
  Each signal is appended to
  `.ralph/control/signals.jsonl` before it is sent, and one that cannot be
  recorded is not sent. With the supervisor gone, the loop's own `controls.ts
  interrupted` records the stop, as the run on record, under
  `.ralph/logs/supervisor.lock` and with `RALPH_PLUGINS=`: `confirmed`, kind
  `interrupted`, with the iteration it cut short and the ticket the run holds.
  The claim is kept. The response is always a 200: `outcome` (`interrupted`,
  `refused`, `survived`, `needs-reconfirmation`, `not-for-this-loop`), `why`,
  `target` (`pidFile`, `pid`, `group`), `checks`, `signals`, `recorded`, the
  recorded `stop` and `audit` (the file's path).
- `POST /api/resume-work` — `{ "loop": "ralph" }`. Starts the loop again after
  Stop now, through `start.sh` in the same checkout with `RALPH_RESUME_WORK=1` and
  `RALPH_RESUME_ISSUE` naming the interrupted ticket. That makes `ralph.sh` leave
  HEAD where the iteration left it, so it never resets or fast-forwards to the
  base branch; the new run picks up the branch and reconnects that one ticket's
  claim, even a lease that lapsed meanwhile, as long as no other run has taken it.
  The request needs no confirmation. It is `refused`, with nothing started, while
  a supervisor is alive or its liveness cannot be seen, while the record holds a
  stop nobody confirmed, and when the stop on record is not a confirmed
  `interrupted` one (any other ending is a plain Start's). The response carries
  `outcome` (`started`, `already-running`, `failed`, `refused`,
  `not-for-this-loop`), `pid`, `why` and the `checkout` report.
- Start, restart, Stop now and Resume work answer client errors with the same
  kinds as `/api/control`.
- Everything else is 404; any other method is 405.

On the loop page, the header offers **Start** for a loop with no live
supervisor, and **Pause** and **Stop** split buttons for a live one: the left
half acts after this iteration, the chevron offers "after this phase" (for a
role with phases), and Stop's chevron also holds **Right now** (Stop now) and
**Restart with current lineup**. Stop, Stop now, Restart and giving a ticket
back all confirm in one dialog that says what happens in plain words, shows
what stays in the worktree (from the checkout report, read when the dialog
opens), takes an optional reason and folds the mechanics under "Technical
details"; only its confirm button sends `"confirm": true`. Restart's dialog
warns when the checkout is dirty or mid-ticket. A pause hold's panel carries
**Resume**; an approval hold's reads "<loop> is waiting for you" with
**Continue** (and, when the gate before that phase is still armed, "Continue
and stop asking before <phase>", which approves and then disarms it),
**Stop loop** (deny: the run ends as blocked) and, at a phase boundary,
**Redo <phase>**. **Ask me before** shows one pill per phase; a click arms or
disarms the gate before it. A loop that stopped `failed` whose supervisor
reads as dead shows a **Failed** panel with its reason, **Retry & start**
(records the linked attempt, then starts the loop only if the retry was
applied or already had been) and **Start without retry**. A loop stopped by Stop now shows a
"stopped mid-ticket" panel in place of Start: the iteration and ticket, then
the branch, uncommitted changes and unpushed commits from the checkout report,
with **Pick up where it left off** (Resume work) and **Give #n back…**
(release). A **Tickets stuck on this loop** notice lists each other run's
expired claim (sent as abandon; not while the supervisor's liveness is
unknown) and — once the supervisor is dead — each of the run's own claims,
lapsed or not (sent as release), each with **Give back…**. The right-click
menu on a loop card offers the same actions in the same words, state first,
and opens the same dialog. Every command names the run the page last
observed; a `needs-reconfirmation` result says "The loop restarted since this
page loaded" and offers **Send to the new run** instead of resending it. A
channel command's answer reads as what it does ("Pausing after this
iteration…", "Will pause after this iteration") and gives way to the state it
led to once the control view shows it (a pause to the Paused panel). Saving a
lineup that changes the orchestrator offers **Save & restart now** beside
**Save for next start**, and while the run that read the previous lineup
keeps going the page says so, with **Restart now…**. The last answer — the
recorded outcome, the start report, or restart's stop confirmation, start
result or halt reason — is shown beside the control view: a degraded or
unreachable channel, a stop still pending, deferred and given-up commands,
and the recorded command history.

Beside them, **Notifications** lists the loop's alerts newest first — kind,
subject, ticket, iteration, time, the redacted body, and a chip per channel that
says whether it got it and why not — with **Mark read**. **History** lists what
operators did to the loop, newest first: each command, Stop now and plugin
repair with its outcome, the operator's reason, the recorded answer and, for a
refused Stop now, the check that failed. The **Notifications** page shows the
newest alerts across every loop, and its **Mark all N read** asks first, saying
how many are high priority. On a phone an alert is a row of two lines (#1020):
its subject, then the loop, the ticket, a short age and "not delivered" when a
channel failed. A tap opens a sheet with the whole alert, where it was sent, and
buttons to its pull request (the one a push about it opens), its ticket and its
loop. Under them the sheet marks the alert read and goes on (#1022). A loop has
one read mark, a time, so the button says which older alerts go with it ("Mark
read with 4 older from jax"), and a line above it how many of those are high
priority. After a mark the sheet moves to the next unread alert of the list it
was opened from, and closes when none is left after it; **Next** moves without marking,
and opening an alert never marks it. A failed mark, the wait for a remote
machine and why a button is disabled are lines above the button.

On a phone the loop page has these controls in an action bar and its Controls sheet
instead (`ui/loop-bar-model.ts`, `ui/loop-bar.tsx`; #1010, below).

On a phone the **Notifications** page has no pager (#1021): it opens on the
unread alerts of high priority, with the other unread ones and those already read
folded under them, 8 of each until **Show all** (50 more at a time in a long
feed). A new alert of high priority opens its section again if it was closed. A search, or a loop, a kind or
"Unread" picked under **Filter**, gives one flat list instead, built from the
loops' feeds the page already has; the mark button is hidden meanwhile, since it
marks every alert. With no records, each panel says so; a record that
cannot be read is a sentence in its panel, never a failed page.

When a plugin is enabled for the project or the host, the loop page shows a **Fix** panel
per plugin: its checks in order, whether each passed and what failed, a button
for each repair a failed check offers (the default one first, as the primary
button), **Fix N checks** (Fix all, counting the failing checks it gets
through before one with no default repair, where it stops), **Re-check**, and the loop's repair history. What a repair or
Fix all did is said on the check it touched ("Fixed · <repair>", "Repair
failed: …"); why a Fix all stopped is the card's description. Turning the
plugin off is not a per-check repair: the card's footer offers it once
("Not using <plugin> here?") behind a confirm dialog. The history lists
repairs and Fix all runs by label with how long ago, a Fix all's own repairs
nested under it, and folds the diagnosis every page load records into one
"+N check-ups" line. While the first diagnosis runs, a "Checking the <plugin>
plugin…" line holds the place. Plugins are off by default, and with none
enabled there is no panel. The remote page cannot ask the doctor: for a
project whose config enables a plugin (the snapshot's `plugins`) it says in one
line that checks and repairs run on the local dashboard, and otherwise shows
nothing. The loop's controls never go through a plugin, so they work whatever
the panel says.

A loop card's face is still until the card is pointed at or holds the keyboard's
focus, and still again after: its expression says the loop's state either way.
`animate: "hover"` alone only makes a face look still, and keeps its endless
animations going; the rules at the end of `ui/globals.css` drop them. Faces that
all move at once cost about half a core for as long as the page is visible
(measured with 14 loops). The one face of a loop's page and those of an open chat
move all the time, by design.

The overview adds claim chips and a runner-failure line to each loop card, the
machine-wide **Ownership** table (contested tickets are also counted in the
summary; on a phone it is groups of rows, below), and unattributed loop records
under Reconciliation. The loop page is
built for a glance: its header and controls, any alert that needs the
operator (stop reason, runner failure, state problem), the current phase, four
numbers (iteration, this ticket's cost, the last 7 days' cost, context used)
and the **Issues** table. Everything else sits under **Details**, one row per
topic, each closed until opened (the choice is remembered per browser):
**Activity** (agents and the step feed), **Raw log** (the live iteration log,
whose stream opens only while the row is open), **Notifications**, **Control
history** (control record and audit history), **Runs** (every start of the loop
with its harness version and how it ended; the version it is on now is also a
badge beside the loop's name), **Run** (progress, tokens,
identity, live presence, claims, journal, worktree actions, raw record) and
**Cost**. The page falls back to the run's `timeline` when observe's presence
cannot be attributed to the loop.

On a phone the first screen answers for the loop (#1009). Its head is a small
face, the status, the role and the ticket; the name is in the frame's header, the
harness version is the summary of Runs and the branch is in Run. Under it is one
notice in full, the first that applies: it waits for you, failed, was
interrupted, is paused, has no checkout, then what the control record and the
observer say, and last how it ended. A failure is told once, with the retry
schedule in one line and the runner's record behind **What the runner said**. The
other notices are one line each. A tap on a line, or on **More**, opens the
detail sheet with the full text and the notice's buttons. Then comes **Now**, or
**Last seen** when the loop is not running: the phase, its segments and the last
action. Data whose last read failed is said by the frame's one line, the
controls' read included.
`ui/loop-notices-model.ts` decides the order and the words, and
`ui/loop-phone.tsx` draws them.

The sections under it are rows on a phone (#1011), five of each (two of Run's
journal) until **Show all**, and a tap on a row opens its sheet with every field
and action the desktop shows. **Issues** starts with the running one.
**Activity** has its agents and then the newest stage first. **Plugins** is a
row per plugin with how many checks failed; its checks, repairs and history are
in the sheet, and turning it off is apart at the sheet's end, behind a question.
**Repositories** keeps the Create checkout button in the section and the path in
the sheet. **Notifications** has its filters in a filter sheet. **Raw log** is
one line on the connection and a log of 60% of the screen, which follows its
end, stops when scrolled up and goes back with **Jump to the end**. **Cost** is
four figures, then its tasks and its models. **Run** says in one line that the
live reading agrees with the record, or lists only the values that differ, and
its raw record starts closed. Each section is at most a screen and a half long
as it opens.

The commands are in a bar of their own there, above the bottom bar and always in
sight (#1010). It holds the one action the loop's state asks for: **Pause**,
**Continue**, **Resume**, **Retry & start**, **Pick up where it left off** or
**Start**. A loop that waits for your answer also has **Stop loop…**, apart from
Continue. **Controls** opens a sheet with the rest: a pause after this
iteration or after this phase, what else the state offers (Redo, Continue and
stop asking, Start without retry), a row per phase under **Ask me before**,
**Models**, the restart, **Give #n back…**, and the stops last, under a heading
of their own. Every stop asks first, Stop loop included, and so do the restart
and a give back. The notice in the page does not repeat the bar's buttons; its
sheet, which covers the bar, has them. What became of the last command is one
line above the buttons: a tap opens all of it, and **Dismiss** takes it away.
Until the controls are read, Pause is off and the line above it says so. A wider
screen keeps the buttons in the header.

Two rows of the Controls sheet open a sheet of their own (#1012). **Models** has a closed row
per stage with its tool and model, and a dot when it has a change not saved; a
tap opens its fields in place, one stage at a time. The reviewers come next, then
the tool versions and **Refresh models**. The save bar is one line and its
buttons, always at the sheet's foot; a change to the orchestrator has two ways to
save there, and Discard is then its icon. **Ask <loop>** opens the chat, under the
agent card's rule: the loop is stopped or halted, or a chat exists, and then the
row says **Answering…**, **New answer** or **Continue chat**. The page holds the
chat, so turning the phone keeps it.

The rest of the page has another order there too (#1008): a summary strip in
place of the four numbers, and then every section as a closed fold with one line
of its state: Activity, Issues, Repositories, Plugins, Notifications, Raw log,
Cost, Runs, Control history, Run. A section that does not apply to the loop has
no row. The strip counts the repositories with no checkout and the plugins to
fix, then gives the context in percent, the cost of 7 days and of this ticket,
and the iteration, without those that are zero or unknown; a tap on one opens
the fold it counts. How each fold was left is kept per loop for the browser's
session. Only Repositories opens by itself, when the loop has a checkout but
none of its repositories can take work:
each has no checkout, cannot be seen, failed or is blocked. One that is only not
running does not count, since Start brings it back. The plugin check still runs
once when the page opens, as its answer is the row's summary.
`ui/loop-folds-model.ts` decides the order, the summaries and the counters, and
`ui/loop-folds.tsx` draws them.

A roster loop with no discoverable checkout is reported as `unknown`, not as a
healthy loop. Orphaned/prunable checkouts are reported under `reconciliation`,
never as loop panels.

Each loop panel also carries its live detail, read from that worktree's
`observe --json`:

- `actors[]` — every stage actor with `stage`, `state`
  (`running`/`completed`/`failed`/`degraded`/`unknown`), `runner`, `model`,
  `invocation`, `startedAt`/`endedAt`, `lastAction` and `activityAt`. A
  `running` actor whose supervisor is not alive reads `unknown`.
- `issue` and `issueTitle` — the title comes from the loop's own issue history
  when it records one, else from the `<loop>/<issue>-<slug>` branch; otherwise
  it is `null` (rendered as unknown).
- `branch` and `iteration` (`{ index, max }`).
- `presenceProblem` — `null` when observe's result belongs to this loop,
  `unavailable` when observe could not be run or read for the worktree, and
  `unattributed` when observe named a different loop (or `unknown`) for it. In
  both problem cases `actors` is empty and the panel says the actors are
  unknown; the rest of the response is unaffected.

`unattributed` at the top level lists worktrees whose loop record resolves to
no roster loop (a copied or moved record, an unreadable one, or an owner the
roster does not name), so such a loop is reported rather than silently dropped.

### Claims and ownership

A claim has two halves: the durable lease (`claim-lease status --json`, which
carries the expiry) and the `<loop>-wip` label on the open GitHub issue
(`gh issue list`). Each loop panel lists its claims with issue number, title
and expiry:

- `active` — a lease for that loop whose expiry is still in the future. This is
  the only way a claim renders as active.
- `expired` — the lease has lapsed. A lapsed lease is listed only while the
  loop's label or current run still points at it; leases are never deleted.
- `unknown` — a label with no lease for that loop, an unparseable expiry, or a
  lease store that could not be read.

`ownership.issues` maps every claimed or in-flight issue (a running loop's
current issue) to its owner. Exactly one contending loop — a non-expired claim,
or running on the issue — is the `owner`; two or more is `contested` and listed
in `ownership.contested`; only lapsed claims means no owner and `expired`.
`ownership.sources` says whether the lease store and GitHub could be read. A
source that could not run degrades to `unavailable`; a drifted shape is a 500.

Each loop panel also carries its token usage and recent journal entries, read
through the same adapter:

- `usage` — `{ session, runId, iteration, run, context }` from `usage/usage.py --json`,
  token counts as raw integers (`input`, `output`, `cache5m`, `cache1h`,
  `cacheRead`, `inputTotal`). It is `null` — unknown, never zero — when the loop
  has no durable record, no recorded session (the `session <uuid>` detail of
  `iteration-start`, else the session the record keeps for the run), no
  transcript for that session, or when the report is for another run. `run` is
  `null` when the worktree has no `.ralph/logs/usage-ledger.tsv`, and
  `context.window`/`context.percent` are `null` for a model with an unknown
  window.
- `journal` — up to five entries the loop signed (`Loop: **name**`), newest
  first: `{ name, at, issue, loop, title, outcome }`. It is `null` when the
  journal cannot be read (no journal dir, no harness `origin/main`) and `[]`
  when the loop has no entries among the project's newest 100. Entries that
  sign no loop are shown on no panel.
- `triage` — the loop's intake activity, and `null` for any loop whose role
  gives the triage panel no meaning (`ROLE_PANELS[role].triage`, so today every
  role but `triager`). It carries `writesLastHour`, `maxWrites` and up to ten
  `units`. `writesLastHour` counts `result: "applied"` lines stamped inside the
  TRAILING hour across the worktree's `.ralph/logs/triage-apply-*.jsonl`, read
  straight off disk like the usage ledger and bounded by the window: a ledger is
  append-only, so one whose mtime is older than the hour is skipped unread. It
  is `0` for a triager that has applied nothing and `null` when a ledger could
  not be read — unknown, never a count that silently dropped a unit.
  `maxWrites` is `RALPH_TRIAGE_MAX_WRITES` **as this dashboard's environment has
  it**, which is the triager's only when both processes share one, and `null`
  when nothing configured it; it is a PER-PLAN cap, not an hourly budget, so it
  is shown as the scale a plan is measured on rather than as a limit the writes
  beside it approach. `units` are the newest ten journal entries the loop signed
  that carry an issue number and an outcome recording that something was applied
  (`all blocked` and `retry later` applied nothing; `gave up` leaves a marker
  comment, so it counts), one row per unit with the latest attempt winning.
- `case` — the ci-health case this loop's own UNEXPIRED lease holds, and what
  its card leads with where a coder's leads with its ticket. `null` three ways
  and the panel does not tell them apart: the loop's role gives the CI health
  panel no meaning (`ROLE_PANELS[role].ciHealth`, so today every role but
  `ci-doctor`); it is a doctor holding nothing; or the store was not read at
  all. The third is why a reader must not say "no case" on the strength of it —
  the snapshot's `ciHealth.problem` is where an unread store is reported.
  An expired lease holds nothing, so it reads as `null` rather than as the loop
  that let it lapse.

Each loop panel also carries its recent timeline activity and its runner-failure
reason, both read for the loop's recorded run:

- `timeline` — up to ten `{ stage, label, at, iteration, run }` activities from
  `loop/timeline.ts --json --run <run>` (with `RALPH_TIMELINE_ROOT` set to the
  worktree), newest first. Labels arrive ANSI-free from the CLI; the GUI does no
  text parsing. It is `null` (unknown) when the timeline could not be read, no
  iteration event file matched the run (`exists: false`), or the loop has no
  recorded run. `[]` is a timeline with nothing in it yet.
- `runnerFailure` — `{ state, reason }` from `runners/runner-failure.ts status --json
  --run <run>` (with `RALPH_PROJECT` set to the worktree). `failed` carries the
  newest settled observation for the run and loop as `reason`: `kind`, `stage`,
  `summary`, `evidence`, `runner`, `model`, `exitCode`, `issue`, `visibility`,
  `at`. `none` means the record was read and the run did not fail. `unknown`
  covers every other case: the record could not be read, the run is unknown, or
  the run failed (`loopStatus: failed` or a `failed` stop) but no runner failure
  is recorded. Set this beside `stopReason` to tell a provider outage from a
  model-level stop.

A timeline or failure read that cannot run degrades only that field. A drifted
shape (a `timeline` version other than 1, a malformed observation) is a 500.

## Architecture

The GUI is extractable from day one. It speaks to the Ralph runtime **across a
process/JSON boundary** for everything about loop state. What it may import of ralph's
TypeScript (house rule 3 in `AGENTS.md`) is
the `HARNESS` list of `read-only.test.ts`, each with its reason: `loop/paths.ts` (where the
harness and project are) for the server and the preview, `loop/project-id.ts` (a project's id
from its checkout's `.git`) for the registry — the rule the loops key their
lineup and Jav blocks by, so the two cannot disagree — `records/learnings.ts`
(the learnings file format), `loop/gate-rules.ts` (a rule leaf: what a project's gates and
worktree setup may be, for the Settings form and the server), `loop/verifier-rules.ts`,
`loop/sentinel-rules.ts` and `loop/reviewer-rules.ts` (the same for a role's rules: its modes,
keys, defaults and checks), the lineup editor, the landing page's figures
(`docs/images/data.json`) and what the suites share of `test-support/`. None runs
loop code.

### What the guard reads

`read-only.test.ts` finds every module under `dashboard/` and `api/` that is not
a test, developer tools and the site included, and reads each one's syntax tree
(`test-support/module-scan.ts`). A new module is covered on the day it is added.
Each rule is a closed list, with a reason per entry, that must match the modules
exactly: a use nobody listed fails, and so does an entry nobody uses.

| List | Says which modules may |
| --- | --- |
| `HARNESS` | import which harness module, and whether for its types only |
| `PROCESSES` | start a process: `node:child_process`, Bun's `spawn` and `$`, a worker, `bun:ffi`, a Playwright browser |
| `SIGNALS` | signal one: `process.kill`, or a child's own `.kill` |
| `WRITES` | write a file: any `node:fs` name not known to only read, `Bun.write`, `Bun.file`, SQLite |
| `UNREADABLE` | import a module whose name is worked out at run time, or hand `require` on |
| `PACKAGES` | take code from which package or builtin, by the part of the dashboard it is in |

A member of `Bun` the scan does not know to be harmless counts as starting and as
writing, and so does the global object handed on whole.

`SHIPS` follows the imports from the hosted function
(`api/index.ts`, `remote/handler.ts`) and from `route-table.ts`, and fails on an
adapter, the executor, harness code, or a module that starts, signals, writes or
imports a name worked out at run time. The bridge's modules are followed the same
way and take only `contracts.ts` and `route-table.ts` from outside `remote/`, and
nothing the page reaches from `ui/main.tsx` may import a Node or Bun builtin.

An import between two of the dashboard's own modules edits nothing here. When a
rule fails, the module is the finding: do not widen the list to pass.

### The modules

- `contracts.ts` — the dashboard's own typed view models, and nothing else.
- `adapter.ts` — **the only read-only code that names ralph commands, flags,
  environment variables or JSON shapes**, save the live pane's
  `iteration-output.ts`, which names only the iteration log and the redactor, the Fix panel's
  `doctor-adapter.ts`, which names only `plugins/plugin-doctor.ts` and its flags, and
  `records-adapter.ts`, which names only the files the feed and the history
  are read from (and writes only the feed's read mark), and
  `connectors-adapter.ts`, which names only `connectors/connectors.ts --json` (#159)
  and `connectors/store.ts test|save|remove <connector> --project <id>` (#160,
  the token on stdin). It invokes `loop-state status --json`
  once per configured root (with `RALPH_STATE_ROOT`), and per attributed loop
  worktree `observe --json` (with `RALPH_OBSERVER_ROOT`) and `usage/usage.py --json
  --no-record` (in the worktree, with `RALPH_PROJECT`, `RALPH_RUN_ID` and
  `RALPH_SESSION_ID`). That usage read, and the per-loop `timeline.ts --json`
  and `runner-failure.ts status --json` reads, are each kept per worktree while
  the files that CLI reads are unchanged (a stat stamp of the transcript and
  its subagents, the usage ledger and state, the `iter-*.events.jsonl`, the
  runner-failure ledger and `signals-*.jsonl`, plus the run and session), and
  rerun when one moves; a read that came back unknown is not kept (#118).
  The observer read is kept the same way (#125): its stamp is the loop's
  whole `loop-state` report from the same read (supervisor liveness, status,
  branch, run) plus a stat stamp of the files `observe.ts` reads, named one
  by one (`state.json`, the `iter-*.events.jsonl`, the runner-failure ledger
  and, from the claim lease file in git's common directory — or
  `.ralph-claim-leases.json` in a worktree outside git — only the leases of
  the loop's run, since every loop's heartbeat rewrites that file), and an
  entry expires after `PRESENCE_CACHE_TTL_MS` (30 s), since part of presence
  comes from the clock, the journal, the roster and the project config. A
  presence is never kept when the report or the presence itself says
  `supervisor: "unknown"`, nor when the observer read failed (null).
  Once per root it resolves the journal dir
  (`RALPH_JOURNAL_DIR`, else `project-config --json`) and reads the newest
  entries from the harness checkout's `origin/main` with `git ls-tree` and one
  `git cat-file --batch`; it never fetches. The journal and the learnings
  (`git show`, `git remote get-url`) are kept per root while what they were
  read from is unchanged (#639). The journal's stamp is the repository, the
  journal dir, the ref's name and a stat stamp of that ref's loose file and of
  `packed-refs` in the common git dir; the learnings' is the learnings path
  (or that the project opted out), the same two ref stamps for the harness's
  `origin/main` and, with a `journal.branch`, for the project's ref, plus a
  stat stamp of each of those repositories' git `config` (the remote URL). A
  null journal or null learnings is not kept, and nothing is kept when there
  is no git dir or neither ref file exists. A learnings answer with a file or
  a remote git did not give is kept at most `PRESENCE_CACHE_TTL_MS` (30 s),
  since git fails alike for an absent file and a failed read; a complete one
  has no time bound. It narrows and validates the JSON,
  and fails loudly via a contract/shape guard on drift. It reads the roster by
  running `project-config --json` against the project's root — the config the
  loops read it from — re-reading only when the file changes; a config that
  cannot be read is a `roster` contract error, never a guessed roster.
  Per root it also reads the lease store through `claim-lease status --json`
  (with `RALPH_STATE_ROOT`) and claim labels through one `gh issue list` run in
  the root checkout (`tracker.ts list` on a Linear or Jira project), resolving
  `<loop>-wip` to a loop name so nothing above it knows the label convention.
  That list is kept by `issue-list-cache.ts` (#117), so a warm read does not
  run it. It spawns nothing itself: every command above is a declared surface
  run through `cli-read.ts` over the injected executor.
- `runtime-reads.ts` — a project's last runtime read, kept for a few seconds
  (#1273): `read` reuses it, `readAfterChange` (the change stream's) waits out
  a read already on its way and reads afresh, and `forget` is what a write
  calls, so no read that began before it is served after it.
- `issue-list-cache.ts` — the open-issue list's cache: served for a TTL, then
  stale while one background read refreshes it, the last good list kept
  through an outage (`failing(key)` says so), and dropped by `invalidate()` on
  every operator write, or `invalidate(key)` for one root whose leases moved.
  Pure: no process, no timer, an injected clock.
- `control-adapter.ts` — the write-side sibling. It writes one command file,
  atomically, into the loop's `.ralph/control/inbox/` (the format is
  `../control-inbox.ts`'s; the directory ignores itself so it is never
  committed), and names no plugin — the controls work with no plugin
  enabled. It reads the loop's durable identity from `.ralph/logs/state.json`,
  and narrows `controls status --json`. For the recovery poll it runs
  `loop/controls.ts poll --only
  retry,abandon,release` under `flock -n` on `.ralph/logs/supervisor.lock`.
  It names ralph's control surface and no caller above it does. It
  re-exports the executor port from `executor.ts` (below), including
  `guarded(executor)`, the one place a rejected call becomes
  `{ status: null, stdout: "", stderr: <message> }`; the lifecycle adapter,
  the chat handback adapter, agents and reconcile run their invocations
  through it rather than each catching on its own. The adapter takes its own `Executor` in its config
  and runs its read-backs through `guarded` too, so it answers with operations
  — `readControlRecord`, `readControlStatus`, `recoveryPoll`, `recordInterrupt`
  — that never reject, and dispatch, the control view and Stop now carry no
  try/catch of their own. The reconcile adapter likewise takes its own
  `Executor` in its config and answers with operations — `push`,
  `listMigrations`, `appliedAt` — that never reject, so the reconciler and the
  migration watchdog wrap none of those commands in a try/catch.
- `executor.ts` — the `Executor` port (`Invocation` in, `ExecResult` out),
  `guarded(executor)`, the one place a rejected call becomes
  `{ status: null, stdout: "", stderr: <message> }`, and
  `createProcessExecutor`, the one module that spawns for the adapters. It
  imports no adapter, so any of them can import it by value.
- `cli-read.ts` — the CLI read module: a read declared as a `CliSurface` (a
  command or a ralph script, its argv, its narrow) is run over an injected
  executor, parsed, narrowed and degraded by a named policy — `loud` (every
  failure throws), `unavailable` (a CLI that could not run degrades, drift
  throws) or `any` — with one TTL + in-flight cache on an injected clock. Every
  read of the runtime adapter goes through it (#608, #609), and so do the Jav
  read (`loud`) and the intake page's two reads (`any`, 30 s TTL) (#610), each naming its
  policy: loop state and the project config are `loud`; the frontier and the
  per-worktree and per-source reads (observe, claims, usage, timeline, runner
  failures, the journal) `unavailable`; the PR-status chips, the Following view
  and the learnings files `any`.
  Its `createHarness` asks one harness command and never throws:
  `harness.at(place).ask(surface, { args, input })` answers `{ ok: true, value, status }`
  or `{ ok: false, why, status }`, where a null `status` means the command never
  finished. The place gives the working folder and `RALPH_STATE_ROOT` (or, as
  `folder`, the working folder alone), `RALPH_PROJECT`, `RALPH_PROJECT_ID` and
  `RALPH_JOURNAL_HOME`; the surface declares the script, its
  argv, its time limit, whether it answers in JSON or text, its narrow, the variables it must not inherit
  (`without`), those it is given (`env`) and whether a non-zero exit may still carry an answer
  (`answersOnFailure`). `why` is the last error line that starts
  with the script's own name, with or without its folder (with the lines under it when it ends in a colon),
  else the last line that says something, stack
  traces left out. The ticket tab, Open in and the project's sleep use it
  (#1270), and so do filing a learning, a project's repositories, Automations and
  the Claude accounts (#1271), and Connectors, the plugin doctor and Evals
  (#1272); the composition builds one for the harness checkout
  and one for the checkout the pages read from.
- `dispatch.ts` — a **pure layer over the control adapter** (which owns the executor): address the
  command to the loop's observed run, refuse a replaced run rather than
  redirect it, deliver, and read the recorded outcome back. It reimplements no
  idempotency or ownership logic; the loop's own `loop/controls.ts poll` decides
  and records what happened, at the next iteration boundary — or, for `retry`,
  `abandon` and `release` to a loop whose supervisor is dead, at once, in a
  poll dispatch runs for it (one at a time per loop). The
  recording-executor unit tests and the real-poller integration tests
  (`dispatch-channel.test.ts`, with no plugin enabled) are its
  primary seam.
- `control-status-cache.ts` — the control records the health reads and the
  control views ask for, one cache for the server. `controls status --json` is
  a process per loop that prints one small file, so its answer is kept while
  that file (`.ralph/logs/controls.json`, or the older `orca-controls.json`),
  the checkout and the CLI's own code are unchanged by a stat stamp taken
  before the read; a loop whose record moved is read again at once. An
  unreadable answer is never kept, nor one read within 2 s of the file's last
  change, and every answer expires after `CONTROL_STATUS_TTL_MS` (30 min).
  Dispatch and Stop now read the record uncached, through their own adapter. A
  new input of `controls status --json` must join the stamp:
  `control-status-cache.test.ts` pins the two it has.
- `per-loop-cache.ts` — the keep-while-the-stamp-is-unchanged rule that cache
  and the runtime adapter's per-loop reads share: concurrent callers share one
  read, and a refused, failed or expired one is dropped. Pure, with an injected
  clock.
- `aggregate.ts` — a **pure function** of the adapter's typed view models plus a
  `Clock`. This is the primary test seam and the only place selection logic
  lives: which worktree is the loop, whose run a usage report belongs to, and
  which journal entries are the loop's.
- `control-view.ts` — the **read-only control view**. It composes the durable
  loop state from the runtime snapshot (`loop-state status --json`) with the
  control record read through `control-adapter.ts`'s status read
  (`controls status --json`, anchored at the loop's worktree), and projects
  the hold, blocked reason, stop, recent recorded outcomes, pending approvals,
  deferrals, given-up commands and degraded window. It never builds a send, and
  an unreadable record degrades the channel rather than failing the response.
- `command-requests.ts` — every relayed command's body parser, the request
  helpers and error class, and the dispatch vocabulary. It imports only
  `contracts.ts`, so the remote Vercel function calls the same parsers as the
  local routes (and `vercel.json` rebuilds the function when it changes).
- `push-adapter.ts` and `push-group.ts` — the push devices (#871): the adapter
  names only `push/push.ts`, hands a device over on stdin and copies out the
  contract's fields, never the CLI's stderr; the group answers its two
  top-level routes. `push-adapter.test.ts` pins the parser's push hosts
  against `push/store.ts`, and the kinds of alert that the preview and the demo
  show (`push-kinds.ts`) against `push/kinds.ts`. `remote/push-relay.test.ts` takes a device from
  the hosted handler to the CLI and back.
- `control-group.ts` — the write endpoint, `POST /api/control`'s handler in
  the route registry (#356); the dispatcher owns the path, the method and the
  405. The handler validates the request (loop, action, `issue`'s type, the
  server-enforced confirmation for stop, abandon and release), resolves the
  loop to its checkout, calls `dispatch`, and answers the result, or a
  refusal as `{ error, message }`. Without controls configured the row is not
  served. It is also the home of `targetFor`, `ControlTarget` and
  `ControlsFactory`, which the lifecycle, doctor, chat and records routes
  resolve a loop through. No control logic and no CLI names.
- `dashboard-group.ts` — the dashboard read and its projections in the route
  registry (#354): `/api/dashboard`, and `/api/loops`, `/api/ownership`,
  `/api/frontier` and `/api/loops/<loop>` projected from that same read; a
  loop the panel projection does not find is the loop's 404.
- `control-view-group.ts` — the loops' control views in the route registry
  (#354): `/api/controls` from one runtime read, and
  `/api/loops/<loop>/control`, a 404 for a name outside the roster.
- `usage-group.ts` — `/api/usage` in the route registry (#354): the project's
  own spend, with the account's plan and the machine's UsageBar reading
  merged beside it when configured. Without `usage` the row is not served.
- `stream-group.ts` — `/api/stream` in the route registry (#354): hands the
  project hub's streamed response over as it is, or a 503
  `StreamUnavailable` when the hub cannot be made. Without a stream the row
  is not served.
- `output-group.ts` — `/api/loops/<loop>/output` in the route registry
  (#354): follows the loop's checkout's iteration log, or emits one `reset`
  when no checkout is attributed to it. Without an output follower the row
  is not served.
- `chat.ts` — the unblocker chat's server half: `resolveSession` (pure over an
  injected IO: it reads a loop's own logs and nothing else) and
  `ChatSessions`, which runs the turns, pipes them through the live pane's
  redactor, and appends the transcript. It reaches no ralph module; the two
  processes it runs are `claude` and that redactor. `ASK_MODE`/`modeArgs`
  are the Ask-mode rails. A Create with agent chat (#167) is `startCreate`
  and `runCreateTurn`: `CHAT_COMMAND.create`, `createArgs`, `createSettings`
  (`ORCHESTRATOR_SETTINGS` plus the `createDenies` tripwires, and
  `createSandboxSettings`, the boundary, with `CREATE_UNSANDBOXED`'s one
  clone- and branch-pinned `connector-push.sh` outside it) and `createEnv` under `sandboxEnv`.
- `chat-seed.ts` — the first turn's evidence preamble: pure text in, text out.
  It reads nothing and redacts nothing; `chat.ts` does both.
- `chat-connector-seed.ts` — the Create with agent chat's first turn (#167):
  per Slot, the interface a Custom connector implements, its contract tests,
  an example to copy and ADR 0001, and the ask to open a PR. Pure; its Slot
  ids are a copy of `connectors/catalog.ts`'s, kept equal by its test.
- `connector-chat-adapter.ts` — what a Create with agent chat needs outside
  the dashboard, through the executor: a `git clone --shared --no-checkout`
  of the harness checkout (under `~/.local/share/ralph/connector-worktrees/`,
  which a `mkdir -p` makes on the first chat),
  `git checkout --no-track -b connector/<slug>-<id>` from the harness's
  `origin/main`, `origin` set to the harness's own remote, and
  `bun install --frozen-lockfile`; no name-guard hook (it would run outside
  the sandbox); and the lineup's default orchestrator from
  `models/models.ts --json`.
- `connector-push.sh` — the one command a Create with agent turn runs
  outside its sandbox: fetches the chat's `connector/<slug>-<id>` branch from
  its clone into a fresh bare repo, pushes it to the harness's GitHub origin
  and opens the PR, never running git in the clone or reading its git dir
  as a repository (`connector-push.test.ts` drives it against a hostile one).
- `chat-handback.ts` — Unblock & resume's sequence over the lifecycle module
  and `chat-handback-adapter.ts`, which is the one module naming its `gh`
  writes, the journal publisher and the draft it writes for it.
- `chat-group.ts` — the chat's eight routes as registry handlers (#365,
  #366): its parsers, Fix checks, Stop & fix and the handback, and
  `evidenceOf` — the block record, ticket and journal off the dashboard
  snapshot the page is drawn from. Unknown project, loop and chat id are each
  refused by the mechanism that already owns them. The handback ends in a
  start, so its row is marked `needsReadyProject`.
- `server.ts` — a thin HTTP adapter: parse the request, call the aggregation,
  the control view or the control route, serialize. No projection logic, no
  subprocess. Its `main()` only reads the environment, builds the shell and
  the real dependencies, serves, and schedules the reconcile pass.
- `compose.ts` — `composeServer(deps)`, the server's wiring (#624): every
  adapter, the per-project scopes, and the guarded reconcile,
  migration-watchdog and harness-watchdog passes. Its deps are the config, the registry, the shell,
  one Executor factory keyed by timeout, the RalphAdapter, project sleep and
  learnings-filing factories (deps of their own so the design preview can
  answer them from canned state, #302), and the factories that run no executor (records, chat runner, redactor, follower,
  usage, lineup handler, interrupt); every other adapter is built inside it
  from its real factory over that Executor factory (#626). It reads no
  environment and names no Bun API, so `compose.test.ts` and
  `server-handler.test.ts` drive it in-process under Node. The design preview
  composes it too, over a canned project read, an in-memory sleep per
  project, a canned learnings filer and an executor that answers only
  onboarding's set-up probes (#625, #302).
- `usage.ts` — reported cost and plan usage, tailed read-only from each loop's
  `.ralph/logs` (`iter-*.events.jsonl` and `usage-ledger.tsv`). Nothing is
  priced here: a cost is a reported one or it is absent.
  `usage-worker.ts` keeps file scanning, parsing, and aggregation off the HTTP
  event loop. A persistent worker retains incremental tails, reads in 64 KiB
  chunks, and shares each in-flight report across concurrent requests. Reports
  recompute time windows on each poll. Worker failures fail the request and a
  later poll starts a fresh worker; idle workers do not keep the process alive.
  `accountPlan` folds every project's newest reading into the account's plan.
- `health.ts` — the health read for the projects the page is not showing: a
  pure fold (`projectHealth`) over the adapter's local read (`readLocal`:
  loop state and the roster, no `gh`) and each roster checkout's control
  record, and the 30-second `cachedRead` that bounds how often it runs. No
  subprocess or file of its own; `health.test.ts` covers the fold and the
  cache, `server-handler.test.ts` the route over a two-project scratch machine.
- `build.ts` + `ui/` — the shell. `ui/` is a small React app styled with
  Tailwind v4 and [shadcn](https://ui.shadcn.com) components (`ui/components/ui`,
  managed by `components.json` at the repo root, in shadcn's default
  `radix-vega` style: rounded, sentence case, the neutral palette).
  `build.ts` bundles it with
  Vite (config in `vite-config.ts`: React and Tailwind plugins, the `@/`
  alias) once at server start and keeps the artifacts in memory; nothing
  is checked in or written to disk. The server does this in a process of its
  own (`shell-build.ts`, below). Assets are emitted at the top level with
  content-hashed names and absolute links, so a nested deep link resolves
  them and the server can cache them as immutable. The exceptions are the
  files of `app-install.ts` (the manifest, the icons, the head tags that link
  them, and the service worker, compiled from `app-worker/`; see "The installed app"): their names are fixed, so each `Asset` says
  whether it is immutable and these are sent `no-cache`. `app-icons/` holds the
  PNGs and `render.ts`, which draws them. The build puts the
  process's `NODE_ENV` back afterwards, since the loops the dashboard starts
  inherit it. The UI reads `contracts.ts` types only; the
  write routes' answers and the control view are mirrored there as wire types,
  and each route checks what it serializes against them with `satisfies`.
- `shell-build.ts` + `shell-build-child.ts` — how the server gets that shell.
  Vite and its bundler never give their memory back, so a server that builds
  in its own process holds about 500 MB more for as long as it runs.
  `buildShellApart` starts `shell-build-child.ts`, which builds the shell, writes
  it to its stdout behind a SHA-256 of the whole answer, and exits; no file is
  written. An answer that is cut short or changed does not match its digest and is
  not used. The dashboard comes up without the child too: when it cannot start,
  fails, is killed, gives a bad answer or hangs, the server logs `the process
  that builds the page … building it in the server instead` and builds as it did
  before, with the memory that costs until the next restart. A child is given
  up when it uses no CPU for 8 seconds, when it has used 20 seconds of CPU and
  is still busy after 20 seconds (a build takes 5 to 9 of CPU), or when it is
  not done after 60 seconds. A slow host alone is not a reason,
  since a second build would only take longer. The child ends when its stdin does, which is when the server
  ends, however it was stopped. The preview, the static builds and the demo
  build in their own process: they rebuild on a change, or exit when done.
- `iteration-output.ts` — the loop page's **Raw log** row: follows a
  worktree's newest iteration log and pipes whole lines through the
  harness's redactor, the one process it runs (without `--done`, so it writes
  nothing). `read-only.test.ts` pins that surface. In the page,
  `ui/output-stream.ts` holds the stream: a dropped connection is left to the
  browser's own retry, and an answer that is not a stream (a 404, 500 or 502),
  which the browser never retries, is opened again after a backoff
  (`ui/reopen-backoff.ts`, 5 seconds doubling to 60, shared with
  `ui/live-stream.ts`). After either, a pane with no lines says the log
  could not be read until a stream opens; lines already received stay. Where
  there is no stream at all (the demo) it says so and does not retry.
- `preview.ts` — `bun run dashboard:preview` serves the real shell over canned
  loops on its own port, rebuilding on `ui/` changes (`RALPH_PREVIEW_WATCH=0`
  turns that off, as `dashboard:dev` does); `/states` renders every
  loop-header state and the [pieces of the phone pages](#phone-pieces). It never touches a loop. Its loops are a canned
  `RuntimeSnapshot`, rebuilt per read. The preview is an adapter of the route
  registry: every row has one decision in a mapping the compiler checks
  complete (`preview-decisions.ts`), so a new row fails to compile until the
  preview decides it (#302). A decision is one of three:
  - **canned**: a handler over the in-memory world, typed by its row, so a
    body of another shape fails to compile. The project list and health, the
    host settings, setup, controls, usage, a loop's control, checkout and
    output, the change stream, the lifecycle commands, the Settings proposal,
    the doctor, and the chat rows from `preview-chat.ts` (canned turns in
    memory; a summary containing `dirty` is refused at the worktree step).
  - **composed**: forwarded to `composeServer(previewServerDeps())`, the real
    handler and `aggregateDashboard` over the canned snapshot, with every
    other factory a stub that refuses and an executor that refuses every call
    (#625), so the preview cannot draw a state the aggregate would not derive.
    The loop reads (`/api/dashboard`, its `/api/loops` overview, a loop's
    panel, `/api/ownership`, `/api/frontier`), the records routes (a loop's
    history and the notifications), project sleep over an in-memory sleep
    per project, and filing a learning over a
    canned filer that answers a made-up issue after about 600 ms, so the
    pending state shows and nothing is filed.
  - **not previewed**, with its reason: the
    `{ error: "not found" }` 404.

  The setup preview mode (`RALPH_PREVIEW_SETUP=1`), the lineup hand-off
  (`isLineupPath`, answered unscoped by the lineup editor), the shell pages,
  the build version route and the assets are answered before the registry.
  Its canned commands change the
  in-memory loops the next read derives from, and nudge the router's
  change-stream hub, since no file moves: `/api/stream` is served from the
  same composed snapshot, so Approve reaches the sidebar in about a second.
  It serves two canned projects under the same `/p/:project/` and
  `/api/p/:project/` paths the shell uses: `preview`, where `/` lands, and
  `widgets`, one running coder `wido`, so a project switch can be tried in a
  browser (#728). Decisions are per row, not per project: each project
  answers from its own world. Its command routes parse bodies with the
  `command-requests.ts` parsers the route table names (the host settings'
  among them), so a malformed body gets production's 400 and
  `ConfirmationRequired` answers. `preview.test.ts` drives its router
  (`createPreviewRouter`) in-process and walks the route table and the
  router's `decisions`, with no hand lists: every row is decided, every
  not-previewed row has a reason, every answered GET row answers JSON and
  every not-previewed one the 404 or the lineup hand-off.
  `preview-compose.test.ts` composes the preview's deps in-process and pins
  that `/api/dashboard` is a well-formed `Dashboard` with every canned loop and
  derived state, that controls reach the next read, and that the reads never
  call the executor. `chat-ui.e2e.test.ts` drives the chat panel against it in a headless
  chromium (`playwright-core`, the browser from Playwright's cache; skipped
  when there is none), including a 375 px viewport, and pins that a still Agents
  page runs no face animation. `cold-load.e2e.test.ts`
  opens `/` against it with each read delayed and pins that a cold load reads
  each polled URL once before its poll (#68).
- `preview-decisions.ts` — the shape of the preview's decisions: `COMPOSED`,
  `notPreviewed(reason)`, the `PreviewDecisions` type that requires a key for
  every `RouteId`, `decisionKind`, and `previewWorld`, which turns the
  decisions into the `RouteWorld` the dispatcher reads (a composed row is a
  handler that forwards, a not-previewed one a refusal with the 404). It imports only
  `route-table.ts`.
- `dev.ts` — `bun run dashboard:dev` serves `ui/` from source under Vite's
  dev server, with hot module replacement, so a UI edit shows up in place
  without a rebuild or a reload. React Fast Refresh keeps a component's state
  only when every export of the edited module is a component; editing a file
  that also exports helpers or hooks (`router.tsx`, `shell-parts.tsx`) falls
  back to a full page reload. Every `/api` request is proxied: by default to
  a design preview it starts itself (on `RALPH_PREVIEW_HOST`:`RALPH_PREVIEW_PORT`,
  default `127.0.0.1` and a free port, with `RALPH_PREVIEW_WATCH=0`, since HMR
  does the preview's rebuilding) and stops when it exits; with `--target http://127.0.0.1:8791`, to the local server
  already running, for live data, and nothing is spawned. It listens on
  `RALPH_DASHBOARD_DEV_HOST`:`RALPH_DASHBOARD_DEV_PORT` (default
  `127.0.0.1:8794`, beside the remote preview's 8793; a busy port fails
  rather than moving, and port `0` picks a free one the printed line names).
  It forwards `/api` and the paths below it, never a module whose name only
  starts with it (`ui/api.ts`), which a plain prefix sent to the target.
  The proxy is transparent: the browser's `Host`, `Origin` and
  `Sec-Fetch-Site` reach the target unchanged, so the server's `UnknownHost`
  and `CrossOrigin` refusals still judge the page's own request, and streams
  (`/api/stream`, a loop's output, the chat long-poll) are neither buffered
  nor timed out. CORS is off, so only the page's own origin reads `/api`:
  Vite's default would grant any localhost page, which the local server
  alone never does. Vite answers the same names the local server does beside
  loopback: any `*.ts.net` and those in `RALPH_DASHBOARD_HOSTS`. To reach it
  over Tailscale, map the dev port with `tailscale serve` as for the local
  server.
- `remote/preview.ts` — `bun run dashboard:remote-preview` serves the same
  shell flagged remote (`<meta name="ralph-remote">`) through the real remote
  handler, over an in-memory store (PGlite) holding the design preview's loops
  as the collector pushed them, with a stand-in bridge that applies queued
  commands. `remote-ui.e2e.test.ts` drives it in chromium: each bridge banner
  state, the stale snapshot stamp, the control lock, a relayed command's
  queued answer, and the local-only affordances. It also drives the installed
  app behind the preview's sign-in gate, which is off until a hook turns it on:
  `curl -d '{"on":true}' <preview>/__remote-preview/login`. `app-worker.e2e.test.ts`
  drives it too, through the hooks that answer a redirect and change the
  build id, and so does `push-alerts.e2e.test.ts` (#872), which takes a device
  through the relay and pushes to its worker.
- `demo/` — the demo (#99): the real, unforked shell over a seeded,
  simulated factory that runs entirely in the browser, with no server.
  It is what the loops photograph for a pull request that changes a screen:
  `review/ui-shots.ts` serves `demo/serve.ts` at both commits, as the
  `screenshots` block of `.ralph/config.json` says, and the routes are
  `kitchen-sink`'s (`/p/kitchen-sink/notifications`).
  `world.ts` is the simulation: its seed and elapsed simulated time, replayed
  into raw facts in the live CLIs' shapes, for ten projects — four run by the
  crew engine `crew.ts`, one `CrewSpec` each (one or more coders sharing one
  open backlog, and whichever of pr-medic, ci-doctor, triager, sentinel and
  verifier the spec names), with their raw ci-doctor stores, notification
  feeds, sentinel stores and verifier watches: the fleet at scale in
  `fleet.ts` (#102) — `storefront` (GitHub, five coders, ~150 open issues),
  which leads the rail so a first visit lands on a factory at work, `pocket`
  (Linear) and `ledger-api` (Jira) — and `acme-shop` (#101) with one coder
  and the whole crew. In the browser these four open on two weeks of history
  (`CREW_WARM_MS`, passed by `boot.ts` as the router's `warmMs`): the engine
  replays them from that much earlier, so merges, CI days, triage units and
  verifier watches are there at the first read, at each spec's calmer
  `redRates`; a world made without `warmMs` (every test's) starts empty at
  the engine's default rates, which show each path within minutes. A spec
  also names its `specTitles` (six of every eight user issues are written
  under a spec, so the backlog's By spec view is a tree with shipped,
  in-flight and ready tickets), its `standingPulls` (a bot's and a person's
  open PRs, listed in the side panel after the coders' own, each with a
  diffstat) and its `strays` (checkouts no loop owns, on the Reconciliation
  page); a project with a ci-doctor reads the medians its iterations waited
  on CI and on the queue. Every project reads its learnings
  (`demo/learnings.ts`: its own file, dated beside the request, then the
  harness's). Then `tiny-cli` with one coder,
  then `legacy-portal` (#103), the bad day the operator practises the
  loop controls on (main red, rex held at a decision gate, rosa failed
  holding its ticket, remy working beside a stale lease): `bad-day.ts` is its
  engine, replaying the day with the operator's command log applied, and
  `bad-day-facts.ts` turns the replay into raw facts, each loop's raw
  History (from the replayed log) and its checkout. Then three laid out
  beside the clock rather than simulated, each stamp the request's instant
  less a fixed age: `kitchen-sink` (`demo/showcase.ts`), the gallery that
  holds every state the page can draw — a loop of every role and in every
  status (each phase, paused, held at a decision gate, failed with a runner
  failure and a retry schedule, completed, interrupted, stale, orphaned,
  unreadable, never started), every control record, a backlog with every
  bucket, tree state, park condition and block kind, a PR in every state, two
  more repositories (`demo/repositories.ts`: one shown from an earlier read, one
  unreadable, a PR number two of them share; every agent has a supervisor in two
  of them, one of which is down), a CI store with every case kind and state, reverts and a 14-day trend, a
  sentinel issue and a verifier watch in every state and mode, learnings, an
  alert of every kind the harness pages delivered every way, a History from
  every source and the dirty, unpushed and unreadable checkouts
  (`showcase.test.ts` pins each against the contract's own lists, so a state
  added to a list fails there until the showcase shows it). Three of its tickets
  (4102, 4094, 4099) and four of its pull requests (7102, 7103, 7107, 7099) open in
  full, with description, comments, checks, timeline and patch
  (`demo/full-reads.ts`, #1014; its test holds them to the backlog's title, state,
  branch and size), but for the review comments and the timeline of 7107, which
  could not be read;
  any other number is refused with its reason — and, in
  `demo/quiet.ts`, `night-batch`, the crew engine's world frozen at the
  moment its operator put it to sleep (loops parked and holding their
  tickets, the rail's moon), and `status-page`, waiting on its setup PR with
  checks still running. After them comes
  `new-docs` (#104, `demo/onboarding.ts`), a project not set up yet: it runs no
  loops and reads `needs-setup`, its health the live not-set-up answer,
  until its setup, and from then on the crew engine runs it from a small
  `CrewSpec`, simulated from the setup time; a project the operator adds
  joins the rail after it the same way. The world's edit log (add, start and
  remove agent, add project, setup, rename and remove a push device) is replayed like the commands: an added
  coder is pending until Start, then joins its project's shared backlog on a
  random stream of its own, and a removed one drops the ticket it held back
  on the ready set, the history before the edit unchanged. The crew
  engine caps the lists a long visit would grow (finished watches, sentinel
  rows, a CI case's evidence, each loop's notifications, the frontier's
  merged PRs), so a poll of the busy project stays small, and a read
  scoped to one project replays only that project. `sim.ts` holds
  what the simulations share (seeded streams, jitter, the loop and control
  builders). `router.ts` is a registry adapter: it matches a request to its
  route-table row and calls that row's handler from `DEMO_DECISIONS` (below)
  with a `DemoContext`, and its only route outside the registry is the demo's
  clock (and Reset). The handlers answer the shell's `/api` reads, every view
  derived by the live dashboard's own pure functions (`aggregateDashboard`,
  the route table's projections, `composeControlViews`,
  `readProjectHealth`, `foldCiHealth` over the raw ci-doctor store (the
  pure fold lives in `ci-health-fold.ts` so the browser can import it;
  `ci-health.ts` keeps the disk read and re-exports it),
  `notificationFeed` and `mergeFeeds` over each loop's raw feed,
  `historyView`, and the Sentinel panel shaped as the live `sentinelPanel`
  answers it, built in `demo/world-reads.ts` since the live one needs a filesystem).
  `demo/controls.ts` (`DEMO_CONTROL_WRITES`) answers the five loop-control routes (`/api/control`, `/api/start`,
  `/api/restart`, `/api/stop-now`, `/api/resume-work`) and
  `GET /api/loops/<loop>/checkout`: a control body is judged by the live
  parser, and on `legacy-portal` it joins the command log at the current
  simulated instant and is answered from the replay in the route's own
  result shape; on any other project it is answered `refused`, saying
  controls act on legacy-portal, and recorded nowhere. `demo/edits.ts`
  (`DEMO_EDITS`) answers the roster and onboarding writes (#104): Add agent (`POST /api/agents`,
  then its pending card, preflight and `POST /api/agents/start`) and Delete
  agent on a crew project or one set up in the demo (coders only; `tiny-cli`
  and `legacy-portal` keep their crews), Add project with what its dialog
  reads (sources, GitHub repos, a folder picker that picks nothing), and the
  setup form with its tracker and secrets connectors: each write joins the
  edit log, and what the live flow does through a PR (the roster PR, the
  setup PR) reads as merged at once. Mark read (`POST
  /api/notifications/read`, #105) is answered on every project: the body is
  judged by the live parser, a loop off the roster is `404 UnknownLoop`, and
  the mark joins the edit log in simulated time (by the alert's age in a project
  whose ages are fixed, #1077), so it covers the same alerts at every read and
  both notification feeds show them read; a mark behind
  the standing one keeps it, as live. A loop keeps one mark entry, moved
  forward in its slot, and a re-save of a project's lineup replaces its newest
  saved view when the file reads the same, so neither fills the log. The chat panel (#105, `demo/chat.ts`)
  is answered on every project: start (`POST /api/chat`, a fresh chat with
  no session, ids `demo-1`, `demo-2`, …), view, events (long-polled: a read
  with nothing new waits for a turn, an abort or 25 s), turn and close. A
  turn first "looks around" as a live one would — a `Bash` call reading the
  loop's state and a `Read` of its log, both answered from the same facts —
  so the sheet's work log has calls to show; its result carries a few
  seconds' `duration_ms`. It is answered at once with canned lines that name the project and what
  the loop is doing at that instant (its ticket and phase, or idle, blocked
  or stopped) and answer "why / stuck", "next" or "what / status", else a
  generic line. Chats live in memory per page, as live chats end with a
  dashboard restart; Fix, Stop & fix and Unblock & resume stay refused.
  The lineup editor (#105) is answered on every project: `GET /api/lineup`,
  `POST /api/lineup/preview` and `POST /api/lineup/save` return the live
  `LineupRead`, `LineupPreview` and `LineupSave` over the demo's own
  `models.json` (`DEMO_MODELS_JSON` in `demo/lineup-routes.ts`, whose
  `DEMO_LINEUP_ROUTES` answer them: a complete coder
  `default` on Claude and no project blocks). The loop's role is the
  roster's, so a triager reads the triager's stages; a loop off the roster
  is a 404. A candidate is judged as the live preview judges it, the project
  view merged into the file and then validated and resolved, by
  `demo/lineup.ts` and `demo/lineup-rules.ts`, browser-safe ports of
  `models.ts`'s validator and resolver, `lineup-editor.ts`'s project view and
  merge and `lineup/contracts.ts`'s `lineupIssues`, which `demo/lineup.test.ts`
  pins to the live ones over a corpus of configs. A valid save joins the edit
  log as the project's view (the newest per project is what it reads, and
  the crew ignores it); a refused one is the live `400 LineupInvalid` and
  nothing is kept. The catalogue and the edit route stay
  refused, so the editor takes typed model ids.
  Triage is not a write: live, the triage panel only reads and an untriaged
  issue is labelled on the tracker, so the demo has no route to answer; its
  triager turns untriaged issues into ready tickets by itself. The choice
  between a live triage write and dropping that story is the operator's, and
  #150 (ready for a person) holds it.
  The world's reads (the dashboard and its derived views, the controls, a
  loop's control, checkout, history and alerts, the roster, setup and
  panels, projects and their health, Add project's sources, automations) are
  handlers typed by their rows in `demo/world-reads.ts`. The writes, the
  lineup editor and the chat (`demo/chat.ts`'s `DEMO_CHAT_ROUTES`) are
  handlers too: they reach the simulated store through the context's
  `DemoLog` (re-read it, append a command or an edit, the world at an
  instant), which keeps the store itself the router's, and the chats through
  the context's per-router `chat`.
  The pages no simulation drives are answered by `demo/pages.ts`'s
  `DEMO_PAGE_READS`, handlers typed by their rows, from fixed facts beside
  the clock, built from a `DemoPageContext` (`demo/page-context.ts`: the
  project's id, repository,
  tracker and roster, and the request's instant): usage, the model updates
  and Jav (`demo/models-pages.ts`); settings, the
  prompts, suggestions, the latest gate run, the worktrees-folder check,
  labels, the Add agent guide and progress, the verifier's and sentinel's
  rules and the Claude accounts (`demo/settings-pages.ts`); every evals
  screen, a relayed patch included (`demo/evals-pages.ts`); the intake board
  at `/p/<project>/intake`, its metrics and a session that needs no login
  (`demo/intake-pages.ts`); and the full reads of a few tickets and pull
  requests, on `kitchen-sink` alone (`demo/full-reads.ts`). The Connectors page is laid out the same way
  (`demo/connectors.ts`, from the project's tracker and roster). On each, `kitchen-sink` shows
  every state and the other projects a smaller set that differs from one to
  the next, an empty page among them. One POST that only reads is
  answered as well: `POST /api/doctor` answers a
  diagnosis (`demo/doctor.ts`: three plugins on `kitchen-sink`, none
  elsewhere). The Automations page reads a fixed fortnight of automations
  and runs in every status. The push devices (`demo/push.ts`) can be renamed,
  removed, tested and given other alerts in the visitor's copy; registering one is refused, since
  no host is there to keep it. Every other write on those pages, and every other route,
  is refused with `501 NotInDemo`, whose `message` is that row's own reason,
  the sentence the visitor reads. `demo/decisions.ts`'s `DEMO_DECISIONS`
  gives every route-table row one decision: a refusal with the visitor's
  reason, or a handler typed by the row (`demo/world-reads.ts`,
  `demo/pages.ts`, `demo/controls.ts`, `demo/edits.ts`,
  `demo/lineup-routes.ts`, `demo/push.ts` and `demo/chat.ts`, each a map that `satisfies
  DemoHandlers`, called with a `DemoContext` the router fills); there is no
  third decision, so the router keeps no set of rows and no switch on a
  method and path of its own (#311). A row
  missing from it fails to compile, and the router reads it to dispatch,
  answer or refuse; `demo/refusals.ts` is the refused rows' reasons read
  off it as a table keyed `"<METHOD> <path>"`. `index.html` loads
  `boot.ts` before `../ui/main.tsx`: the boot wraps `window.fetch` so same-origin `/api/…`
  goes to one router, replaces `EventSource` with one that is closed at once
  and says the stream is unavailable (the remote dashboard's answer), so the
  shell polls and the loop page's Raw log shows it unconnected, and adds
  a banner fixed at the bottom ("Demo — a simulated factory; nothing here is
  real.") with a **Speed** select (1x to 60x, default 10x) and a
  **Pause**/**Resume** button, which read and change the world's clock through
  `/api/demo/clock` (`GET`, or `POST {speed?, paused?}`; speed a whole number
  from 1 to 60, anything else a `400 InvalidClock`), and whose **Reset demo**
  posts `/api/demo/reset` and reloads `/`. A change re-anchors the clock at
  its instant, so the time already lived stays put and a paused world does
  not move. The world's origin is kept in `localStorage`
  `software-factory.demo`, with its clock (once changed) and the operator's
  commands and edits beside it (500 of each at most, since every
  read replays them: past that a write is refused until **Reset demo**; a
  malformed entry is dropped; every request reads the store again, so tabs share one
  world and a reset in one shows in the others); blocked storage, an origin in
  the future or one older than a day starts a fresh world with no commands,
  since every read replays from the origin, and so does **Reset demo**, which
  also puts the clock back to 10x, running. A sped-up world stops at ten
  simulated days and reads as paused, keeping its changes, until a reset.
  `bun run dashboard:demo` (`demo/serve.ts`) serves it under Vite with HMR on
  `RALPH_DEMO_HOST`:`RALPH_DEMO_PORT` (default `127.0.0.1:8795`; a busy port
  fails). `bun run demo:build [outDir]` (`demo/build.ts`) writes a static
  folder (default `dashboard/demo/dist/`, ignored) with `index.html` copied
  to `404.html`, so a static host opens deep links in the app. Serve it from
  a host's root: its asset links are absolute, as the shell's are. The build
  empties its folder first, so it refuses one that is neither empty nor an
  earlier demo build, and the demo's own folder or any folder holding it.
  The public copy is the Vercel project `fresnel-demo`
  (<https://fresnel-demo.vercel.app>): build into a folder, add a `vercel.json`
  that rewrites every path to `/index.html`, and `vercel deploy --prod` from it.
  `world.test.ts` pins the simulation through the
  aggregate, `router.test.ts` drives the router with an injected clock and
  store, `router-controls.test.ts` POSTs every loop control to
  `legacy-portal` as the page does and reads the effect back through the GET
  views and History (and across a reload), `router-onboarding.test.ts`
  adds, starts and removes agents and adds and sets up projects through the
  router, `router-chat.test.ts` starts, talks to and closes chats on two
  projects, `router-notifications.test.ts` marks alerts read and reads
  both feeds back (and across a reload), `router-lineup.test.ts` reads, previews, saves and resets a
  lineup, `parity.test.ts` walks that mapping (each refusal answers `501` with its
  reason, each answered read a JSON success), each `*-pages.test.ts`
  pins its page's coverage, determinism and per-project variety,
  `browser-safe.test.ts` walks the router's imports and fails on any Node or
  Bun module or any file outside `dashboard/` but one rule leaf
  (`loop/sentinel-rules.ts`, #1268), `serve.test.ts` covers the
  server's port and shell links, and `build.test.ts` builds the folder
  through `bun` and checks its document, links and bundle.
  `click-through.e2e.test.ts` (#106), with `click-through-walk.e2e.test.ts` for
  every other project, builds that folder, serves it and walks
  headless Chromium over every page of every project, every loop page, the
  intake, `/factory` and `/settings`: it fails on any `/api` call the demo
  left unanswered (recorded inside the page, since the boot answers `/api`
  without the network), a page error, or a drawn error state (the States
  gallery and `kitchen-sink` draw theirs on purpose), and checks the banner,
  every project in the rail, a page changing at 60x and Reset demo. It walks
  the projects two at a time, each in a browser context of its own. The
  lineup editor's catalogue and model updates (`/api/lineup/catalog`,
  `/api/lineup/updates`) are answered from the demo's own model ids
  (`demo/models-pages.ts`). `tools/docs-sync.ts` reminds an interactive
  session that changed `route-table.ts`, `routes.ts`, `ui/route-tree.ts` or
  a page (`ui/*.tsx`) without touching `demo/`, so the demo cannot drift
  from the live dashboard unnoticed.
- `ui/remote.tsx`, `ui/remote-model.ts` — what only the remote page shows
  (spec #165 §8): the bridge banner under the header, polled from
  `/api/bridge`, and the strip with **Sign in** that takes its place once the
  session has ended (#860), which pages without a banner, the intake among them,
  draw too; "Updated" from `x-ralph-snapshot-at`, stale past 60 s;
  "Unavailable" with the time its data is from when `x-ralph-snapshot-problem`
  says the machine can no longer read the key; the loop controls and Mark read
  off while the bridge says so, with its `why` on hover; a `202 { relay }`
  answer followed through `/api/commands/:id` to the machine's own answer (only by `ui/command.tsx`, for a route the route
  table marks relayed). `isRemote()` (`ui/api.ts`) is false on the local
  shell, so none of it renders or runs there. The "Local dashboard only" note
  is `ui/command.tsx`'s `LocalOnlyNote`, below.
- `ui/session-model.ts`, `ui/session.ts` — whether the hosted page is still
  signed in (#860). Its reads, version wait and commands go out through
  `pageFetch`, with `redirect: "manual"`. No route answers those with a redirect,
  so an `opaqueredirect` means signed out, and from then on a request is refused
  in the page, unsent. A new `fetch` of a route the hosted function serves uses
  `pageFetch` too. There is no gate on the local dashboard or on the open intake
  deployment. The service worker takes no part: it handles navigations only.
- `ui/route-tree.ts`, `ui/router.tsx` — the shell's routes, on TanStack Router
  (spec #723, #728, #735, #736), with the URLs the hand-written router had.
  `route-tree.ts` builds the code-based tree: `/p/$project/` is the Agents
  page, `/p/$project/loops/$name` the loop page, each overview page
  (notifications, usage, backlog, learnings, ownership, reconciliation,
  labels), settings and states has its own route, all typed, so a router
  `Link` to a missing route fails the typecheck. An unknown page of a project
  matches the project's splat, which draws Agents. `/factory` is the All
  projects floor; `/p/$project/factory` redirects there. `/p/$project/intake`
  is a child of the root, not of the project, so it draws without the project
  chrome. `/` and any other unscoped address draw the landing, which moves into
  the project used last. `screenOf` turns the committed leaf match into the
  page the chrome titles and highlights, so the header never runs ahead of the
  body. `App` is a gate that calls no read: the intake route draws alone, and
  on the open intake deployment every other address is "not found". Adding a
  page touches three lists — the tree, `SHELL_PAGES` in `routes.ts` and the
  `vercel.json` rewrites — and `ui/route-consistency.test.ts` fails until they
  agree. `trailingSlash: "preserve"` keeps `/p/x` and `/p/x/` as typed. The
  pages are injected so `route-tree.test.ts` builds the real tree in node;
  `router.tsx` passes the real ones and registers the router's type. The
  project chrome is keyed by project id, so a switch rebuilds the screen, and
  the loop page's body by loop name, so no pending command, answer or log line
  of one loop shows on another's page (`ui/loop-page-key.test.ts` pins it).
- `ui/screen-title.ts` — the pages' titles for the header, and every screen's
  browser title; `App` alone sets `document.title` (`ui/screen-title.test.ts` pins it).
- `ui/panel-link.tsx` — a ticket or PR number that opens in the side panel,
  or the full-screen sheet, with the right-click menu; `PanelOpenerContext` is
  provided by the project shell.
- `ui/repositories.ts` — the project's repositories, set from the snapshot, and
  what a pull request's link, tab and row say of the one it is in.
- `ui/panel-address.ts` — the `?ticket=` and `?pull=` (with `&repo=`) of an address, read and
  written; `usePanelAddress` in `ui/app.tsx` ties it to the router's history.
- `ui/in-app-link.tsx` — an anchor the router follows in place, for the
  floor's links, whose hrefs are strings its models build.
- `ui/link-card.tsx` — a card that opens a page wherever it is clicked and may
  still hold buttons and links (#617). It is a `LinkCard` around one link on
  the card's name, which spreads `CARD_LINK`; nothing between the two may be a
  containing block (`relative`, a container query), or the link stretches over
  that instead of the card.
- `ui/screen-project.ts` — the project on screen, which `api()`, `page()`, the
  reads and `send()` scope to. `DashboardApp` (in `ui/app.tsx`) records it as
  it renders, so during a navigation, when the address bar has already moved,
  a command still goes to the project the operator is looking at; the floor
  and the intake surface record none.
- `ui/query-reads.ts`, `ui/reads.ts`, `ui/use-reads.ts` — how the shell reads
  (spec #602). `reads.ts` declares each GET the shell polls as a named read
  (URL and interval). `query-reads.ts` keeps one entry per URL, so two panels
  on one URL share a request. It reschedules only after a read settles, keeps
  the last data on an error, and `refresh` re-reads right after a control
  action without a skeleton. It is tested with a fake fetch and
  clock. `use-reads.ts` binds the page's reads to React (`useDashboard`,
  `useLoopControl`, `useUsage`, …), on the Query layer below since #734. A
  layer also reports whether a URL's read is in flight (`inFlight`), telling
  listeners when a read starts as well as when it settles; `useReadBusy`
  carries it, opt-in so other readers do not re-render at every poll's start,
  and the labels page's Refresh button is disabled from it. The dashboard overview (`useDashboard`, the factory floor and the
  change stream's refresh of it) goes through TanStack Query since #727, the
  first step of spec #722: `ui/query-reads.ts` kept the old store's rules and
  shape with a `QueryClient` as its cache, so a project's snapshot stays
  cached for 60 seconds after its last reader leaves. Hovering or focusing
  any in-app link preloads the page it opens (#739): router links through
  `defaultPreload: "intent"`, and a `LinkCard` and the plain anchors (`InAppLink`, the shell's
  `Link`, the rail's project tiles, their page menus and All projects, the
  usage page's loop links) through `usePreloadHref`, both running the target
  route's loader, which reads the page's data through the Query layer; its
  keep-alive decides whether a read actually happens. Since #733 every other
  polled read (projects, health, setup, sleep, bridge, usage, Sentinel panel,
  notifications, history, agents, labels and intake) goes through it too, and
  the labels busy flag is read from it. Since #734 the one-shot reads, the
  loop controls and the busy flags of the lineup catalogue and GitHub repo
  list go through it too, and the change stream drives the Query layer
  alone; a returning one-shot reader opens on loading rather than the cache,
  so a form never seeds its draft from stale data. Since #68 a returning
  polling reader on data younger than its interval (the route's prefetch a
  moment ago, or a panel remounted by the redirect from `/`) does not read
  again: it waits out the rest of the interval, so a cold load reads each URL
  once. A `refresh` for a URL nobody reads marks its data stale instead, so
  the next reader still reads at once. `cold-load.e2e.test.ts` pins it in
  chromium against the preview, with latency injected. #738 deleted the
  hand-written read store (`ui/read-store.ts`) the page had used since #603,
  so the Query layer is the only one. The notification and history panels,
  the intake page, the agents page and the labels page read through these named reads too, so a
  failed refresh keeps their last data on screen; none polls on its own.
  The notification, history and usage panels, and the loop page for its
  controls, also draw a line above that data
  (`ui/read-note.tsx`, worded by `ui/read-note-model.ts`) with the reason and
  the last good read's time (the push time when the answer carries
  `x-ralph-snapshot-problem`: the machine can no longer read it), and so do
  the side panel's PR tab (above its tabs), its patch and the ticket tab; when
  a new filter or page of the overview's
  notifications fails, it says that instead, over the last answer.
  The five Evals screens (Runs, Test set, Suggestions, Inbox, Proposals) draw
  the same line, and `ui/evals-screen-model.ts` decides what each shows: a
  first read that failed, or a view that came back with a `problem`, shows its
  reason, and the "nothing yet" sentence is only for an answer with no rows
  and no part it lists as unread.
  The factory floor reads every project's overview as `floorRead` (15 s,
  through `useDashboards`, one Query-layer entry per project), on the same
  URL as `useDashboard`, so the current project costs one request per tick
  and polls at the shell's 5 s while the shell is mounted. Beside it the
  floor reads every project's full frontier (`floorFrontierRead`, 15 s,
  through `useFloorFrontiers`, on the backlog page's `/api/frontier` URL),
  since its cells draw the tree and the PRs the overview leaves out (#67).
  A project whose read fails keeps what the page last held. One that never
  answered says `Could not be read` with the server's reason, on its card, on
  its Matrix row and in the banner, instead of `Reading…` (#638), and a view
  says "no agents on any project" only once every project was read.
  `ui/floor-reads-model.ts` decides each project's outcome and these words.
  The loop page reads its panel (`loopPanelRead`, `/api/loops/<loop>`) for
  the full recent activity, and the CI and Learnings pages the full body
  (`fullDashboardRead`, `/api/dashboard`), each only while on screen. The lineup
  (and its harness catalog, `?refresh=1` on Refresh), verifier, Jav, agent
  guide, setup defaults and GitHub repo list are one-shot reads
  (`intervalMs: null`): read on mount, again only on `reload()`, which the
  views call after a save. Their POSTs go through the command module below.
  The store's `refresh(url)` and `livePoll(url, ms)` are the seam the change
  stream drives (#724), and the one the TanStack Query migration (#722,
  #727, #733, #734) must keep. `ui/live-stream.ts` (`useLiveStream`) opens `/api/stream` while
  the tab is visible; on the remote page it opens `ui/version-wait.ts`
  instead, a fetch long-poll of the hosted `/api/versions` that turns each
  key whose version moved into the same event (#731). Each event refreshes the reads its key names (#729):
  `dashboard` (the overview, and the full frontier, full dashboard and
  loop panel reads that project from the same snapshot), `controls` (the
  batched controls read), `control/<loop>`,
  `notifications` (the unread count, the project's feed and every loop's), `history/<loop>`,
  `agents`, and `_/health`, which the stream forwards from the other
  projects' hubs and which refreshes the switcher's health read. The per-loop
  keys follow the roster without reopening the stream (`setReads`). While the
  stream is open, `livePoll` slows each mapped read's poll to 60 seconds, as
  a fallback only. An error or `unavailable` restores each
  read's own interval, and the header's **Live** dot then reads **Polling**,
  the reason in its tooltip.
  A stream the browser gave up on is reopened with a backoff, and a reopen
  refreshes once for the changes it missed.
  A hidden tab polls nothing (#725): the store takes the page's visibility
  (`document.visibilityState`), arms no poll timer while hidden, and the
  stream is closed then too, so a forgotten tab spawns no adapter reads all
  night. Showing the tab re-reads every polling read at once, keeping its
  data on screen; the stream reopened on show does not refresh again. The
  first read of a new subscription and an explicit refresh still go while
  hidden. One-shot reads are not re-read on show, so a form built from one
  does not reload under the operator. Nothing polls either while the hosted
  session has ended (#860); when it is back, every polling read goes again, and
  any one-shot that was refused.
- `ui/unread-alerts.ts` — how `useUnreadAlerts` reads the number in a phone's
  bar: its own small read, the feeds where the server has none, and the last
  number while neither answers.
- `ui/loop-control.ts` — how `useLoopControl` reads (#615): every loop card
  picks its loop's row from the project's one `/api/controls` read, so N cards
  cost one request a tick. A 404 there (an older server), or a 503 before it
  ever answered (a remote whose bridge has not pushed `controls`), switches the
  project to the per-loop route for the rest of the session.
- `ui/chat.tsx` — the **Talk** button on halted or stopped loop cards, the
  **Ask** row in a loop's Controls sheet on a phone (#1012), and the button on
  the backlog's stuck-ticket rows, on a phone in their sheet (targeting the loop whose `<loop>-blocked`
  label the ticket wears), and the chat's state (`useTalk`). Its `ChatSheet`
  loads `ui/chat-sheet.tsx` on demand, the first time a sheet opens (#119).
- `ui/use-keyboard.ts` — where a phone's keyboard is, so a sheet's foot stands
  above it: the detail sheet, the Models sheet and the chat.
- `ui/chat-sheet.tsx` — the chat sheet: source header (on a phone two lines, a
  tap on the source showing the rest, with Stop & fix under it), Stop & fix, the
  transcript in a centred reading column (each answer under the loop's own
  creature and name, its tool calls folded into a work log that says what
  they did — "Ran 2 commands, read a file" — a live "Working for 12s" while
  it runs, and a footer with its time, duration, cost and Copy), the
  composer (one prompt card holding the message, the Ask/Fix toggle and the
  send button; Enter sends, Shift+Enter is a new line — on a touch screen
  Enter is a new line and the button sends — and it stays typeable while the
  agent answers, a held send saying why), and Unblock & resume's draft → edit →
  confirm. Its prompt card and message parts are `ui/components/ai-elements/`
  (`prompt-input.tsx`, `message.tsx`, `conversation.tsx`), shaped after
  shadcn's chat components and T3 Code's composer.
  A separate chunk, since its Markdown rendering is a few hundred KB the
  page does not need until a chat opens; only `ui/chat.tsx` imports it.
  Its rules are `ui/chat-model.ts`'s, tested without a browser.
- `ui/lazy.tsx` — `lazyNamed` and `lazyDialog`, which load a module's
  exported component on demand as its own chunk (#119): settings, evals, the
  lineup editor, setup, agents, add-project, the states gallery and the intake
  are fetched the first time they render, behind a placeholder, so the first
  load carries only the overview and loop pages. `lazyDialog` waits for the
  dialog's first open. A static import of one of those modules from the shell
  pulls it back into the entry; `remote/vercel-config.test.ts` builds the
  shell and fails if one does. A chunk that will not load (its hashed name
  gone after a redeploy under an open tab) reloads the page once, then shows
  a Reload notice in place instead of taking the route down; the rule is
  `ui/lazy-model.ts`'s.
- `ui/loading.tsx`, `ui/split-loading.tsx` — what a page draws while a read
  is out. Every page draws what it knows without data at once (its intro,
  headings, card titles, table headers, buttons, disabled until the read
  lands) and a placeholder only in the slots a read fills, so it opens at its
  own shape rather than as one grey block. A page never shows an empty state
  or a zero before its read answers. `loading.tsx` holds the shared shapes
  (`SkeletonRows`, `SkeletonTable` with the real column headings,
  `SkeletonCard`, `SkeletonStats`, `SkeletonFields`), each inside a
  `role="status"` that names the wait to a screen reader. `split-loading.tsx`
  holds the shapes of the split screens (the Add agent row, the lineup
  editor), outside their chunks, so drawing one does not pull its screen into
  the first load.
- `ui/overview-view-model.ts` — what a page drawn from the loops read shows
  without data (#614): where the setup stands when the project is not ready,
  else the failure when the first read failed, else the placeholder. Data on hand
  always wins, also through a failed poll. The agents, backlog, ownership and
  reconciliation pages, the loop page and the sidebar's Loops group use it, so
  none of them loads for ever. A loop page whose own panel fails its first
  read (other than a 404) keeps the overview's rows under an alert.
- `ui/controls.tsx` — the loop controls (start, restart, pause, stop, Stop
  now, Resume work, gates, claims), their notices and the loop header, kept
  out of the shell `ui/app.tsx`. The shell imports `Controls` and `LoopHeader` from it, and the `/states` gallery
  renders `LoopHeader` from it without importing the shell.
- `ui/control-model.ts` — which loop controls apply (`controlsFor`) and where
  each action is posted (`requestFor`), plus the controls' transient state as a
  pure reducer (`controlsReducer` over `ControlsState`: what is armed, pending
  and last answered, and whether that answer was seen). Kept out of `ui/controls.tsx` so the rules and the
  transitions are tested without a browser; the `/states` gallery seeds
  `LoopHeader` with a `Partial<ControlsState>`.
- `ui/agent-actions-model.ts` — what a loop's menu holds and in which order
  (`menuOf`): the card's right click, a phone row's long press and "More" in a
  phone's agent sheet are all drawn from it (#997).
- `ui/loop-bar-model.ts`, `ui/loop-bar.tsx` — the action bar of a loop's page on
  a phone and its Controls sheet (#1010): the action that leads and the sheet's
  rows, both taken from that same menu but for Models and Ask, and the one line for the last command's
  answer. `ui/controls.tsx` sends the commands and asks first.
  `ui/menu-glyph.tsx` has the icons both draw.
- `ui/loop-sections-model.ts`, `ui/loop-sections-phone.tsx`,
  `ui/loop-records-phone.tsx`, `ui/loop-cost-phone.tsx`, `ui/doctor-phone.tsx` —
  the opened sections of a loop's page on a phone (#1011): what they say (where
  the live reading differs from the record, a plugin's line, a model's fields);
  Issues, Activity, Repositories and Run; Runs and Control history; Cost; and
  Plugins. The phone's Raw log is `PhoneOutput` in `ui/output.tsx`.
- `ui/command-model.ts`, `ui/command.tsx` — how the page writes (spec #607).
  Every POST and DELETE the page sends is declared once by method and path;
  whether it relays, is local-only on the remote page or is addressed at the
  top level (`/api/projects`, `/api/projects/remove`,
  `/api/projects/pick-folder`) is read off `route-table.ts`, never written per
  route. `sendCommand` never throws: it answers `Result<T, CommandError>`,
  `{ kind, message, status, problems?, path?, retryAfterSeconds? }` (the last
  off a refusal's `retry-after` header), minting `Network`, `Malformed`,
  `LocalOnly`, `SignedOut` and `Aborted`, and following a `202 { relay }` only on a relayed
  route. `command.tsx` binds it to the window (`send`, `useCommand` with the
  lock and one send's pending and queued state) and renders a failure as
  `Kind: message` in `CommandNotice`; a page that is not an operator's console
  says it without the kind (`plainNotice`: the learnings filing receipt) or in
  its own words (the intake login's Spanish, from `intake-model.ts`).
  `AnswerLine` draws an answer in a line that a screen reader announces; never
  put it inside another status region or an `Alert`, which would announce it
  twice. `dashboard/command-answer-guard.test.ts` fails when a `CommandNotice`
  is drawn where nothing announces it, or an `AnswerLine` sits inside another
  status region or `Alert` in the same file. A caller that keeps its old line on
  screen while it sends passes `answer`, so the same words twice are announced
  twice. The loop controls, the Agents panel and
  Mark read go through it, as do the settings editors (Lineup preview and
  save, Jav save, the verifier proposal, the plugin doctor), onboarding
  (Setup validate and submit, the tracker connector's test and save, Add
  project's folder pick and add, whose register-local hint reads the
  refusal's `path`), the chat sheet's writes and intake login and logout,
  which are `open` routes the remote page sends as is. Add project and Setup
  are locked on the remote page by the route's availability, not by
  `isRemote()`. `LocalOnlyNote` takes the route of the write it stands beside
  and says "Local dashboard only" exactly where that route's availability is
  local-only (Add project, setup, Add/Delete agent, Create checkout, Remove
  project, the lineup and Jav saves, the verifier proposal).
  The few plain GETs outside the read layer (the chat's polls, the controls'
  checkout read, the agent preflight) decode their answer with
  `decodeAnswer`. `dashboard/command-guard.test.ts` pins the monopoly: it
  parses each UI source with the TypeScript compiler and fails when one
  outside the command module sets a `method` other than GET or HEAD, calls `isRemote()` beyond its pinned per-file allowlist (page shell and
  read-side only), or decodes an `{ error, message }` body itself. The
  parity test against the bridge's `RELAY_ROUTES` sits in `read-only.test.ts`,
  because the UI's tsconfig carries no node types for the bridge module.
- `ui/form-draft-session.ts`, `ui/form-draft.ts` — the life of a form's
  draft (#328). The session owns it whole: the seed from the first read, the
  rebase rule (a new read replaces an untouched or just-saved draft, even
  after a failed re-read in between, and an
  edited draft keeps its edits and takes only the always-follow field, the
  kill switch; a read that brings the same value back leaves the draft as
  typed, since a form's compare may not see every keystroke), the dirty count, the problems, the save, the settle of its
  answer into the one notice or refusal the form shows, and the refresh of
  the reads a save makes stale. A form supplies only its fields: how a form
  is built from the read, compared, checked, turned into a body, and how its
  answer is read and settled; checking and the body also get the newest
  read. A form may bring three rules of its own (#332): `rebase` (in place
  of the built-in rule, on every read after the first), `afterSave` (on a
  landed save, against the newest read rather than the one at Send, in
  place of waiting for the next read), and `keepsOutcome` (the notice stays
  through edits, a reset and a cancelled send until `dismiss()`). A form may
  also bring a `kept` draft (#333): asked once, by the seeding read, and used
  in place of the read's form only when the form it was edited over equals
  that read's; otherwise it is dropped. `save()` resolves to whether the save
  landed. The
  always-follow field is optional. The session is given the send (the command
  module's, which never throws), the refresh and the clock, so it is pure and
  node-tested in `form-draft-session.test.ts`; `ui/form-draft.ts` binds it to
  the command hook and the read hooks and holds no rule of its own. Today the
  reviewer (#328), sentinel and verifier (#329) rules forms, the host time
  zone form (#331), the difficulty routing form (#330, `javFields`) and the
  project setup form (#334, `setupFields`) run on it, each through its form
  model's `*Fields`, and so does the lineup editor
  (#333), whose `kept` draft comes from `ui/lineup-drafts.ts` (edits kept
  across visits to the sheet), whose `rebase` (`ui/lineup-form-model.ts`)
  takes a newer read's value for every top-level block the draft did not
  edit, so a save never undoes another writer's change to a block it did not
  touch, and whose preview reads its answer through the session's
  `settleAnswer` only. The setup form's
  config check is not a save: it uses only the session's settle step
  (`settleCheck`); a landed submit keeps the draft it sent (`afterSave`),
  since the defaults read never reflects the config the PR carries. The
  sentinel and verifier sheets show the connect panel instead of the form when
  the project has no rules block, and report no unsaved changes while they do.
  A form with no always-follow field (the time zone, and the routing, whose
  switch is saved with the draft) omits `follows`, so an edited draft keeps
  every field through a read.
  Moving a form onto it changes two things on purpose: an empty or unreadable
  answer is a refusal carrying the command module's `EMPTY_ANSWER`, and the
  reads refresh after every sent save, landed or not. The project settings
  form runs on it too (#332), handing in its per-key rebase and after-save
  rules (`settingsFields` in `ui/settings-form-model.ts`); a refused or
  cancelled proposal now re-reads the settings too.
  Writes with no draft settle through the same step (#336): `settleResult`
  turns a command result into nothing (a cancelled request), a refusal (the
  command error, or `EMPTY_ANSWER` for an empty or unreadable answer) or the
  answer, and `settleWrite` re-reads what the write makes stale first,
  whatever the answer; `settleAnswer` sits on `settleResult`. The project
  sleep toggle and dialog, the Claude accounts rows, the loop controls (a
  cancelled send is a `cancelled` event that keeps the last answer), the
  Agents page's actions (`saidOf` in `ui/agent-setup.tsx`), the doctor, the feed's
  mark-read, filing a learning, and the settings page's gate run and stop,
  worktrees folder, worktree cleanup and restarts all use it, and keep their
  own checks on a real answer. A cancelled request shows nothing on any of
  them.
  `settleCommand` is the settle step for a one-off command outside a draft
  (#335): cancelled, refused (an empty answer as `EMPTY_ANSWER`) or answered,
  built on `settleResult` but keeping a cancel's error. The Add connector modal, the
  per-connector forms (`ui/connector-forms.tsx`) and the connect panel settle
  every test, save, setup PR and disconnect through it and keep their own
  field state; a setup PR that fails after the token was stored still says so
  (`setupNotOpened` in `ui/add-connector-model.ts`). A cancel shows nothing,
  except on a step that follows one which landed (a setup PR after a stored
  token, a disconnect's removal after its PR): there it reads as that step's
  failure, so the notice still says what landed.
  The Claude accounts rows save on each pick and keep no draft: a new read
  replaces the pick during render, never in an effect of their own (#337).
  **A new form** supplies its `FormFields` from its form model
  (`<name>Fields` in `ui/<name>-model.ts`): `fromView`, `changedCount`,
  `problems`, `body` and `notSaved` (the last three also get the newest read
  as `view`), `answer` (null when the answer lacks a field it needs, which
  settles as `EMPTY_ANSWER`) and `settle` (whether the save landed and its
  notice); and, only when it needs them, `follows`, `rebase`, `afterSave`,
  `keepsOutcome` and `kept`. The view binds them in one line with
  `useFormDraft(fields, read, command, refresh)` and writes no seeding
  effect, result type or settle step. Its tests go in that model's
  `ui/<name>-model.test.ts`, in node, driving `createFormDraftSession` with
  an injected send and clock as `form-draft-session.test.ts` does; the
  session's own rules are tested there and nowhere else.
  `form-draft-guard.test.ts` pins it statically (#337), parsing every UI
  source as the command guard does: outside `ui/command-model.ts`,
  `ui/command.tsx` and `ui/form-draft-session.ts` it fails on a
  `.kind === "Aborted"` check (or `case "Aborted":`), on hand-written
  empty-answer wording in a string, template or JSX text, and on any use of
  `EMPTY_ANSWER`, each proven by a fixture.
- `card-link-guard.test.ts` — pins that no control sits inside a link (#617):
  it fails on any `ui/**/*.tsx` link with a button or another link among its
  descendants, and on a loop card inside a live region (`aria-live`, or the
  role `alert`, `log` or `status`) of `ui/app.tsx`. Use
  `LinkCard` from `ui/link-card.tsx`, which keeps the controls beside the
  link. A control drawn by another component inside the link is not seen.
- `field-error-guard.test.ts` — pins that a field marked invalid says why
  (#644): it fails on any `ui/**/*.tsx` element with `aria-invalid` and no
  `aria-describedby`. Give the error (or the hint it replaces) an id and name
  it there, as `UnitField` in `ui/rules-ui.tsx` does. Only a control inside
  the `Field` of `ui/evals-run-form.tsx` given a `problem` is exempt, since
  that `Field` is a `<label>` holding the error; an `aria-label` of the
  control's own replaces that text and ends the exemption. A field that never
  sets `aria-invalid` is not seen.
- `ui/shell-parts.tsx` — the small display helpers both the shell and the
  controls draw with (tones, the status and role badges, the observer's
  reading, ages), kept apart so `ui/controls.tsx` never imports `ui/app.tsx`
  back.
- `ui/sentinel-panel.tsx`, `ui/sentinel-model.ts` — the Sentinel panel on the
  agents page, over `GET /api/sentinel`: the issues grouped by state, what
  observe mode would have filed, and today's cap. Absent with no sentinel loop.
- `ui/reviewer-panel.tsx`, `ui/reviewer-model.ts` — the Reviewer panel on the
  agents page, over `GET /api/reviewer`: one row per pull request in the
  reviewer's store (head, state, attempts, what was posted or, in observe
  mode, would have been, and each reviewer's run), the mode, and today's
  reviews against `maxPerDay`. Absent with no reviewer loop.
- `ui/sentinel.tsx`, `ui/sentinel-form-model.ts` — the Sentinel sheet's rules
  form, over `/api/agents/sentinel`, local only. Its checks are the
  harness's own, from `loop/sentinel-rules.ts` (#1268), as the verifier's and
  the reviewer's are from theirs; `fieldProblems` says the same verdict per
  field in plain words (`ui/rule-problems.ts`), which the sheet shows under the field. The incident
  bar is a sensitivity preset (Balanced is the default), with the raw fields
  under Advanced. For the verifier, sentinel and reviewer alike,
  `role-rules-round-trip.test.ts` sends each of the harness's rules from a
  config through `parseAgentConfig` and the form to what a save would send, so
  a rule the dashboard forgets to copy fails by name.
- `ui/rules-save-model.ts` — what the Sentinel and Verifier sheets say about
  a save (its `SaveNotice` is the form draft session's notice for every form
  on it; `items` is the list only the routing sheet draws, a refused save's
  problems): the button and the note above it (Save rules, or Propose rules for a
  `configChanges: "pr"` project), and the notice after it ("Saved to main
  (abc1234). The sentinel picks it up on its next poll.", the PR link, or why
  a direct commit became a PR). It also words the kill switch (#789), the
  sensitivity presets' names, a Connect's answer, and the card line
  `Off: disabled in config`.
- `ui/project-header.tsx`, `ui/project-header-model.ts` — the project
  header's left half: the breadcrumb (`loggd ⇅ / Agents`), whose project opens
  a switcher listing the rail's tiles and keeping the page, and the health
  pills (healthy, attention, failing; zero counts hidden, wide screens only)
  that open the Agents page. The model's `loopHealth` is the one split the
  Agents page's summary counts too. The right half stays in `ui/app.tsx`: the
  stamp (locally a fresh read says **Live**, **Polling** in amber off the
  stream, or **Connecting…** before it opens, with the time in its tooltip; a
  stale read, and the remote page, spell out "Updated <time>", with
  "· polling" beside it off the stream; a failed read says "Unavailable" and
  why, with the time of the data it keeps), the
  sleep moon, the Agents menu and the side panel toggle.
- `ui/agents-menu.tsx`, `ui/agents-menu-model.ts` — the header's **Agents**
  icon button (sliders, labelled `Agents: …`), in place of separate Verifier,
  Sentinel and Routing buttons. Its corner dot is the worst state among the
  three; each row says its sheet's state before it opens (`on · observe`, `off`, `not set up`, `1 problem`), or why there is
  no sheet (`no loop`, `local only`). The verifier and sentinel rows read the
  rules-only routes, mounted only for a rostered role on the local dashboard.
- `ui/rules-ui.tsx` — what the three sheets share: the kill switch strip
  (Running/Off, one Turn off/Turn on button, and where it lands — it saves at
  once through the same POST as the rules, sending the base branch's rules
  with only `enabled` changed, so its commit reads `ralph: sentinel rules —
  enabled true → false`), the mode cards (every mode with what it does; the
  one that acts on production in red), the Relaxed/Balanced/Strict control,
  a number field with its unit, default and own problem, the result banner a
  save leaves at the top of the sheet, and the sheet that asks "Discard n
  unsaved changes?" before closing over edits.
- `ui/connect-panel.tsx`, `ui/connect-model.ts` — the Connect form a Verifier
  or Sentinel sheet shows while the base branch has no block for it: the
  production URL, deploy source and Sentry slugs, sent as one setup PR.
- `ui/agent-switch.tsx` — the `Off: disabled in config` line on a sentinel's
  or verifier's card (local only; it reads `/api/agents/sentinel?pending=skip`
  or `/api/agents/verifier?pending=skip`, the base branch's rules the gate
  re-reads, without the open-PR lookup (#65)). Off, the gate keeps polling and
  does nothing else until it is switched on again. `useSwitchedOff` gives the
  same line to the phone's rows (#996) and to its Following fold (#998).
- `ui/settings.tsx`, `ui/settings-model.ts`, `ui/settings-form-model.ts` —
  a project's Settings pages (`/p/<project>/settings/<section>`), its own
  module so each section is added here rather than in the app shell. One
  route serves every section, so the draft below survives moving between
  them; each page has a heading with a chip saying where its changes go (a
  PR to `.ralph`, this machine, or read only), and its groups are cards
  (`ui/form-section.tsx`). The Settings sidebar flags a section holding
  unsent changes (`ui/settings-changes.ts`). A group's longer explanation
  sits behind a `?` (`ui/help-tip.tsx`) so its blurb stays one line. The
  Factory's pages are `ui/factory-settings.tsx`.

  Every hover hint is one popover card (`ui/tip.tsx`): `Tip` for a sentence,
  `TipCard` (a mono eyebrow, a title, label and value rows, a footer) for
  anything with parts, as the pipeline's ticket chip draws it, and
  `DisabledTip` for a disabled control's reason (on a phone, a line of text above
  the control: a tooltip does not open to a thumb). A mark or caption that only
  explains takes `HelpTip` or `TapTooltip` (`ui/help-tip.tsx`) instead: a plain
  tooltip opens on hover and focus, so a finger never sees it, and these open on
  a tap too. A page's intro is longer than a tip and takes `PageProse`. A native `title` is kept
  only where it finishes truncated text.

  The config is edited in place, with no read-only copy beside a form:
  Project (display name, base branch, beside the read-only repository,
  owner and checkout), Gates (each gate's name and command, required CI
  checks and files that block startup, the two lists as chips,
  `ui/chip-input.tsx`) and Worktree setup (one two-line card per step: name,
  command, time limit, the dependency-install flag, reorder and remove) share
  one draft. A new snapshot carries the draft over key by key: a key left as
  it was follows the new snapshot, an edited one keeps the edit
  (`rebaseSettingsDraft`), so editing one key never sends another's old
  value back. A bar at the foot of the page counts the changes (each scalar,
  each gate or step added, removed or edited, each list entry), discards
  them, or opens a review of every key's old and new lines and sends them
  all as one config PR through `POST /api/settings/project` (#691, #692,
  #694); the answer (the PR link, a refusal) stays until dismissed. Changed
  and new rows are tinted. Gate and step names are kebab-cased as they are
  typed, and each problem shows on the field it is about, in plain words
  (`fieldProblems`) mapped from the server's own. For gates and worktree
  setup those come from `loop/gate-rules.ts`, the rules `project-config` itself
  checks with (#1267); for the display name and base branch `settings-form-model.ts`
  keeps a copy of `project-config`'s checks, held to it by
  `settings-form-parity.test.ts`. A new required check nothing has reported
  still warns when the PR opens. Every change applies once the PR merges
  and the loops restart.

  In a project of several repositories the page shows one repository's config at
  a time, chosen above it (`?repo=`, #928), and its merge rule. The choice waits while
  a draft is open, which belongs to the repository it was made in. The cap on open
  pull requests is under the project's name, with the gate's count (`ui/cap-model.ts`).

  A strip at the top follows each settings PR (`settingsPrs` on the
  overview): an open one applies after its merge, a merged one waits for the
  loops to restart. Restart sends the loop page's own `POST /api/restart` to
  each loop whose worktree is in use, one at a time, after a confirm that
  names them, and lists each answer (where that command is not offered, it is
  a link, Restart from Agents); Done, remembered by the browser, takes the
  PR off the strip (`ui/settings-suggestions-model.ts`); a merged one flags the
  Project band. On a phone (#1039) the strip is one row, amber only when a
  merged one waits, and a sheet with every PR and one Restart
  (`ui/settings-prs-phone.tsx`); a restart goes on, and keeps its answers, when
  the sheet closes. The save bar is one row in the dock
  (`ui/settings-save-phone.tsx`), whose count of problems leads to the first
  one, and the review is a sheet that holds Discard all, which asks first; a
  draft that cannot be sent opens it from a bin in the bar.
  What both widths draw of a proposal is in `ui/settings-save-parts.tsx`. On the local page the suggestions read
  (`GET /api/settings/suggestions`) offers, in a click, the gates
  `package.json` defines, the check names recent PRs reported, the usual
  files that block startup, and Add step presets (copy each untracked env
  file from the main checkout, the lockfile's install as the dependency
  install). A copy preset is offered while no draft step copies that file,
  whatever the step is called, and a name it would share with a step or
  another preset gets a suffix (`-2`). A file "Files that block startup"
  lists is never offered as a
  copy, a file a setup step copies is never offered as blocking, and a step
  that copies a listed file gets a warning on its command (copied in, it
  would stop every new loop from starting). The copy is read off the
  command's words (quotes, an unquoted `#` comment, redirections and their
  targets dropped, `./`, `$PWD/` and `${PWD}/` destinations), so the warning never holds the proposal: a copy
  can always be spelled another way.

  Run starts a saved gate (an edited or new row runs only once merged), and
  Run all every saved gate in order as one run; Stop ends either.
  The page polls `GET /api/settings/gates/run` every 2 s while a run is in
  flight; the running row shows a spinner and a timer, a gate a Run all will
  reach reads as queued, the others say which gate they wait for, and a
  failed run's output opens by itself, a stopped one's does not
  (`ui/gate-run-model.ts` words its states). The Worktrees band also holds the
  Agent worktrees folder (the registry's, not the config's): the folder in
  effect with a Default badge, Change to edit it, checked by the host as it
  is typed (`GET /api/settings/worktrees/check`) and saved at once through
  `POST /api/settings/worktrees`, saying how many worktrees stay in the old
  one; Reset to default clears it. Then a stacked bar of each setup step's share
  of the 150 s budget, and the worktree list; when a registration points at a
  folder that is gone, a warning above the list offers Clean up (#696), which
  prunes through `POST /api/settings/worktrees/cleanup` after a confirm click
  and shows what was pruned and skipped (`ui/worktree-cleanup-model.ts`); an
  address that ends in `#clean-up` opens the page on it. The
  Prompts band reads `GET /api/settings/prompts` (each named fragment as
  Markdown source, flagged when missing, and the rendered prompt of a role
  chosen by tab, on a phone by row; `ui/prompts-model.ts`). The Danger zone, framed in red
  (on a phone a button and its sheet, #1038), holds only Remove project, and
  stays whatever the settings could read.

  On the remote page the config edits relay (9B): Project, Gates and
  Worktree setup are edited in place and proposed as one PR through the
  machine, the review dialog saying "Queued: waiting for the machine to open
  the PR…" until it does. A banner says so once ("Remote. Config changes go to
  the machine as a PR…"). Run, the worktrees folder, cleanup and Remove
  project execute on the host: they are left out rather than drawn disabled,
  with a small lock ("Run is local only") where the action would be. While the
  machine is not taking commands the banner reads "Read only here" with the
  bridge's reason, and values show as text. On a phone the banner is one line
  that a tap opens (#1038).

### Agent dispatch: add, delete, and remove a project

- `agents-adapter.ts` — the agent sibling of `lifecycle-adapter.ts`: the only
  module that names `git worktree add`/`remove`, the roster commit's plumbing,
  `gh pr create`/`list`, `project-config`'s roster flags and the Orca worktree
  path. It writes a new worktree's `.ralph/loop-name` and its own scratch
  index, and nothing else; the roster rules stay `project-config`'s.
  Like the control adapter, it takes its own `Executor` in its config and
  runs everything through `guarded`, so it answers with operations —
  `readConfig({ at?, ref? })`, `editRoster`, `fetch`, `revParse`, `checkouts` and the rest
  — that never reject.
- `agents.ts` — the sequences over the adapter's operations: everything that can
  be checked (config, name, clash, liveness, the edited roster) is checked
  before the first change, so a refusal leaves nothing behind.
- `settings.ts` — the Settings overview over the adapter's reads: the
  config, the worktrees and one loop-state read, which carries both the
  supervisors' liveness and the Reconciliation page's own lists.
- `settings-prompts.ts` — the Settings Prompts section over the adapter's
  reads: the config's fragment paths, each file's text, and one
  `models/models.ts --render-prompt` per roster role, run concurrently.
- `gate-run.ts` — the Settings page's gate runner: one run per key (a
  project's checkout), spawned detached so a timeout kills the whole process
  group, with only the output's tail kept. The server holds one runner for
  every project, so a rebuilt project handler still refuses a second run.
- `agents-roster-group.ts` — the roster rows (`/api/agents*`, `/api/labels`,
  `/api/sentinel`) and `POST /api/projects/remove` as route registry
  handlers (#359): validate, call `agents.ts`, answer its typed result. A
  `ControlRouteError` becomes a refusal carrying its name and message.
  Without the agents adapter no roster row is served, nor is a new agent's
  start without a lifecycle or the removal without a registry.
  `agents-roster-group.test.ts` asks the composed `createHandler` for them.
- `settings-group.ts` — the Settings rows (`/api/settings*` and
  `GET /api/reviewer`) as route registry handlers (#360): validate, call
  `agents.ts`, `settings.ts`, the gate runner or the worktree cleanup, answer
  the typed result; a `ControlRouteError` becomes a refusal. Without the
  agents adapter no Settings row is served, nor are the gate rows without a
  gate runner or the worktrees folder rows without a registry.
  It also holds `AgentsFactory`, what `server.ts` is handed to build agent
  dispatch per request. `gate-run-routes.test.ts` and
  `settings-reads-routes.test.ts` ask the composed `createHandler` for them.
  `agents-http.test.ts` drives them and the roster rows over a real bare
  `origin` and a clone, with a `git` wrapper that records every argv and a
  fake `gh`.

### Lifecycle dispatch: start and restart-to-apply

- `lifecycle-adapter.ts` — the lifecycle sibling of `control-adapter.ts`. It
  runs `start.sh` in the loop's worktree (the configured root) with
  `RALPH_PROJECT` naming that root and no inherited run id. It also
  reads the supervisor's liveness from `loop-state status --json`, which
  matches the process by argv and cwd, and builds a read-only checkout report
  from `git status --porcelain`, the branch, and the claim leases held for the
  worktree. Like the control adapter, it takes its own `Executor` in its config
  and runs everything through `guarded`, so it answers with operations —
  `start(options)`, `supervisor()`, `loopState()`, `checkout()` — that never
  reject; the pure parsers (`parseStart`, `parseLoopState`, `parseSupervisor`,
  `parseCheckout`) stay exported for their unit tests.
- `lifecycle.ts` — `start` returns `start.sh`'s answer: `started`, the
  worktree lock's idempotent `already-running`, or `failed`.
  `restart-to-apply` sends a stop naming the observed run (default kind
  `blocked`) through `dispatch()`. It then waits until the record shows that
  stop `confirmed` **and** the liveness read shows the supervisor gone, and
  only then runs `start.sh`. It halts without starting when the stop is
  refused, recorded `unreachable`, still `pending` at the deadline, or pending
  on a supervisor that exited, and when liveness cannot be seen. If the
  supervisor is already gone, no stop is sent, but a leftover unconfirmed stop
  on the record halts the restart too, because a new supervisor would adopt
  it. Re-issuing with the same `id` replays the stop and resumes the wait.
  Restart never resets, checks out, cleans or stashes. A dirty or mid-ticket
  checkout is reported in `checkout`, and it never sends a process signal.

- `doctor-adapter.ts` and `doctor-group.ts` — the Fix panel: one invocation of
  the harness's `plugins/plugin-doctor.ts` for a loop's checkout, its answer narrowed
  (an unreadable one is a `problem`, never a failed page), and the registry
  handler that validates the request and answers it (#351). The adapter asks through
  `createHarness` and exposes one `run`, so a doctor that could not run is a
  failed view with a `problem`, not a 500. The plugin doctor holds each plugin's own
  verb allowlist; nothing on the page's side names one.

- `records-adapter.ts`, `records.ts` and `records-group.ts` — the
  notification feed and the audit history. The adapter reads the feed, the
  command inbox and its settled files, the Stop now audit and the doctor's
  record, bounded to their newest part, and writes one file, the read mark,
  into the control directory; it runs no process. `records.ts` is a pure
  projection of what it read (`records.test.ts`), and the group's registry
  handlers resolve a loop to its checkout and serialize (#355).
  `records-routes.test.ts` drives them through the server's handler over
  records written by the real `loop/push-notification.ts`,
  `loop/control-inbox.ts` and Stop now adapter.

#### The loop reconciler: restarting a loop whose supervisor died

`reconcile.ts` is the pass that notices a dead loop. `ralph-dashboard.service`
comes back by itself — `Restart=always` after an oomd kill, `WantedBy` plus
linger after a reboot — but the loops it was supervising do not, and on
2026-10-19 one oomd kill left every loop dead until an operator looked.
`main()` calls `schedule(…, { intervalMs })` once, over the composition's
reconcile, migration-watchdog and harness-watchdog passes (`compose.ts`): the pass
runs immediately, which is what covers both of those, and then every
`RALPH_DASHBOARD_RECONCILE_MS`.

- **It restarts only a death.** A pass takes ONE `loop-state status --json`
  read per project (`readLocal()`; one per repository in a project of several),
  decides every loop on its row of it, and reads a loop again only right before
  it starts it or raises its one capped alert, on the restart and the retry path
  alike, because the restarts before it take time. It goes ahead only when that
  second read gives the same decision over the same run; otherwise nothing is
  started or recorded, and the next pass decides again. A loop whose capped
  alert is already raised, or that waits for its retry gap, is not read again.
  It restarts when the
  record names no `stopReason` **and** the supervisor is `dead`. `completed`,
  `blocked`, `failed` and `interrupted` are endings the loop chose and stay
  stopped; liveness `unknown` is "could not tell", including the old-heartbeat
  case `classifyLoop` calls `stale`; a worktree with no record was never
  started here.
- **A signal is an ending, not a death.** A shutdown, a reboot or an
  operator's `kill <pid>` reaches `ralph.sh` as SIGTERM (Ctrl-C as SIGINT, a
  closed terminal as SIGHUP), and its trap (`loop/signal-stop.sh`) records a
  confirmed `interrupted` stop — "stopped by SIGTERM (a shutdown, a reboot or
  a kill)" — the way Stop now does, and Start or Resume work picks it up.
  The trap also records which signal it caught and that it recorded the stop
  itself (`stopReason.signal`, `stopReason.self: true`); Stop now's own record
  replaces it with `self: false`. Before the trap, on 2026-10-28, a shutdown
  came back at boot as every loop restarted, the ones meant to be off
  included. SIGKILL, an OOM kill and a power cut leave no ending, and stay
  restarted.
- **A shutdown is restarted at the next boot; a kill is not (#6, #284).** A
  dead loop whose ending is a self-recorded SIGTERM `interrupted` stopped
  *before* the host's current boot (`btime` in `/proc/stat`) was stopped by
  the shutdown, not by anyone, and is restarted through the same bounded path
  as a death, with the journal line `reconcile: <p>/<l> was stopped by the
  host shutdown before this boot — restarting`. This reverses #520's rule for
  shutdowns only: on 2026-11-22 it kept both coders down for ten hours after
  a reboot with a green PR waiting. The boot time alone cannot tell a
  shutdown from a manual `kill` the host later rebooted past, so the trap
  also asks systemd (`systemctl is-system-running`) and records the answer as
  `stopReason.hostStopping`: `true` when it said `stopping`, `false` when it
  said `running` or `degraded`, nothing otherwise (`maintenance` in a
  rescue, or no answer). A SIGTERM recorded with
  `hostStopping: false` was a kill and stays stopped across any later reboot.
  A record with no reading (a supervisor started before #284, a host without
  systemd, or systemd that could not answer) keeps the boot-time rule, so the
  first reboot after the change does not leave running loops down. These
  stay stopped, as before: Stop now (operator-recorded, and a stop still
  pending on the control record blocks any restart), a SIGTERM, SIGINT or
  SIGHUP recorded after the current boot (a manual `kill`), and every other
  ending. An `interrupted` record written before #6 (no `signal` or `self`),
  a boot time that cannot be read, or a stop time that will not parse also
  stays stopped, and the line that says so names why.
- **Through the Start button's own path.** `gatedStart` into `start()`, so a
  restart cannot step around the new-agent gate, the supervisor lock or
  `start.sh`'s duplicate prevention. A `prepareStart` refusal is an attempt
  like any other: recorded with its reason and counted.
- **Every attempt is recorded where the page already reads.**
  `loop/push-notification.ts push --kind loop-restarted`, with `RALPH_STATE_ROOT`,
  `RALPH_PROJECT_ID`, `RALPH_LOOP_NAME` and `RALPH_RUN_ID` (the DEAD run) set, and the attempt's
  timestamp in the occurrence key — the record dedupes on
  `<run>:<occurrence>`, and a loop that dies before writing a new `state.json`
  keeps its old run id. The records arrive in the notification feed as
  ordinary alerts, naming the project, the loop, the dead run, the reason
  (`supervisor <pid> gone, no stopReason`) and the outcome.
- **Bounded, from the records and not from memory.** At most
  `RALPH_DASHBOARD_RESTART_ATTEMPTS` attempts per loop per hour, counted back
  out of that loop's own `.ralph/logs/notifications.jsonl`: an in-memory
  counter would reset on every `Restart=always` cycle, which is the cycle the
  bound exists for. The process's own count is a *second* ceiling beside it,
  for the one case the records cannot cover — a push that could not be
  written leaves no attempt to count — and a feed that cannot be read at all
  leaves the loop alone rather than reading as zero attempts. While the bound
  holds, one `loop-restart-capped` alert is raised for that capped stretch —
  one per stretch, not one per pass.
  The attempts are not spaced across the hour, which has a cost worth knowing:
  three passes a minute apart spend the bound in three minutes, and the loop
  then stays down until the hour has slid past. That is #346's own rule; raise
  `RALPH_DASHBOARD_RESTART_ATTEMPTS`, or press Start, if a host needs more.
- **A loop it leaves down is said once.** A recorded loop whose dead
  supervisor has an ending (`is down and stays stopped: …`, a kill's
  `interrupted` included) or whose supervisor cannot be seen
  (`could not be seen, so it is left alone: …`, also when only the second read
  could not see it) is one journal line per run
  and reason, and so is a project whose read fails (`could not read <p>: …`,
  then `<p> is readable again`), in both the reconcile and the
  migration-watchdog walk. The memory is per process, so a restarted
  dashboard says each standing state once more. Before it (#765) the first
  two said nothing at all and the third said itself every minute.

**A loop that stopped itself on a transient fault is retried, on a spaced
schedule.** Only a `failed` stop whose last event is `secrets-env`, `no-sigil`,
`preflight-broken` (a preflight that could not run, which a supervisor before
#767 stopped on and today's waits out), or a `preflight-denied` whose recorded
failing checks are all `doppler-scope`;
every other ending stays stopped, including a `preflight-denied` naming a
local-config check or naming no checks at all. `secrets-env` is retried even
though a local Doppler scope problem raises it too: the bound turns that case
into seven retries and one alert rather than a loop down in silence. The gaps
are `RALPH_DASHBOARD_RETRY_SCHEDULE` (5, 15 and 45 minutes, then hourly; seven
attempts). Attempts are counted from the `loop-retried` records raised after
the loop last finished an iteration, so a loop that has worked since starts a
fresh schedule. The first gap runs from the stop that opened the stretch, each
later one from the previous `loop-retried` record. When the attempts are spent,
one `loop-retry-capped` alert is raised at high priority for that stretch and
the loop stays stopped. This path's records are its own kinds, so it never
spends the dead-supervisor path's attempts, nor that path its.

**With the reconciler on, stop a loop with the dashboard, not with a signal.**
A supervisor killed from a shell — a targeted `kill`, or the broad
`pkill -f 'ralph/ralph\.sh'` — leaves a record with no `stopReason`, which is
exactly a death, so the next pass starts it again within a minute. Stop now
and restart write the ending that keeps a loop stopped; a stop whose
confirmation never landed is left alone too, because a new supervisor would
adopt it and exit.

Switch it off with `RALPH_DASHBOARD_RECONCILE_MS=0` when a dashboard must not
start loops — a second instance beside the live one, or the suite's own HTTP
servers, whose fixture worktrees carry records with no `stopReason` and no
supervisor and would otherwise be read as dead loops.

`reconcile.test.ts` drives the pass over scratch worktrees with every process
faked but every decision real, and the schedule on an injected clock;
`end-to-end.test.ts` drives it over the real `start.sh` with a supervisor
killed with `kill -9`.

- `lifecycle.ts`'s `resumeWork` — start again over an interrupted run's work:
  refused over a live or unseen supervisor and over an unconfirmed stop, then
  `start.sh` with the resume flag, answering with the checkout report.
- `interrupt-adapter.ts` — the only module that may signal a loop: reads
  the pid file, runs the five checks against `/proc`, signals a process group,
  reads what is left of it, and appends the audit file. It imports only
  `node:fs`, `node:path` and the contracts.
- `interrupt.ts` — Stop now's sequence over the injected adapter: address it,
  check, record then signal, SIGTERM then SIGKILL, and have the loop record the
  interrupted stop. `interrupt.test.ts` asserts the order over a scripted
  target, `interrupt-adapter.test.ts` the checks and the signal against real
  processes, and `interrupt-channel.test.ts` the whole of it — with Resume work
  — against the real `start.sh`, `flock` and `loop/controls.ts`.
- `lifecycle-group.ts` — the start/restart/Stop now/Resume work endpoints and
  the checkout report, their handlers in the route registry (#357); the
  dispatcher owns the path, the method, the 405 and the loop segment's
  decoding. Each handler validates the request (loop, the server-enforced
  restart and Stop now confirmations), resolves the loop to its checkout,
  calls `start`, `restartToApply`, `stopNow`, `resumeWork` or `readCheckout`,
  and answers the result, or a refusal as `{ error, message }`. Without a
  lifecycle factory its rows are not served, nor is Stop now without an
  interrupt factory. It is also the home of `LifecycleFactory`,
  `InterruptFactory` and `GatedStart`. It names no command, flag or
  environment variable. The server sets Bun's idle timeout to its
  maximum (255s) as a safeguard for a restart's long wait.

`lifecycle.test.ts` asserts the ordering through the shared recording executor
(`recording-executor.ts`).
`lifecycle-routes.test.ts` pins the HTTP contract in-process, and
`lifecycle-http.test.ts` drives start and restart against the real Bun server
on an ephemeral loopback port.
`lifecycle-channel.test.ts` drives the real `start.sh` (with a fake
`nohup`/`ralph.sh`, as `start.test.ts` does), the real `loop/controls.ts` and
the real `loop/loop-state.ts`.

The roster is the project's `loops` in its `.ralph/config.json`, read through
`project-config --json`; a loop added there appears without a second edit.

- `onboarding-adapter.ts` — the one module naming the git and `gh` commands
  that add and set up a project, as a closed surface pinned by
  `read-only.test.ts`: nothing resets, cleans, stashes, deletes or
  force-pushes, and `gh` only lists, clones, views, reads the login, lists PRs
  and creates the setup PR.
- `onboarding.ts` — the sequences over the adapter's operations (the adapter
  owns the executor, behind `guarded()`): add local, add from GitHub, derive status, pre-fill, validate, submit.
- `onboarding-group.ts` — their rows as registry handlers (#306): adding a
  project, the folder picker, the repository list and the sources at the top
  level, and a project's setup read, submit, defaults, validation and its
  Tracker and Secrets connectors; an `OnboardingError` is answered as its
  refusal, with its `path` or `problems` beside the message. It also holds the
  gate that refuses a start on a project that is not ready. `GET /api/setup`
  is not an observation read: for a project that is not ready it fetches and
  asks `gh`.

`onboarding-http.test.ts` drives every add path, refusal and status transition
through the real handler with real git against a scratch bare origin and a
fake `gh` that logs its argv.

#### The migration watchdog: paging for a stalled `migration-applied` PR

A hand-applied migration puts prod ahead of main, and every other PR of the
project reds until the one that carries it merges (loggd #2760, #434). On the
reconciler's timer, after each reconcile pass, `watchMigrations` reads each
registered project's open PRs labelled `migration-applied` with `gh`, and when
one has carried the label longer than `RALPH_MIGRATION_ALERT_SECONDS` (default
3600) it raises one high-priority `migration-applied-stalled` alert — once
per PR and apply time, so a label removed and put back pages again.

The alert is written under the fixed run `migration-watchdog` in the
roster's first loop worktree, once per project, not per loop. push-notification
dedupes on `<run>:<occurrence>` at that root, so a dashboard restart does not
page the same stall twice, and the alert goes out through that project's
enabled plugins. An apply time that cannot be read is logged and retried next
tick. The watchdog follows the reconciler's off switch:
`RALPH_DASHBOARD_RECONCILE_MS=0` stops it too. `migration-watchdog.test.ts`
proves the restart dedupe and the plugin delivery with the real
`loop/push-notification.ts`.

#### The harness notice: when the loops run a harness that is out of date

Fixes merged to this repository reach a loop when it next starts, which updates
the checkout it runs from (`docs/operations.md`, "The harness updates itself");
until then, or when that update is held, the notice says so (#941). The server runs `loop/harness-version.ts --json`
with every registered project's loop worktrees (`harness-version-adapter.ts`)
and keeps the last answer (`harness-version.ts`). A page read or a reconcile
pass takes that answer at once, and starts the next reading when the last one
began ten minutes ago or more. So a slow network delays neither, and the notice
can stay up to ten minutes after an update or a restart.

The strip under the top bar (`ui/harness-notice.tsx`) shows when a checkout is
missing merged changes, when a running loop runs older code than its checkout
holds, or when the check could not be made. It opens to the changes, the update
command and the loops that need a restart. The page never updates anything. On a
phone it is one line, and a tap shows all of it ("Phone width", below).

After each reconcile pass `watchHarness` raises one `harness-behind` alert for the
host when a checkout with a running loop has been missing a change for more than
24 hours. It goes out at the root of the project whose repository is the
harness's own, else at the first project with a loop worktree. It is recorded
with `harness-version.ts told` once the push says `raised`, so neither a restart
nor a changed root repeats it. `RALPH_DASHBOARD_RECONCILE_MS=0` stops the alert,
not the notice.

### The route registry

`route-table.ts` is the one list of the dashboard's HTTP routes: a row per
method and path, with its policy (a snapshot, a projection of one, a relayed
command, local-only, the output or change stream, remote-only) and the type it
answers. Each row has a `"<METHOD> <path>"` identity (`RouteId`, a closed
union). A surface describes itself as a decision for every identity, and the
compiler refuses one that leaves a row out. There are four adapters:

| Adapter | Where its decisions are | A decision is |
| --- | --- | --- |
| The local server | `local-world.ts`, built from the feature groups (`*-group.ts`) | a handler, or `NOT_SERVED` |
| The design preview | `preview.ts`, in the shape of `preview-decisions.ts` | canned, `COMPOSED`, or `notPreviewed(reason)` |
| The demo | `demo/decisions.ts` | a handler, or a refusal with the visitor's reason |
| The hosted function | `remote/handler.ts` | derived from the row's policy; a remote-only row by its own handler |

`dispatchRoute` answers one request from a `RouteWorld`: it matches the path,
decodes its segments, resolves the loop, and answers the 405 with `allow` in
table order. Rows the world does not serve are dropped before any segment is
decoded. A handler answers its row's body type, a raw `Response`
(`{ raw }`, for a stream or a stored gzip snapshot) handed back as it is, or a
refusal (`{ status, error, message?, extra? }`) sent as
`{ error, message, ...extra }`. The demo matches its rows itself, since its
refusals carry a reason.

**To add a route:**

1. Add one row to `ROWS` in `route-table.ts`, with `answers<T>()` naming its
   response type. Mark it `needsReadyProject` if it ends in a loop start.
2. Write its handler in the feature's `*-group.ts`, and a `NOT_SERVED` for it
   where the group's dependency is absent. A new feature is a new group,
   spread in `localWorld`, with its dependency in `LocalWorldDeps` and handed
   over by `createProjectHandler` (or by `createHandler`, for a top-level row).
3. Decide it in the preview (`preview.ts`) and in the demo (a handler in one
   of the maps `demo/decisions.ts` spreads, or a refusal). The hosted function
   needs a handler only for a remote-only row.
4. Pin any new command line in `read-only.test.ts`, which also lists the paths
   that must stay local-only or relayed. A new module needs no entry there
   unless it breaks one of [the guard's rules](#what-the-guard-reads).
5. If the route brings a new state of the page, add an example to the demo's
   `kitchen-sink` project (`demo/showcase.ts`).

The typecheck fails, naming the row, until the local server, the preview and
the demo have decided it.

A row's response type is the one statement of what a path answers (#299). It
is the type the local server serialises for that path; a row that no `answers`
names does not compile, and a derived row's projection is checked against its
row's type (`ProjectionBody`). The page's reads (`ui/reads.ts`) name no
contract type of their own: each is `ReadTarget<RouteResponse<"GET …">>` for
the row of the URL it reads, so a row whose type drifts from what the page
expects fails the page's typecheck. A row that does not answer JSON (the
change stream, a loop's output, the eval patch's diff, the chat rows that
answer no body) is typed `NotJson`. The registry takes the lineup's types from
`lineup/contracts.ts` (a leaf, imported for its types only so none of its
runtime code reaches the bundles), the one import outside the dashboard's
contracts, parser leaf and overview projection it may reach.

On the local server:

- **Where nothing serves the path**, a read is the generic 404
  `{ "error": "not found" }` and a write a 405 with `allow: GET`. That is an
  unknown path, a remote-only row, and a row whose group's dependency is not
  configured. A write to a path with a malformed escape is refused the same
  way.
- **The readiness gate** runs before the registry. On a project that is not
  set up, a row marked `needsReadyProject` (Start, Restart, Resume work, the
  agent start, the chat's handback) is refused (`refuseUnlessReady`: a 503
  `ProjectStatusUnknown` or a 409 `ProjectNotReady`) before its handler runs
  (#357). A read that fails on such a project is explained as
  `ProjectNotReady` too.
- **Top-level rows** are asked in two worlds by `createHandler`. The host
  settings and the push devices come first, from the server's own environment, so an unreadable or
  malformed `projects.json` takes down only the rest. Once the project list is
  read, a second world answers the projects' list and health, adding and
  removing a project, the folder picker, the repository list, the sources and
  the automations. Everything else is a project's, answered by
  `createProjectHandler`.
- **The kept runtime read** is `runtime-reads.ts`, one per project.
  `createProjectHandler` calls its `forget` around every write and hands its
  `read`, and the `dashboard` built on it, to the groups, so no group keeps a
  snapshot of its own.
- **The format**: a write's answer is indented, since the relay hands the
  remote page the local command's answer byte for byte. A read is compact,
  except those `server.ts` names in `READABLE_READS`; the overview
  (`/api/loops`), the page's most frequent read, is compact (#67).
- **The lineup** rows hand the request to the editor's own handler
  (`lineup/server.ts`). A lineup request the table has no row for, an
  off-table `/api/lineup/*` sub-path or a method its path does not serve, goes
  to the editor before the registry, so the editor answers its own 404 or 405.
- **The intake's metrics and session** rows are remote-only by policy but have
  local handlers, because the bridge collects the metrics from the local
  server.

`route-registry.test.ts` pins the identities and the dispatcher; its
`@ts-expect-error` lines are the compile-time fixture: a world missing a row,
or a handler answering the wrong body, does not typecheck.
`route-table.test.ts` pins the policy: the intake rows, the relayed commands
against the contract's command kinds, the bridge's lists, matching and
decoding, the projections and the import graph. `route-coverage.test.ts`
walks the registry and asks the composed server for every row but the
remote-only ones, and pins what an unserved path answers.
`local-world.test.ts` pins that each row belongs to exactly one group, and that
with every dependency given only the remote-only group's rows are not served;
`lineup-group.test.ts` that every route of the editor has a row. Each group's
own suite drives its rows through `createHandler`.

The remote dashboard's hosted function (`remote/handler.ts`) is a registry
adapter too (#300). Its world decides every row from the row's policy: a
snapshot is read from the store, a derived row projected, a command relayed,
a local-only row a 403, the output withheld and the stream unavailable. The
hosted-only rows are answered from a mapping keyed by
`RouteIdOfKind<"remote-only">`, so a new one without a handler fails to
compile. The intake surface and the unconfigured
function decide their few rows and `NOT_SERVED` for the rest, so the
dispatcher drops the others before decoding. Their answers are raw
(`{ raw: Response }`).

## Tests

```bash
bun x vitest run dashboard
```

The runtime adapter suites (`adapter.test.ts`, `adapter-claims.test.ts`,
`adapter-performance.test.ts`, `adapter-timeline-failure.test.ts`,
`adapter-per-loop-cache.test.ts`, `adapter-ref-cache.test.ts`,
`adapter-quota.test.ts`) spawn
nothing: `adapter-script.ts` builds a scripted world on the recording executor
with a neutral, contract-valid answer for every surface a snapshot reads, a
fixed clock, and a scratch root for what the adapter reads off disk. A test
overrides one surface and asserts on the recorded invocations, so it tests the
adapter, not the CLIs. The real ralph CLI, against a fake `git` and `gh` on
PATH and scratch worktrees (`fixtures.ts`), stays where a suite still runs it:
`adapter-runtime-reads.test.ts` (the CLI-to-narrower contract, the run-scoped
timeline and runner-failure reads, and a read-only frontier census) and
`adapter-cli-reads.test.ts`, and the subprocess HTTP suite (`server.test.ts`). Suites that drive a module through an injected executor
script and inspect it with `recording-executor.ts`: answers by matcher (fixed,
computed, or a throw for the `guarded()` path) and one ordered log of every
call. `cli-read.test.ts` drives
the CLI read module's policies and cache that way on a fake clock;
`harness-ask.test.ts` drives `createHarness`'s invocation and every way a
command can fail, so an adapter's suite keeps only its own argv and narrow;
`adapter-cli-reads.test.ts` drives the frontier, Following and PR-status reads
through `createRalphAdapter` with a recording executor beside the real CLI
fixture; `models/jav.test.ts` and `intake-adapter.test.ts` drive the Jav read and
save and the intake reads, degrades and TTL with one;
`process-executor.test.ts` runs the real process executor against
`sh` (timeout, missing binary, stdin closed). Usage is
read by the real `usage/usage.py` from a scratch `HOME` transcript, and the journal
from a real scratch git repository standing in for the harness. The HTTP routes are
driven in-process: `server-handler.test.ts` hands each `Request` to
`composeServer` with its Executor factory returning one recorder over
`adapter-script.ts`'s scripted world, so a case's fixture describes runtime
state and nothing fake sits on PATH. `server.test.ts` spawns the actual Bun
server only for what the entrypoint alone can show (its header lists the
cases), and `compose.test.ts` pins the wiring itself — which surface's
commands run under which time limit — with the real adapters over
recording executors; `preview-compose.test.ts`
drives the preview's no-process composition the same way. `dev.test.ts`
spawns the real server with `dev.ts --target` in front of it and pins the
proxy's transparency: both refusals, no CORS grant, a stream's first bytes, a
response held past Bun's idle timeout, and the SPA fallback;
`dev-config.test.ts` pins `dev.ts`'s arguments, environment and Vite config
without starting anything. `app-install.e2e.test.ts` opens the design preview in
Chromium and checks that it reads the manifest without an error and that the
icons survive a platform's mask. `read-only.test.ts` pins the command surface and proves the handlers
never invoke a write path. It also pins the exec boundary (#640): an
adapter owns its `Executor`, or asks through `createHarness`, so outside the adapter modules (`adapter.ts`,
`*-adapter.ts`, `cli-read.ts`, `executor.ts`, `reconcile.ts`, whose adapter
factory shares the reconciler's module, and the test-only
`recording-executor.ts`) no module imports the executor port, names an
`Executor` or calls a `*Invocation(` builder. `server.ts`, the composition
root, imports only `createProcessExecutor` of the port and calls it in one
place: the `executor:` dependency it hands `composeServer`. `compose.ts`, the
composition, takes the port's `Executor` type alone, binds each executor it is
given once, and names it after that only as an `exec:`, an adapter factory's or
`createHarness`'s. An adapter that runs harness commands and still handles the
bun path or reads their error output itself is on that suite's closed list with
its reason (`BY_ITSELF`, #1272); a new one asks through `createHarness`. The route, lifecycle, dispatch, doctor and
reconcile suites script their executor with `recording-executor.ts` too.

### Phone width

```bash
bun x vitest run dashboard/demo/phone/            # every screen
bun x vitest run dashboard/demo/phone/backlog     # one of them
```

The phone suite, `demo/phone/` (#863; each file serves the built demo with
`demo/built-demo.ts`, as the click-through does), opens every main page of the demo's
`kitchen-sink` project in headless Chromium with touch, at 390 px and then
360 px, and checks seven rules on each (`demo/phone-audit.ts`):

| Rule | Fails when |
| --- | --- |
| `sideways` | the page scrolls sideways |
| `cut-off` | text or a control outside a scrolling box passes the screen's edge |
| `squeezed` | text wraps to more than two lines in a column under 48 px |
| `covered` | another element lies over a control, or a tab spills out of its strip |
| `tap-target` | a control is under 32 px high to a finger; an invisible hit area (`::after`, a label) counts, and a link in a sentence is exempt |
| `input-zoom` | a field's text is under 16 px, so an iPhone zooms the page |
| `overlap` | in an open sheet or dialog, a field lies over another field or a label (#1046) |

A page that breaks a rule today has a line in its screen's `knownFaults`, one per page and
rule (`"/backlog tap-target"`; a page outside a project is
`"factory:/factory covered"`), under the ticket that fixes it. The list only
shrinks: a line whose fault is gone fails the suite until it is deleted. Never
add one for a page that passed. The frame around the pages (header, sleep and
bridge banners, bottom bar, sidebar sheet, dialogs, toasts) cannot be listed. The suite
opens each of these at both widths, except the bridge banner, which only the
remote page draws, and also simulates a notch and a home bar. Of the
frame's dialogs it opens Sleep project, and it checks the automation editor's
sheet under the same notch. It also
measures the full-screen ticket and pull request, and drives their addresses,
Close and Back. More tests cover what an address cannot reach: folds, sheets,
filters, swipes, and a read that is slow, empty or failed.

Each screen has files of its own (#1155), so that two tickets for two
screens do not edit the same one:

| File | Holds |
| --- | --- |
| `<screen>.screen.ts` | what is opened and measured: its pages, tabs, length budgets, sheets and known faults |
| `<screen>.e2e.test.ts` | its tests, inside `phoneSuite(SCREEN, ...)`, which also opens each of its sheets |
| `<screen>-<part>.e2e.test.ts` | the tests of a part of a screen that would take too long in one file, inside `phoneSuite(null, ...)`, so that its sheets are opened once |
| `evals-runs.ts`, `insets.ts` | what the files of one screen share: the eval runs, and a phone with a notch |
| `pages.e2e.test.ts` | what holds for every page: the walk, the tabs, the routes, the budgets, and the rules on planted faults |
| `screens.ts` | the screens put together; it finds the `.screen.ts` files by name, so there is no list to add to |
| `screen.ts`, `suite.ts` | the shape of a screen with the openers of sheets; the browser and the helpers that several screens use |
| `gate-runner.ts` | a gate runner that ends as a test asks, for the Gates screen: the demo's own ends another way every three minutes |

A new screen is a new `<screen>.screen.ts`, with its `<screen>.e2e.test.ts` once
it has a sheet or a test. A helper that one screen uses stays in its file. A test
file that takes minutes on CI gets its seconds in `test-support/test-shards.ts`; a
short one needs no line. One file runs on one worker, so CI is never faster than
its longest: split a file that passes two minutes there.

The walk sees a page as it opens. Evals and Usage keep more behind their tabs,
so the suite also goes through each of them, with every fold open and on every
spend scope, and there a text that ends in an ellipsis fails too (#866).

It also opens the sheets each screen declares in `sheets` (#867), such as the
forms the settings are edited in, a ticket and each tab of a pull request. Each
passes the same rules at both widths, and at 390 by 500 px, about what an open
keyboard leaves, every field and the save button can be scrolled clear of
whatever covers them. A new sheet gets a row in its screen's `sheets`. The
remove button of a chip must work over a full 32 px square of its own.

Length is checked too (#989). A screen's `budget` gives each page a number of screens
of 390 by 844 px, and a page longer than its number fails with its address, its
length and its budget. A page is measured as it opens, with no fold opened, and
what a box that scrolls inside it hides is added (boxes side by side count as
the longest one), so moving a list into a box does not make a page shorter.
Every page has a line (`"/backlog"`, `"factory:/factory"`), and so has every tab
of Evals and Usage and every view of All projects (`"/evals tab Proposals"`,
`"factory:/factory tab Agents"`); Usage's
other spend scopes and the tabs of other pages are not measured here (the Runs
tab of Automations is, in its own test). The simulated
factory stands still meanwhile, so a slow host measures the same page. A sheet may have
one, by its name in `sheets` (`"/ sheet verifier"`,
`"/backlog?pull=7102 sheet pull request, Code"`), measured on its own scroll. A missing line fails the
suite, and so does one for something that is gone. The first numbers are the
lengths of the day the check was added, rounded up to the next half screen. A
line only goes down: the ticket that shortens a page lowers it, to a tenth of a
screen at the finest (`"/notifications"` is 1.3), and none is raised to let a
page grow.

The pages the screens declare are compared with `ui/route-tree.ts` and the
sections of the settings: a new one goes in a screen's `pages`, with a line in its
`budget`, or in `NOT_AUDITED` (`pages.e2e.test.ts`) with the reason. The demo's own banner is hidden while measuring, and the suite brings
its own fonts, so the letters do not depend on the host's. Those fonts are
latin only: an arrow (`→`) still comes from the host, and a line that wraps for
it makes a page a few px longer there. So a page within a few px of its number
takes the next number up, as one did when they were all halves (`"/evals tab Proposals"` was 5888 px with one host's
fonts and 5920 px with Liberation alone, around a budget of 5908; CI was over).

`ui/phone.css` holds the phone rules of the frame, of the controls in its
dialogs and side sheets, and of the marked pages. All of it sits inside media
queries for phones (`ui/phone-css.test.ts`), so it cannot change a desktop. The
page asks for `viewport-fit=cover`, so whatever touches an edge of the screen
must keep clear of the notch there: a new header takes `data-frame-header`, a
note fixed in the corner `data-corner-note`. A form with checkboxes on a
page takes `data-thumb-checks`, which gives each a 32 px hit area (#873). A page's own phone layout is `max-md:` classes beside its
markup, and a text cut short there is a `CutText` (`ui/label.tsx`), which a tap
opens.

It also holds what the report pages share (Usage, Learnings, Evals, Ownership,
Reconciliation and Labels: `REPORT_PAGES` in `ui/app.tsx`, marked
`data-report-page`): controls a thumb can hit, 16 px fields, and wide tables
that scroll under a first column that stays. A tab strip too long for a phone
takes `data-tab-strip` to scroll in one row, on these pages only; keeping the
chosen tab in view is the page's own effect (`ui/evals.tsx`).

A page that is fit for a thumb is marked there too (#864). `data-thumb` on the
page gives each `Button`, select and tab 32 px; a plain `<button>` or a
link-variant one needs its own `max-md:min-h-8`. `data-thumb-links` does the same
for the links in a list, a table or a page whose prose holds none, and is left
off prose, where a taller link would push the lines apart. In it, a chip that is
a link takes `data-chip`, which keeps its small look and gives it a 32 px hit
area (#865). What a page lays out differently on a phone it
says with Tailwind's `max-md:`, the same breakpoint. A row of view tabs is a
`TabStrip` (`ui/tab-strip.tsx`): on a phone it scrolls sideways in one row and
keeps the chosen tab in view. With `variant="default"` (without one it is
`line`) it is the filled bar of the Intake page, which scrolls from its first
tab wherever it does not fit (#1075).

#### The frame of a page on a phone

`ui/page-frame.tsx` (#990) is the frame around every page, the intake's own
included, so that a page's content starts right under the header. It changes
nothing at 768 px or wider. A page tells the frame what it needs to:

| A page has | It uses | On a phone |
| --- | --- | --- |
| an intro | `<PageProse text="…">` | the text is behind the `?` in the header (`PageHelpButton`); a tab with an intro of its own changes it |
| other help, such as the key to its marks | `<PageHelp>` around a node that is a constant of its module | it is behind the `?` too, and nowhere on the page |
| a title the header already shows | `max-md:sr-only` on its heading | only a screen reader finds it |
| a read that can fail and keep its data | `useOldData(oldDataOf(read))` | one amber line under the header, "Data from 10:42, the last read failed", until a read succeeds; `ReadNote` says it already, and Labels has a line of its own that opens the reason |
| a notice across the page | `<NoticeWords>` around its words | one 32 px line, which a tap opens; the harness notice folds more than its words, so it takes `ONE_LINE` alone |

The footer's "Refreshes every 5 seconds" is in the help text there too.
The page body (`data-page-body`) holds the one gutter, 16 px a side and 12 px
under the header. So in `ui/phone.css` a `Card` that is a section of a page
loses its box and side padding. The exceptions say so with a mark:

- `data-item-card`: one item of a list, which keeps its box, since that is what
  tells it from the next.
- `data-page-box`: a bordered box that is no `Card`, such as a table's, made
  flat like one.
- `data-page-bleed`: a box whose rows have a 16 px padding of their own. It
  reaches both edges, and that padding is the gutter.

`auditPageFrame` (`demo/phone-audit.ts`) runs on every page of the walk. It fails
when the first line of content is more than 110 px from the top, when a notice
is over 32 px high, when a title is cut or drawn twice, when an intro is left
on the page, or when page-level text starts more than 16 px from the edge.
The walk runs with the harness notice shown, but on the intake page, which has none.

#### The bottom bar

On a phone the pages of a project, its settings and the Factory's have a bar at the
foot of the screen (#991, `ui/bottom-bar.tsx`): **Agents, Backlog, Alerts, CI,
More**. Alerts is the Notifications page. More opens the sidebar's sheet and
stands for every page that is not in the bar; the header has no menu button
there. A tap on the current page goes to its top. In Settings More opens the
project's pages, and the header's title the sections. Alerts carries the unread
count, which the sheet shows too (a read of its own, `/api/notifications/unread`), and Agents a dot while a loop awaits an
approval, stopped on an error or is blocked (`needsOperator`,
`ui/bottom-bar-model.ts`). Neither is read on a wider screen. All projects has
the same bar with places of its own (#1028, "All projects on a phone" below).
Intake has no bar, and none is drawn while a field has the keyboard open. While
a form holds unsent changes (`draftHeld`, `ui/unsaved-text.ts`) a tap that would
lose them asks first.

A page adds to it from anywhere in its tree:

- `<ActionBar label="…">`: the page's own buttons, 44 px high, above the bar and
  always in sight; it stays while the bar gives way to the keyboard. On a phone
  only, so a page draws its wider form itself. A loop's page has one (#1010), and
  the gallery at `/states` an example.
- `<BarPlaces places={…} />`: other places than the five, for as long as it is
  mounted, also on a page that has no bar. All projects gives its views this way.
  A place can carry a count or a dot; the dot is amber, or red with `tone: "bad"`.

`PhoneDock` measures both into `--dock`, and `ui/phone.css` keeps that much free
at the page's end, and under toasts and corner notes. A new
element that sticks to the foot of the screen adds `var(--dock, 0px)` to its
`bottom`. The length check leaves that room out, since it is the frame's.

### Phone pieces

What every phone page of #988 is made of, besides the frame: a strip of counters and a fold (#992),
the phone form of a table or a list (#993), and a sheet of filters (#994). The gallery at
`/states` draws their forms (`ui/phone-gallery.tsx`), and the phone suite
measures and drives them there.

- `SummaryStrip` (`ui/summary-strip.tsx`): the page's counters in one row, 44 px
  high, that scrolls sideways. The page gives the order; zeros are left out (but
  the chosen one, so it can be cleared), and an empty strip is not drawn. A
  `value` stands in for the number, after the word ("Retries 6/6"). A
  counter has an `href` (another page), an `onJump` (a place on this one) or is a
  `filter`: one can be `chosen`, and a second tap clears it. A filter with `rest`
  is the counter of the whole list, chosen while no other is: it has no mark to
  clear it, and the strip does not scroll to it.
- `Fold` (`ui/fold.tsx`): a section closed to one 48 px line with its title, count
  and summary, which can carry a `warn` or `bad` tone while closed. The summary
  is cut to one line; `summaryWraps` gives it a second, and the header its height.
- `RecordRow` (`ui/record-row.tsx`): a title of up to two lines, one line of
  facts, and optionally a status (an icon and its word), a value at the right, a
  face at the left, an indent and a thin bar. With `onOpen` the whole row is one
  button, at least 44 px high, that opens a sheet; with `href` it is a link to a
  page. `second` is a line two the page lays out itself, as the intake's rows do.
  A row whose text may be cut must have one of them: there is no `CutText`
  in a row, the sheet or the page shows the whole. `strong` is for a title
  that is a name, or a record nobody has read; with `firstGives` the first fact is the one cut, so the ones
  after it stay whole, and `factLines={2}` gives line two a second line; `"all"` never cuts
  it, for a row with no sheet that shows the rest; `wholeTitle` does the same for the title.
- `RecordList` (same file): rows under small group headings, the `first` few and
  a "Show all N" button. A page that opens the list from elsewhere holds its
  state with `all` and `onAll`, and a group's `id` is on its heading, to jump to.
- `ticketAndPull` (`ui/sheet-links.tsx`): the buttons at a sheet's foot that
  open its ticket and its pull request.
- `DetailSheet` (`ui/detail-sheet.tsx`) with `useDetailSheet(id)`
  (`ui/use-detail-sheet.ts`): the bottom sheet a row opens.
- `FilterSheet` (`ui/filter-sheet.tsx`): one Filter button that says how many
  filters are on, and the detail sheet with all of them as choices.

```tsx
const issues = useFold();
<SummaryStrip label="Issues" counters={[{ id: "open", count: open.length, label: "open", onJump: () => issues.reveal() }]} />
<Fold fold={issues} memory={`${project}-loop-${name}-issues`} title="Issues" count={open.length} summary="2 waiting" needs={waiting}>…</Fold>
```

A fold starts closed unless `startsOpen` says otherwise. How it was left is
remembered for the browser's session under `memory`, so each loop can have a key
of its own; every project shares that storage, so the key names the project too.
`needs` lists the ids of what waits for the operator: a new id
opens the fold again, and `undefined` means the data has not been read yet.
`reveal("id")` opens the fold and brings the element with that id under whatever
sticks to the top of the screen; `goToPlace("id")` (`ui/scroll-to-place.ts`) does
that for a place outside a fold. A new strip that sticks there joins `STICKY` in
that file. Inside a sheet that scrolls by itself, the box carries
`data-place-scroll` and its sticky strip `data-place-sticky`, and `STICKY` is
not read. What each decides is in
`ui/summary-strip-model.ts` and `ui/fold-model.ts`.

```tsx
const sheet = useDetailSheet("runs"); // one id per sheet of the page
<RecordRow title={run.title} {...sheet.row(run.id)} />
<DetailSheet sheet={sheet} find={(id) => runs?.find((run) => run.id === id) ?? (runs ? null : undefined)}>
  {(run) => ({
    title: run.title,
    body: <DetailFields fields={[{ label: "Started", value: run.started }]} />,
    foot: <Button onClick={() => stop(run.id)}>Stop</Button>,
    views: { log: { title: "Log", body: <Log run={run.id} /> } }, // sheet.show("log")
  })}
</DetailSheet>
```

`find` reads the page's live data on every draw. `null` means the record is
gone: the sheet stays open on how it was last seen, says so, and its foot stops
working. With `whenGone="close"` it closes instead. `undefined` means the data has not
been read yet, and closes nothing. `sheet.open(id)` on
an open sheet swaps the record; `form: true` gives a view the full height, and `whole: true` that and
a body that brings its own scroll, as a ticket does. The
words of the list and of the sheet are set with `texts`. The sheet is for a
phone: where a page has room for the ticket panel, a ticket opened from it goes
to the panel, behind it.

What is open is in the history entry (`ui/detail-sheet-model.ts`), not in the
address: Back closes the second view, then the sheet, and a ticket opened from
the sheet lies over it. A `PanelLink` with `leavesSheet` takes the sheet's place
instead, so that closing the ticket shows the list. What goes to another
place on the page calls `sheet.leave(then)`: it closes the sheet and runs `then` once the
sheet is away and the page has its scroll and focus back. It answers false, and drops
`then`, when the sheet does not close (a ticket lies over it, or it is not open), so what
must happen, such as reading the list again, is done then at once. `then` is dropped as
well when the sheet opens again on its way out, or the page goes: `ui/use-owed.ts` keeps
work that must happen all the same. `onClosed` is for what
follows every closing. An answer that comes late asks `sheet.isOn(id)` whether its record
is on show now, from any closure; `isOn(null)` is a page with nothing in this sheet. The
rules are in `ui/sheet-hold.ts`, tested without a browser. What else rewrites the entry
while a sheet may be open must carry `keptSheetState`, or the sheet closes.

`sheets` in `demo/phone/gallery.screen.ts` has a row for each form of the sheet.

A page's filters go in that same sheet:

```tsx
<FilterSheet
  id="issues-filters"
  count={shown.length}
  onClear={() => setFilter({ ...NO_FILTER, sort: filter.sort })}
  groups={[
    { id: "state", label: "State", kind: "one", rest: "all", value: filter.state, choices: states, onChange: (state) => change({ state }) },
    { id: "loops", label: "Loops", kind: "many", value: filter.loops, choices: loops, onChange: (loops) => change({ loops }) },
    { id: "sort", label: "Sort by", kind: "sort", value: filter.sort, choices: orders, onChange: (sort) => change({ sort }) },
  ]}
/>
```

The page holds what is chosen, and a pick applies at once. The button counts the
groups that filter: `one` is off at its `rest` choice, `many` with none chosen,
and a `sort` never counts. `onClosed` runs after the sheet is gone and the page's
scroll is put back, which is when a page may move it. `onClear` is one call for
all of them; it takes off the page's search too, so that Clear brings back every
result, and leaves the order, which hides none. The Intake page's keeps the
search (#1071), which stays in sight beside the button. `onClear` is optional: a
sheet that only sorts has nothing to clear, and leaves it out. `icon` replaces
the button's filter mark, as Métricas does for its **Ordenar** (#1072). Keep the filters in the page's state, not in its
address: closing the sheet is a step back in the history, to the address from
before the picks. The words are set with `texts`, together with the sheet's own.
What counts as on is in `ui/filter-sheet-model.ts`.

Learnings (`ui/learnings-phone.tsx`) opens on a summary strip (#1062): each counter keeps the
entries it counts, `open` is the whole list, and `fixed` opens the Fixed fold, where each problem
shows in full. `phoneCounters` and `standingFilter` in `ui/learnings-model.ts` decide the counts and
when a filter that a refresh emptied goes back to `open`. Loading, nothing learned, none open and
learnings that could not be read each have a shape or a sentence of their own. It uses the
rows and the sheet (#1061): a row per open entry, 10 and then "Show all N", and a sheet
with the whole entry and its one action. What
the row says and which action the sheet offers are `phoneRow` and `sheetAction`
in `ui/learnings-model.ts`. The outcome of a filing is kept by entry on the
page, so it outlives the sheet; from `md` up the page draws its own list, where
an entry opens in place.

Evals (`ui/evals-run-sheet.tsx`) keeps its New run form in the sheet (#1052), behind one
button in the `ActionBar` of the Runs tab, off until the first read answers.
`useRunForm` in `ui/evals-run-form.tsx` is the form's state and its two sends, and the
field groups there are drawn by the sheet and by the desktop's card alike. `NewRun`
holds that state over both, so closing the sheet or turning the phone on its side keeps
what was typed and the answer of a send on its way. An arm is one
line (`armLine`, `ui/evals-model.ts`) that opens its fields, and by itself when it has a
problem. The estimate and both buttons are in the foot, where a refusal shows too; any
other answer closes the sheet and shows above the runs, as does a refusal that arrives
after the sheet was closed. The page goes to that answer, or to the started run, with the
sheet's `leave`. The tabs have an order of their own on a phone (Runs,
Inbox, Proposals, Test set, Suggestions), in the document too, so the focus follows it.

The runs under that button are rows (`ui/evals-runs-phone.tsx`, #1053): every run that is
going, then the last 5 that ended and "Show all N". An ended row's title is the short answer
(`runAnswer`) and its one mark says whether to trust it (`runMark`); both word the same
`runDecision` as the desktop's sentence, and a failed guardrail always comes before a win. The
sheet has every section of the desktop's card, as blocks and folds. What the sheet
and the card draw alike is in `ui/evals-run-parts.tsx`. The plot has a drawing of
its own (`PhoneQualityCostChart`), one unit to a pixel, where each mark has a number and a list says
the rest; `ui/evals-plot-model.ts` keeps the numbers clear of each other. A run link and a fresh start open the
sheet once the list has the run, wait 15 seconds for it, and then the page says that it is not in
the list yet; another tab, a run's row or the New run form calls that off. A stop asks once, and its
answer, like the improver's, is held by the page until the sheet that showed it is closed
(`ui/use-run-sends.tsx`).

A case of the run is the sheet's second view (`ui/evals-case-phone.tsx`, #1054), so Back finds the
run where it was left. It has the contested line, then a fold per arm: the arms the panel contested
are open, and a closed one says its outcome, gates, held-out and mean score (`caseArmFacts`). The
scores are a grid of the sheet's width, a line per judge and a column per axis. `I disagree` is in the
foot and opens its form at the end of the text above it, where a keyboard leaves it room to scroll. A
verdict half written, or on its way, is held by the page (`useVerdicts`), so it is still there after Back.

Inbox, Proposals and Suggestions are rows with a sheet each on a phone (#1055): `ui/evals-inbox-phone.tsx`,
`ui/evals-proposals-phone.tsx` and `ui/evals-suggestions-phone.tsx`. The screen's own file keeps the read, its
states and the desktop's table or cards. Inbox and Suggestions show 8 rows, then "Show all N". Proposals come by
what they need (`proposalGroups`, `ui/evals-model.ts`): Ready for a PR and Waiting on you, 5 rows each, then Being
tested and Settled, closed. The one action is in the foot: `Start` under the expected usage with `Dismiss` apart
from it, `Open PR` or the way to the tab where the next step waits, and `Add to test set`, which opens the form as
the sheet's second view. `useListSheet` (`ui/evals-list-parts.tsx`) is what they share: an action that takes its
record off the list closes the sheet and its answer shows above the list (under a ticket the sheet stays, and the
list is read again at once), as does any answer that comes after the
sheet was closed, and a run link closes the sheet before
the run's own opens, since a sheet never opens on a sheet. A fresh judge or analyst prompt is under Being tested:
its re-judge is a command on the machine, so nothing waits in the Inbox. A proposal whose run was dismissed from
the Inbox is under Settled; only the reason the CLI words says so (`wasDismissed`).

The Test set (`ui/evals-set-phone.tsx`, #1056) first says what it needs: a strip without zeros (suggested, to
calibrate, saturated, then the noise floor, which is there when fresh too, since it is also the way to measure),
the improver's suggestions and the cases to calibrate, 3 rows each, the setup checklist closed to "2 of 4 done"
(open by itself only under 5 cases, and closed again at 5), and then the cases, 8 rows. Saturated filters the cases. One sheet
(`evals-set`) holds a case, a suggestion and the two forms, each under a record name of its own, so a sheet never
opens on a sheet. Edit and Attach check are a case's second view, and what was typed there is held by the page; the form says so
when the case was changed elsewhere meanwhile. The sheet and its answers are `useListSheet`'s, as in the lists above. A
case stays in the list after Keep and Retire, so its sheet stays and says the answer. The form fields that this
sheet and the desktop's page draw alike are in `ui/evals-set-parts.tsx`.

Labels (`ui/labels-phone.tsx`) uses the rows, the fold and the sheet (#1058): a
headline that says how many labels are missing and how many loops that stops,
the missing labels, then "Could not be read", "On the repository" ("Not checked"
when the repository's labels could not be read) and "Other labels", all closed.
The sheet has what a missing label stops, every loop that needs the label, by
role, and one action: "Copy command" for a missing label, "Open on GitHub" for
any other. It closes when a read no longer has its label. While a label is
missing, the action bar opens a sheet with every create command and "Copy all"
(#1059). The headline counts a loop once, and leaves out a coder for the two
labels it only reads to pick work (`cannotStart`). It does count a loop for a
label its start check creates itself (`CREATED_LABELS` in `roles/roles.ts`),
which stops it only when that create fails. A failed refresh is the page's own
line, which opens the reason, not the frame's. The lists and the words are in
`ui/labels-model.ts`; from `md` up the page keeps its two cards.

Reconciliation (`ui/reconciliation-phone.tsx`) uses the rows and the sheet
(#1067): how many leftovers there are, then Orphaned, Prunable and Unattributed,
each with a line that says what it means, all open and 5 rows long until "Show
all". A row is named by its folder, with the parent folder, or why no loop owns
the record, under it. The sheet has the whole path, what to do about that state, and "Copy
path"; nothing is removed from here. It closes when a read no longer has its
entry. With prunable entries, an action bar ("Clean up N in Settings") and the
main action of their sheets lead to the Clean up panel of the project's
Worktrees settings (#1068), which on a phone is the amber row (#1042): the address ends in `#clean-up`, and
`useCleanUpArrival` in `ui/settings.tsx` goes to the panel once. The list has
the entries of every repository of the project, so when the one Settings opens
on has none it looks in the others; with nothing to clean up in any, the page
stays at its top. A sheet's link names its path (`#clean-up=<path>`) and lands on
the repository that lists it. The groups and the words are in `ui/reconciliation-model.ts`;
from `md` up the page keeps its table. The copy button is `ui/copy-foot.tsx`,
which the Labels sheet uses too.

The Factory's Claude accounts (`ui/claude-accounts-phone.tsx`) use the strip, the
rows, the fold and the sheet (#1048): the registry's problems, "1 out of usage", "1 not
logged in" and "5 found", then the accounts, out of usage first, then not logged in, then
available. An account's sheet has every field and the action its state asks for ("Try
again now", or "Log in…" with "Copy command"), and Remove, which asks in the same
sheet with one group of agents for each outcome (`removalGroups`). What a command
answered stays in the sheet, or stands over the list when the sheet is closed; "Register
all found" answers under the list. While the accounts cannot be read, an open sheet goes
on by the last good list and says so. The logins found on the machine
are in a closed fold, each with a sheet to rename and register it. That sheet, and the one of
"New account", becomes the account's own once a read has it, so the login is the next
tap. The order, the counts and the words are in `ui/claude-accounts-model.ts`; from
`md` up the page keeps its table. On the remote page the section says "Local
dashboard only". On a phone the Factory's sections say "applies to every project"
behind the header's help button.

Ownership (`ui/ownership-phone.tsx`) puts the tickets in four folds (#1064):
Contested and Unknown, open, then Expired and Active, closed (Active is open when
it is the only one). A row is the ticket's title, then who has it in words. Its
sheet has every claim with its times and evidence, a button to each of two loops
at most, the contending ones first (another is a link in its claim, or under
Working when it has none; a loop the project does not list is only text), and
"Open ticket". It follows its ticket at each read and keeps the last facts of
one that left the list, where its links still work. While a source cannot be read
it calls no ticket gone. Above the folds a strip counts the tickets of each status,
and a tap opens that fold (#1065). A source that could not be read is named in one
line over the strip. "No contested tickets." is said only when both were read and
there are tickets; with none, the page says so, and that this may be incomplete
when a source is down. How a fold was left is kept for the browser's session, but a new contested
ticket opens Contested again. The groups and the words are in `ui/ownership-model.ts`;
from `md` up `ui/ownership.tsx` draws the table.

### The Agents page on a phone

`ui/agents-phone.tsx` draws the page under 768 px (#996); wider, it is the cards
of `ui/app.tsx`. `ui/agent-rows-model.ts` gives each agent its group, its place
and its two lines, from the overview, its control view and the cap:

- *Needs you*: held for a decision, failed, failed and retrying, orphaned,
  interrupted, blocked, stale, unknown, paused, in that order and the oldest
  first. Twelve show before "Show all N".
- *Running*: the others with a live supervisor, coders first. Six show.
- *Not running*: completed, idle, and those with no checkout, in a closed fold.

A counter of the strip goes to the first agent it counts, or to the page that
lists its tickets. A tap on a row opens a sheet with every fact of the card,
uncut (`ui/loop-parts.tsx` holds the parts both draw); a long press opens the
card's menu. The rows wait for the control views for four seconds at most, so a
read that hangs hides nobody.

The sheet ends in a foot under the thumb (#997): the one main action of the
agent's state, "More" and "Open page". `ui/agent-actions-model.ts` decides all of
it. `menuOf` is the long-press menu as data, which the card, the row and "More"
all draw, so none can offer what another does not; "More" lists it flat, with
what ends or gives up something last. `Controls` draws the two apart, with
`part="menu"` on the row and `part="foot"` in the sheet, and both ask before
Stop loop, which a card sends at once. A command's answer shows above the
buttons. When the sheet is closed before it is read, the row's second line says
so (`waitingLine`) until the sheet is opened or the agent shows what the command
promised. When commands are off, the foot says why in words.

What must outlive a row or the sheet is kept by the page, by agent: the state of
its controls (`useControlsMemories`), since a command often moves its agent to
another group while its answer is still out, and its chat (`KeptTalk`), since
closing the sheet is not the end of a conversation.

Under the agents, `ui/support-folds.tsx` draws Triage, Following, Sentinel and
Reviewer as closed folds (#998). What each closed line says is decided in the
panel's own model (`triageLine`, `followingLine`, `sentinelLine`,
`reviewerLine`): a full cap, an overdue check-in or a failure is in amber, and a
panel whose read failed opens by itself and says why. A list shows five rows
before "Show all N", and a row opens a sheet with every field of the wide
screen's row; a triage unit opens its ticket. The panels' own files
(`ui/triage.tsx`, `ui/following.tsx`, `ui/sentinel-panel.tsx`,
`ui/reviewer-panel.tsx`) keep the wide cards and decide when a panel is absent,
so a field added to a card goes into the fold's sheet too.

An agent that is still being set up is a row in *Setting up*, after Needs you,
with its next step (`nextStepLine`, #999). `ui/agents-setup-phone.tsx` draws the
rows and their sheet: the steps, the roster PR and its checks, the setup output,
the next step in the foot, and Cancel or Retire under "More". Merge and Cancel ask
in the sheet's second view, so Back takes the question away. `AgentsAdmin` loads
on demand, so the page never waits inside it: it keeps the reads, the commands'
state (`usePendingSetups` of `ui/agent-setup.tsx`, by agent, which the card uses
too), the sheet and the Add agent dialog, and draws the rows in the place the
page leaves for them (`rowsAt`). Turning the device keeps an open dialog. On a phone that
dialog opens no keyboard by itself, names the taken names only on a clash, and
scrolls between its steps and its foot. The demo has no
agent being set up, so `sheets` has no row for this sheet: the suite answers the two
reads itself (`withSetup`). Model updates is a closed fold, whose line is
`updatesLine`.

### All projects on a phone

Under 768 px `/factory` has no tabs. Its bottom bar holds its three views and a
menu (#1028): **Overview, Agents, Pipeline, More**. A tap on another view opens it
at its top. A tap on the chosen one goes back to its top and changes nothing else,
so Pipeline keeps its stage. Overview has a red dot while its Needs you list has
rows, and none before the projects are read.

**More** opens the sidebar's sheet with a menu of its own (`ui/floor-menu.tsx`):
All projects, every project by its full name, Add project and Settings. A project
says in words how many of its agents are stopped, whether it is asleep, and when it
could not be read or is not set up. A tap
on one opens its Agents page, with the usual five places in the bar. Settings
opens the Factory's General page. Add project closes the
sheet and opens its dialog. `AppSidebar` (`ui/app.tsx`) holds that dialog beside
the sheet, not in it: what is in the sheet is unmounted when it closes, and the
dialog would go with it.

The Overview is `ui/floor-phone.tsx`, with its rules
in `ui/floor-phone-model.ts` (#1024): the strip of counters; **Needs you**, the
stopped agents of every project with the longest stopped first, then the tickets
that wait on a person, by reason; one row per project with one status; and the
projects with no agent running, folded. A stopped agent's row opens its loop
page. A reason's row opens a sheet with its tickets, and a project's a sheet with
what its desktop card shows, Open project, and Sleep or Wake. A failed read
is one amber line that opens to the reasons. A project's tickets are a read of
their own (`tickets` of `ProjectRead`): while they are unread the page neither
counts them nor says that nothing waits.

**Agents** is `ui/floor-agents.tsx`, with its rules in `ui/floor-agents-model.ts`
(#1025). It stands in for the desktop's Inbox, Matrix and Lanes: one list of every
agent of every project, grouped by State, Project or Role, a choice kept for the
browser's session. Each group folds, and one of more than eight agents shows eight
until Show all. By state, Stopped and Working start open; by project and by role,
only a group with a stopped agent does. A row says the agent's state and when it
was last seen, and opens its loop page. The strip's working, waiting on CI and
idle counters open the list by state, at the group they count. A project that
could not be read says so, and why, when grouped by project. The page remembers
one view for both widths: Matrix, Lanes or Timeline opens Agents on a phone, Inbox
opens the Overview, and Agents opens the Matrix on a desktop. Only a tap changes
what is remembered.

**Last 2 hours** (#1027) is the desktop's Timeline as a closed fold at the end of
Agents (`ui/floor-history.tsx`). Its line says since when the page has seen the
agents. Open, it draws a 32 px line per agent with its bar, eight until Show all,
the clock marks and the colour key. A tap on a line opens a sheet with every
stretch the bar draws, newest first: phase, ticket, from, to and how long, with a
link to the loop page. The history is this browser's own polls, recorded whichever
view is open.

**Pipeline** is `ui/floor-pipeline.tsx`, with its rules in
`ui/floor-pipeline-model.ts` (#1026), over the same rows as the desktop's table.
Four choices on top, Queued, Coding, PR and CI and Shipped, each with its count;
the bar opens it on PR and CI, the strip's queued and shipped counters on theirs.
Under them the stage's line of health, then a fold per project with tickets there.
A project with a failing or stuck ticket, or a stopped agent on one, comes first
and starts open; with none, the first project does. A row says the ticket's title,
number, agent and where it stands in words, what went wrong first, five until Show
all. Queued keeps the desktop's groups, Shipped the bars of the last 24 hours, and
Coding ends with the agents that hold no ticket. A row opens the ticket in the
detail sheet: the phone's own ticket view and its trail as two tabs, and what the
desktop's right click offers as buttons at the foot. A pull request it links to
opens over it, and Back returns. The strip's queued count takes in the triager's
queue and leaves out what is stuck or waits on a person, so it differs from the
Queued stage's.
