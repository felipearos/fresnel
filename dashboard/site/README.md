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
