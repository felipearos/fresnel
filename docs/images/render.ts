/**
 * The README's cards, rendered from a committed snapshot.
 *
 * `bun run docs:images` turns `data.json` into the PNGs beside it. The numbers
 * live only in `data.json`, and the look only in this file, so a restyle
 * reruns this script and gets the same numbers back, and a new snapshot edits
 * `data.json` and gets the same look. Never hand-edit a PNG.
 *
 * Each card is an HTML page drawn at 1200×1200 and screenshotted with the
 * chromium Playwright's cache holds (`dashboard/e2e-chromium.ts`). Fonts come
 * from Google Fonts; the script waits for them before each shot.
 *
 *   bun docs/images/render.ts            every card
 *   bun docs/images/render.ts numbers    one card, by name
 *   bun docs/images/render.ts --html     write the .html pages instead, to iterate on a design in a browser
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { findChromium } from "../../dashboard/e2e-chromium";

export type Snapshot = {
  asOf: string;
  since: string;
  total: number;
  months: { label: string; merged: number }[];
  current: { label: string; merged: number; projected: number; projection: string };
  projects: { name: string; merged: number }[];
  coders: { name: string; merged: number }[];
  hours: { timezone: string; workday: [number, number]; merged: number[]; weekendShare: number };
  qodo: {
    window: string;
    prsReviewed: number;
    findings: number;
    fixed: number;
    actionRequired: number;
    security: { found: number; fixed: number };
    categories: { name: string; count: number }[];
  };
};

const SIZE = 1200;
const REPO = "github.com/<br>felipearos/fresnel";

const BASE_CSS = `
:root { --bg:#0b0b0c; --panel:#141416; --line:#26262a; --text:#ededee; --muted:#8b8b92; --accent:#7c9cff; --dim:#3b4670; --gate:#4fd1a5; --warn:#f2b866; }
* { box-sizing:border-box; margin:0; padding:0; }
body { width:${SIZE}px; height:${SIZE}px; background:var(--bg); color:var(--text); font-family:Inter, sans-serif; padding:88px 96px; display:flex; flex-direction:column; }
.kicker { font-family:'JetBrains Mono', monospace; font-size:22px; color:var(--muted); letter-spacing:.08em; text-transform:uppercase; }
.big { font-size:200px; font-weight:800; letter-spacing:-.04em; line-height:1; margin-top:28px; }
.sub { font-size:40px; font-weight:500; margin-top:14px; }
.sub span { color:var(--muted); }
h1 { font-size:60px; font-weight:800; letter-spacing:-.02em; margin-top:16px; line-height:1.05; }
.mono { font-family:'JetBrains Mono', monospace; }
.foot { margin-top:auto; display:flex; justify-content:space-between; align-items:flex-end; gap:32px; }
.note { font-size:20px; color:var(--muted); line-height:1.25; }
.repo { font-family:'JetBrains Mono', monospace; font-size:22px; color:var(--muted); text-align:right; flex-shrink:0; }
`;

function page(css: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;600&display=swap" rel="stylesheet">
<style>${BASE_CSS}${css}</style></head><body>${body}</body></html>`;
}

const pct = (value: number, max: number) => `${((100 * value) / max).toFixed(1)}%`;
const n = (value: number) => value.toLocaleString("en-US");
const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Every card, by the PNG name it renders to. */
export const CARDS: Record<string, (d: Snapshot) => string> = {
  numbers: (d) => {
    const max = Math.max(d.current.projected, ...d.months.map((m) => m.merged));
    const cols = d.months
      .map((m) => `<div class="col"><div class="val">${n(m.merged)}</div><div class="bar" style="height:${pct(m.merged, max)}"></div></div>`)
      .join("");
    const projected = `<div class="col"><div class="val proj">~${n(d.current.projected)}</div><div class="bar projbar" style="height:${pct(d.current.projected, max)}"><div class="now">${n(d.current.merged)}</div><div class="bar" style="height:${pct(d.current.merged, d.current.projected)}"></div></div></div>`;
    const labels = [...d.months.map((m) => `<div>${m.label}</div>`), `<div>${d.current.label} <i>${n(d.current.merged)} so far</i></div>`].join("");
    const projects = d.projects.map((p) => `<div class="p"><b>${n(p.merged)}</b><span>${p.name}</span></div>`).join("");
    return page(
      `.chart { margin-top:70px; display:flex; align-items:flex-end; gap:36px; height:330px; border-bottom:1px solid var(--line); padding:0 8px; }
.col { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:flex-end; height:100%; }
.val { font-family:'JetBrains Mono', monospace; font-size:26px; font-weight:600; margin-bottom:12px; }
.val.proj { color:var(--muted); }
.bar { width:100%; border-radius:10px 10px 0 0; background:var(--accent); }
.projbar { background:transparent; border:2px dashed #4a5a8f; border-bottom:none; display:flex; flex-direction:column; justify-content:flex-end; }
.now { font-family:'JetBrains Mono', monospace; font-size:26px; font-weight:600; text-align:center; margin-bottom:10px; }
.labels { display:flex; gap:36px; padding:16px 8px 0; }
.labels div { flex:1; text-align:center; font-size:24px; color:var(--muted); }
.labels i { font-style:normal; display:block; font-size:18px; }
.projnote { margin-top:18px; font-size:20px; color:var(--muted); text-align:right; }
.projects { display:flex; gap:44px; }
.p b { display:block; font-family:'JetBrains Mono', monospace; font-size:34px; font-weight:600; }
.p span { font-size:22px; color:var(--muted); }`,
      `<div class="kicker">Fresnel · since ${day(d.since)}</div>
<div class="big">${n(d.total)}</div>
<div class="sub">tickets merged by agents <span>· ${d.projects.length} codebases</span></div>
<div class="chart">${cols}${projected}</div>
<div class="labels">${labels}</div>
<div class="projnote">Projection: ${d.current.projection}. As of ${day(d.asOf)}.</div>
<div class="foot"><div class="projects">${projects}</div><div class="repo">${REPO}</div></div>`,
    );
  },

  crew: () =>
    page(
      `.flow { margin-top:56px; display:flex; flex-direction:column; }
.step { display:flex; align-items:center; gap:22px; background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:20px 26px; }
.step .who { font-family:'JetBrains Mono', monospace; font-size:20px; color:var(--accent); width:150px; flex-shrink:0; }
.step .what { font-size:26px; font-weight:500; }
.step .what span { color:var(--muted); font-weight:400; }
.step.gate { border-color:#245c4a; } .step.gate .who { color:var(--gate); }
.step.you { border-color:#5c4a24; } .step.you .who { color:var(--warn); }
.arrow { height:22px; margin-left:100px; border-left:2px solid var(--line); }
.side { margin-top:40px; display:grid; grid-template-columns:repeat(3,1fr); gap:18px; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:20px 22px; }
.card .who { font-family:'JetBrains Mono', monospace; font-size:20px; color:var(--accent); }
.card .what { font-size:22px; margin-top:8px; line-height:1.3; }
.chips { display:flex; gap:12px; align-items:center; }
.chips .l { font-size:20px; color:var(--muted); margin-right:4px; }
.chip { font-family:'JetBrains Mono', monospace; font-size:20px; border:1px solid var(--line); border-radius:999px; padding:8px 16px; }
.legend { display:flex; gap:22px; font-size:19px; color:var(--muted); }
.dot { display:inline-block; width:12px; height:12px; border-radius:3px; margin-right:8px; vertical-align:middle; }`,
      `<div class="kicker">Fresnel · how a ticket ships</div>
<h1>Not one agent in a loop.<br>A crew with one job each.</h1>
<div class="flow">
<div class="step you"><div class="who">me</div><div class="what">Decide what's worth building <span>· file the issue</span></div></div><div class="arrow"></div>
<div class="step"><div class="who">triager</div><div class="what">Turns it into a buildable ticket <span>· or says why not</span></div></div><div class="arrow"></div>
<div class="step"><div class="who">coder</div><div class="what">Claims it, plans, writes code + tests <span>· routed by difficulty</span></div></div><div class="arrow"></div>
<div class="step gate"><div class="who">gates</div><div class="what">3 self-reviews · typecheck · lint · tests · CI</div></div><div class="arrow"></div>
<div class="step gate"><div class="who">review</div><div class="what">Reviews the exact final commit <span>· valid findings get fixed</span></div></div><div class="arrow"></div>
<div class="step"><div class="who">merge</div><div class="what">Only when clean <span>· disputed twice, it waits for me</span></div></div>
</div>
<div class="side">
<div class="card"><div class="who">ci-doctor</div><div class="what">Watches main and repairs what breaks it</div></div>
<div class="card"><div class="who">pr-medic</div><div class="what">Gets red pull requests back to green</div></div>
<div class="card"><div class="who">sentinel</div><div class="what">Turns production errors into new tickets</div></div>
</div>
<div class="foot"><div class="chips"><span class="l">Each stage runs on</span><span class="chip">Claude Code</span><span class="chip">Codex</span><span class="chip">OpenCode</span></div>
<div class="legend"><span><i class="dot" style="background:var(--warn)"></i>human</span><span><i class="dot" style="background:var(--gate)"></i>gate</span></div></div>`,
    ),

  coders: (d) => {
    const max = Math.max(...d.coders.map((c) => c.merged));
    const rows = d.coders
      .map((c) => `<div class="row"><div class="n mono">${c.name}</div><div class="track"><div class="fill" style="width:${pct(c.merged, max)}"></div></div><div class="v mono">${n(c.merged)}</div></div>`)
      .join("");
    // Six rows fit at full size; past that the rows shrink so the list still
    // ends above the footnote instead of running off the card.
    const compact = d.coders.length > 6;
    const [top, gap, bar, font] = compact ? [48, 14, 28, 24] : [72, 26, 44, 30];
    return page(
      `.rows { margin-top:${top}px; display:flex; flex-direction:column; gap:${gap}px; }
.row { display:flex; align-items:center; gap:28px; }
.n { width:120px; font-size:${font}px; color:var(--accent); }
.track { flex:1; height:${bar}px; background:var(--panel); border-radius:8px; overflow:hidden; }
.fill { height:100%; background:var(--accent); border-radius:8px; }
.v { width:80px; text-align:right; font-size:${font}px; font-weight:600; }`,
      `<div class="kicker">Fresnel · the coders</div>
<div class="big">${d.coders.length}</div>
<div class="sub">coding agents <span>· one backlog, never the same ticket</span></div>
<div class="rows">${rows}</div>
<div class="foot"><div class="note">Tickets merged per coder since ${day(d.since)}.<br>Each claims under a lease; a triager, CI doctor, PR medic<br>and sentinel work alongside them.</div><div class="repo">${REPO}</div></div>`,
    );
  },

  hours: (d) => {
    const [start, end] = d.hours.workday;
    const off = (h: number) => h < start || h >= end;
    const max = Math.max(...d.hours.merged);
    const total = d.hours.merged.reduce((a, b) => a + b, 0);
    const outside = d.hours.merged.reduce((a, v, h) => a + (off(h) ? v : 0), 0);
    const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
    const bars = d.hours.merged.map((v, h) => `<div class="c"><div class="b${off(h) ? " off" : ""}" style="height:${pct(v, max)}"></div></div>`).join("");
    const labels = d.hours.merged.map((_, h) => `<div>${h % 3 === 0 ? String(h).padStart(2, "0") : ""}</div>`).join("");
    return page(
      `.chart { margin-top:80px; height:380px; display:flex; align-items:flex-end; gap:8px; border-bottom:1px solid var(--line); }
.c { flex:1; height:100%; display:flex; align-items:flex-end; }
.b { width:100%; background:var(--dim); border-radius:6px 6px 0 0; }
.b.off { background:var(--accent); }
.lab { display:flex; gap:8px; margin-top:14px; }
.lab div { flex:1; font-family:'JetBrains Mono', monospace; font-size:18px; color:var(--muted); }
.leg { margin-top:28px; display:flex; gap:34px; font-size:22px; color:var(--muted); }
.dot { display:inline-block; width:14px; height:14px; border-radius:3px; margin-right:10px; vertical-align:middle; }`,
      `<div class="kicker">Fresnel · when tickets merge</div>
<div class="big">${Math.round((100 * outside) / total)}%</div>
<div class="sub">merged outside working hours <span>· it never clocks out</span></div>
<div class="chart">${bars}</div><div class="lab">${labels}</div>
<div class="leg"><span><i class="dot" style="background:var(--accent)"></i>${hh(end)}–${hh(start)} · ${n(outside)} tickets</span><span><i class="dot" style="background:var(--dim)"></i>${hh(start)}–${hh(end)} · ${n(total - outside)}</span></div>
<div class="foot"><div class="note">${n(total)} tickets by hour merged, local time (${d.hours.timezone}).<br>${d.hours.weekendShare}% landed on weekends.</div><div class="repo">${REPO}</div></div>`,
    );
  },

  qodo: (d) => {
    const q = d.qodo;
    const max = Math.max(...q.categories.map((c) => c.count));
    const cats = q.categories
      .map((c) => `<div class="r"><div class="n">${c.name}</div><div class="t"><div class="f" style="width:${pct(c.count, max)}"></div></div><div class="v">${n(c.count)}</div></div>`)
      .join("");
    return page(
      `.grid { margin-top:72px; display:grid; grid-template-columns:repeat(3,1fr); gap:20px; }
.card { background:var(--panel); border:1px solid var(--line); border-radius:14px; padding:26px; }
.card b { display:block; font-family:'JetBrains Mono', monospace; font-size:54px; font-weight:600; }
.card span { display:block; font-size:22px; color:var(--muted); margin-top:6px; line-height:1.3; }
.card.g b { color:var(--gate); } .card.w b { color:var(--warn); }
.cats { margin-top:44px; display:flex; flex-direction:column; gap:16px; }
.r { display:flex; align-items:center; gap:22px; }
.r .n { width:220px; font-size:24px; color:var(--muted); }
.r .t { flex:1; height:26px; background:var(--panel); border-radius:6px; overflow:hidden; }
.r .f { height:100%; background:var(--accent); border-radius:6px; }
.r .v { width:60px; text-align:right; font-family:'JetBrains Mono', monospace; font-size:24px; }`,
      `<div class="kicker">Fresnel · the review gate</div>
<div class="big">${Math.round((100 * q.fixed) / q.findings)}%</div>
<div class="sub">of Qodo's findings fixed <span>· ${n(q.fixed)} of ${n(q.findings)}</span></div>
<div class="grid">
<div class="card"><b>${q.prsReviewed}</b><span>PRs reviewed<br>by Qodo</span></div>
<div class="card w"><b>${q.actionRequired}</b><span>"action required"<br>findings</span></div>
<div class="card g"><b>${q.security.fixed}/${q.security.found}</b><span>security findings<br>fixed</span></div>
</div>
<div class="cats">${cats}</div>
<div class="foot"><div class="note">Every merged PR on the factory's own repo, ${q.window}.<br>Fixed = marked implemented by Qodo's re-review.</div><div class="repo">${REPO}</div></div>`,
    );
  },
};

async function main(args: string[]): Promise<number> {
  const dir = import.meta.dirname;
  const data = JSON.parse(readFileSync(join(dir, "data.json"), "utf8")) as Snapshot;
  const htmlOnly = args.includes("--html");
  const names = args.filter((a) => !a.startsWith("--"));
  const unknown = names.filter((name) => !(name in CARDS));
  if (unknown.length > 0) {
    console.error(`no card named ${unknown.join(", ")}; cards: ${Object.keys(CARDS).join(", ")}`);
    return 2;
  }
  const chosen = names.length > 0 ? names : Object.keys(CARDS);

  if (htmlOnly) {
    for (const name of chosen) writeFileSync(join(dir, `${name}.html`), CARDS[name]!(data));
    console.log(`wrote ${chosen.map((c) => `${c}.html`).join(", ")} (not committed; delete when done)`);
    return 0;
  }

  const executablePath = findChromium();
  if (!executablePath) {
    console.error("no chromium in Playwright's cache: run `bun x playwright-core install chromium` once");
    return 1;
  }
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
    for (const name of chosen) {
      await page.setContent(CARDS[name]!(data), { waitUntil: "networkidle" });
      // A fallback font would change the PNG without any change here or in
      // data.json, so a card whose fonts did not load is refused, not saved.
      const loaded = await page.evaluate(async () => {
        // A face downloads only when something asks for it, so ask for one of
        // each family before checking, rather than for whatever this card used.
        const faces = ["400 20px Inter", "800 20px Inter", "400 20px 'JetBrains Mono'"];
        await Promise.all(faces.map((face) => document.fonts.load(face).catch(() => [])));
        await document.fonts.ready;
        return faces.every((face) => document.fonts.check(face));
      });
      if (!loaded) throw new Error(`${name}: Inter or JetBrains Mono did not load from Google Fonts; refusing to render with a fallback`);
      await page.screenshot({ path: join(dir, `${name}.png`) });
      console.log(`docs/images/${name}.png`);
    }
  } finally {
    await browser.close();
  }
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
