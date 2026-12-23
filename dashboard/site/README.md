# dashboard/site

The public landing page, live at <https://fresnel-factory.vercel.app>, with its
install guide at `/docs`. It is a
static Vite + React site apart from the dashboard, and it links to the playable
demo, which is its own Vercel project at <https://fresnel-demo.vercel.app>
(`bun run demo:build`, see `dashboard/README.md`).

```bash
bun run site:dev     # Vite dev server with HMR
bun run site:build   # static build into dashboard/site/dist/ (ignored)
```

- Two HTML entries and no router: `index.html` (the landing page,
  `src/app.tsx`) and `docs/index.html` (the install guide at `/docs/`,
  `src/docs.tsx`). `src/chrome.tsx` is the nav and footer they share. The
  guide restates `README.md` and `docs/operations.md`: a change to the install
  steps, the example config or a command it shows updates `src/docs.tsx` too,
  and the step's "Copy for agent" prompt in `src/docs-prompts.ts`.
  `dashboard/site-guide.test.ts` fails when the guide misses a role or a
  secrets runner, or shows another example config. "Copy page" is the guide
  as Markdown, read off the rendered page by `src/docs-markdown.ts`.
- `src/app.tsx` holds the page's sections; `src/vignettes.tsx` the small
  animated scenes under the crew and pipeline; `src/numbers.tsx` the charts,
  drawn from `docs/images/data.json` so they match the README's cards.
- `src/linear.css` and `src/components/ui/` come from the Better Design
  registry's Linear system (MIT, <https://github.com/marvkr/better-design>).
  More components install from
  `https://better-design.com/registry/linear/<name>.json`; import Radix from
  the `radix-ui` package the repo already has.
- `public/fonts/` self-hosts Inter and JetBrains Mono (OFL 1.1, see its
  `LICENSE.txt`). `public/shots/` are screenshots of the demo; `public/og.png`
  is rendered from the hero by `scripts/og-image.ts`. `public/favicon.svg` is
  also what the dashboard's app icons are drawn from: after changing it, run
  `bun run dashboard:icons`.
- `ITERATE.md` is the brief an agent follows to keep improving the page.

## Screenshots

Every image in `public/shots/` is a real screen of the demo, taken by
`scripts/shots.ts`. Retake them with that script, never by hand, so each crop
stays the same; edit its `SHOTS` list to add or move one.

```bash
bun dashboard/site/scripts/shots.ts                 # every shot, from the live demo
bun dashboard/site/scripts/shots.ts review-loop     # one shot, by name
RALPH_SHOTS_BASE=http://127.0.0.1:8795 bun dashboard/site/scripts/shots.ts   # from `bun run dashboard:demo`
bun dashboard/site/scripts/shots.ts --gallery ~/shots   # the gallery, as PNGs into that folder
```

The demo's own bar is hidden in every shot, and each shot gets a browser
context of its own, so one shot's open panel never shows in the next.

`--gallery <dir>` takes the wider set (the script's `GALLERY` list), for
posts and docs rather than this page: the All projects views, every page of
the busy `storefront`, the Jira and Linear backlogs, the bad day, the gallery
of every state, and, from the local dashboard (`RALPH_SHOTS_DASHBOARD`,
default `http://127.0.0.1:8791`), what the demo does not serve: a ticket and
a PR in full and the PR's diff, on the factory's own public repository
(`RALPH_SHOTS_TICKET`, `RALPH_SHOTS_PULL`). A dashboard shot is cropped to
the page and the side panel, so the Projects rail and the sidebar, which name
every project on the machine, never reach an image. The PNGs go to the
folder you name, never under `public/`. One page that fails to draw is
reported at the end and does not stop the rest.

| Shot | Page | Used in | What must show |
| --- | --- | --- | --- |
| `factory` (+ `-1440`) | `/factory` | Hero | All projects, agents at work |
| `backlog` (+ `-1440`) | `/p/storefront/backlog`, By spec | How a ticket ships | The spec tree: shipped, in-flight and ready tickets under their specs |
| `review-backlog` | `/p/acme-shop/backlog`, By state | Review what it shipped (left) | For you, Ready now, and In flight with a loop holding a ticket |
| `review-pulls` | `/p/storefront/backlog`, side panel on Pull requests | Review what it shipped (right) | Open PRs with their diffstats: the coders' own and the standing ones |
| `review-loop` | `/p/acme-shop/loops/ralph` | Not on the page now | The "Now · Phase" strip, the stat tiles and the issues table |

Retake them when the dashboard's look changes, or when a page a shot shows
changes layout (a clip is in CSS pixels of a 1440x900 viewport, so a moved
panel shifts out of frame). After a retake, open each image and check:

- The crop still frames what the table says; adjust `clip` if not.
- No error banner is in frame. `review-loop` starts below the loop page's
  header because the demo shows a "NotInDemo" banner there; once that is fixed,
  the crop can start at the header (`y` about 76) to include the loop's name.
- The simulation had time to work: In flight shows a row, the loop shows a
  phase. Rerun the one shot if not; the demo is a live simulation and its state
  differs from run to run.
- Only the demo's fictional projects appear (storefront, acme-shop and their
  siblings), never a real project or client name. The gallery's `5x-live-*`
  shots are the one exception: they show the factory's own public repository
  from the local dashboard. Read every title in them before you publish one.

The animated agent windows in `src/agents.tsx` and the run timeline in
`src/flow.tsx` are drawn, not screenshots: the windows use the crew cards'
fictional tickets, and the timeline is the real PR #149 run, so those need no
retake.

## Deploy

Not git-linked. Build, then deploy the folder to the `fresnel-factory` project
(the build empties `dist/`, so link it again each time):

```bash
bun run site:build
cp dashboard/site/vercel.json dashboard/site/dist/
cd dashboard/site/dist
vercel link --yes --project fresnel-factory
vercel deploy --prod
```

`vercel.json` redirects the demo's old paths (`/factory`, `/p/...` and the
shell's other top-level pages, as in `dashboard/routes.ts`), which
lived on this domain before the landing page, to the demo.
