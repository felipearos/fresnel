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
  and the step's "Copy for agent" prompt in `src/docs-prompts.ts`. "Copy page"
  is the guide as Markdown, read off the rendered page by
  `src/docs-markdown.ts`.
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
  is rendered from the hero by `scripts/og-image.ts`.
- `ITERATE.md` is the brief an agent follows to keep improving the page.

## Screenshots

Every image in `public/shots/` is a real screen of the demo, taken by
`scripts/shots.ts`. Retake them with that script, never by hand, so each crop
stays the same; edit its `SHOTS` list to add or move one.

```bash
bun dashboard/site/scripts/shots.ts                 # every shot, from the live demo
bun dashboard/site/scripts/shots.ts review-loop     # one shot, by name
RALPH_SHOTS_BASE=http://127.0.0.1:8795 bun dashboard/site/scripts/shots.ts   # from `bun run dashboard:demo`
```

| Shot | Page | Used in | What must show |
| --- | --- | --- | --- |
| `factory` (+ `-1440`) | `/factory` | Hero | All projects, agents at work |
| `backlog` (+ `-1440`) | `/p/acme-shop/backlog`, By spec | How a ticket ships | The spec tree with ready tickets |
| `review-backlog` | `/p/acme-shop/backlog`, By state | Review what it shipped (left) | For you, Ready now, and In flight with a loop holding a ticket |
| `review-pulls` | local dashboard, `/p/software-factory/backlog`, side panel on Pull requests | Review what it shipped (right) | Open PRs with their diffstats; only the factory's own repo |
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
- Only the demo's fictional projects appear (acme-shop and its siblings), never
  a real project or client name. `review-pulls` is the one exception: it shows
  the factory's own public repo from the local dashboard (the demo does not
  serve the side panel yet), cropped to the panel. Read every PR title in it
  before you commit, and move it to the demo once the demo has the panel.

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
