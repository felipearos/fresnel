# Brief: iterate on the Fresnel landing page

You are improving `dashboard/site/`, the landing page for Fresnel, a "software factory":
a crew of AI coding agents that works a GitHub backlog on its own (triage,
code, review, CI, merge). The page is live at https://fresnel-factory.vercel.app;
the playable demo it sells is at https://fresnel-demo.vercel.app.

## Where things are

- Read `AGENTS.md`, `README.md` and `dashboard/site/README.md` first. The README is the
  source for every fact on the page; `docs/images/data.json` for every number
  (`dashboard/site/src/numbers.tsx` derives them, so never hard-code a figure or date).
- Sections live in `dashboard/site/src/app.tsx`, the small animated scenes in
  `dashboard/site/src/vignettes.tsx`, the charts in `dashboard/site/src/numbers.tsx`.
- UI kit: `dashboard/site/src/components/ui/` and `dashboard/site/src/linear.css` come from the
  Better Design registry's Linear system (MIT). More components install from
  `https://better-design.com/registry/linear/<name>.json` (follow redirects);
  copy the file's `content` and import Radix from the `radix-ui` package.
  Don't add npm dependencies without a strong reason.
- `dashboard/site/public/shots/` holds WebP screenshots of the demo. Take them only
  with `bun dashboard/site/scripts/shots.ts` (see `dashboard/site/README.md`,
  "Screenshots": what each shot must show and how to check a retake).
- Commands: `bun run site:dev`, `bun run site:build`,
  `bun x tsc --noEmit -p dashboard/site`, `bun run lint`,
  `bun x vite preview --config dashboard/site/vite.config.ts --port 4789`.

## Hard rules

- The look is Linear's design language (dark canvas, Inter, tight tracking on
  display type, hairline borders, one indigo accent, soft radial glows).
  Copy the style only: never Linear's text, images, illustrations or logo.
  All copy is original and true to the README; all imagery is Fresnel's own.
- No emojis. Icons come from `lucide-react`.
- Mobile first: 16px side gutter, no horizontal scroll at 390px. Respect
  `prefers-reduced-motion` (vignettes show their end state).
- Keep it a static site. Deploying follows `dashboard/site/README.md`.

## Done so far

Crew and pipeline vignettes, native charts from `data.json`, hero motion and
ticket-flow strip, mobile menu sheet, WebP shots, Open Graph image and meta,
self-hosted fonts, a "Where human judgment stays" section, footer columns,
an install guide at `/docs/` (`src/docs.tsx`).

## Next

1. Fix the demo's "NotInDemo" banner on a fresh loop page, then retake every
   shot with `scripts/shots.ts` (the sidebar changed since `factory` and
   `backlog` were taken) and move `review-loop`'s clip up to include the
   loop's header.
2. Give each vignette's data a typed key (roles and steps carry their own
   vignette) instead of string lookups.

## How to check your work

After each meaningful change: typecheck, lint, build, serve with
`vite preview`, and take full-page screenshots at 1440x900 and 390x844
(scroll first so lazy images load). Check
`document.documentElement.scrollWidth <= innerWidth` at 390px.
