import { ArrowRight, CodeXml as SourceIcon, Menu, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { HEADLINES } from "./numbers";

/** The playable demo: a separate deployment, so the landing page can stay static. */
export const DEMO_URL = "https://fresnel-demo.vercel.app";
export const REPO_URL = "https://github.com/felipearos/fresnel";
/** The docs page: its own HTML entry (`docs/index.html`), so the trailing slash is part of the address. */
export const DOCS_URL = "/docs/";

export { SourceIcon };

/** The repository's star count, or null until GitHub answers (and for good when it does not). */
function useStars(): number | null {
  const [stars, setStars] = useState<number | null>(null);
  useEffect(() => {
    const key = "fresnel-stars";
    // One request per tab: GitHub allows an anonymous address 60 an hour.
    try {
      const cached = Number(sessionStorage.getItem(key));
      if (cached > 0) return setStars(cached);
    } catch {}
    const controller = new AbortController();
    fetch("https://api.github.com/repos/felipearos/fresnel", { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((repo: { stargazers_count?: unknown } | null) => {
        const count = repo?.stargazers_count;
        if (typeof count !== "number") return;
        setStars(count);
        try {
          sessionStorage.setItem(key, String(count));
        } catch {}
      })
      // Offline, rate-limited or blocked: the button still links to the repository.
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return stars;
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** "Star" with the live count, linking to the repository, where the star itself is given. */
export function StarButton({ className, size = "sm" }: { className?: string; size?: "sm" | "lg" }) {
  const stars = useStars();
  return (
    <Button asChild variant="secondary" size={size} className={className}>
      <a href={REPO_URL} aria-label={stars === null ? "Star Fresnel on GitHub" : `Star Fresnel on GitHub, ${stars} stars`}>
        <Star className="size-4 text-warn" /> {size === "lg" ? "Star on GitHub" : "Star"}
        {stars !== null && stars > 0 && (
          <span className="border-l border-border pl-2 font-mono text-[12px] text-muted-foreground tabular-nums">
            {compact.format(stars)}
          </span>
        )}
      </a>
    </Button>
  );
}

export function Logo() {
  return (
    <a href="/" className="flex items-center gap-2 text-[15px] font-medium tracking-tight text-foreground">
      <img src="/favicon.svg" alt="" className="size-5" />
      Fresnel
    </a>
  );
}

// Rooted at "/" so the same links work from the docs page.
const NAV_LINKS = [
  { label: "Crew", href: "/#crew" },
  { label: "How it ships", href: "/#pipeline" },
  { label: "Numbers", href: "/#numbers" },
  { label: "Runners", href: "/#runners" },
  { label: "Docs", href: DOCS_URL },
  { label: "GitHub", href: REPO_URL },
];

function MobileMenu() {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Open menu">
          <Menu className="size-4" />
        </Button>
      </SheetTrigger>
      <SheetContent side="top" className="px-4 pt-3 pb-5">
        <SheetTitle className="flex h-8 items-center gap-2 text-[15px] font-medium tracking-tight">
          <img src="/favicon.svg" alt="" className="size-5" />
          Fresnel
        </SheetTitle>
        <SheetDescription className="sr-only">Sections of the site, the docs, the demo and the source.</SheetDescription>
        <nav className="mt-4 flex flex-col">
          {NAV_LINKS.map(({ label, href }) => (
            <SheetClose asChild key={label}>
              <a
                href={href}
                className="flex h-12 items-center justify-between border-b border-border/60 text-[17px] tracking-tight text-foreground"
              >
                {label}
                <ArrowRight className="size-4 text-muted-foreground" />
              </a>
            </SheetClose>
          ))}
        </nav>
        <Button asChild size="lg" className="mt-5 w-full">
          <a href={DEMO_URL}>
            Try the demo <ArrowRight className="size-4" />
          </a>
        </Button>
        <StarButton size="lg" className="mt-2 w-full" />
      </SheetContent>
    </Sheet>
  );
}

/** `current` marks the page the reader is on, for the pages that are not the landing page. */
export function Nav({ current }: { current?: string }) {
  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/70 backdrop-blur-xl">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-8">
          <Logo />
          <nav className="hidden items-center gap-6 text-[13px] text-muted-foreground md:flex">
            {NAV_LINKS.map(({ label, href }) => (
              <a
                key={label}
                className={"transition-colors hover:text-foreground" + (label === current ? " text-foreground" : "")}
                aria-current={label === current ? "page" : undefined}
                href={href}
              >
                {label}
              </a>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-2">
          <StarButton className="hidden sm:inline-flex" />
          <Button asChild size="sm">
            <a href={DEMO_URL}>Open demo</a>
          </Button>
          <MobileMenu />
        </div>
      </div>
    </header>
  );
}

const FOOTER = [
  {
    title: "Product",
    links: [
      { label: "Playable demo", href: DEMO_URL },
      { label: "The factory view", href: `${DEMO_URL}/factory` },
      { label: "A backlog in motion", href: `${DEMO_URL}/p/acme-shop/backlog` },
    ],
  },
  {
    title: "Overview",
    links: [
      { label: "The crew", href: "/#crew" },
      { label: "How a ticket ships", href: "/#pipeline" },
      { label: "Where judgment stays", href: "/#judgment" },
      { label: "In production", href: "/#numbers" },
      { label: "Runners and trackers", href: "/#runners" },
    ],
  },
  {
    title: "Source",
    links: [
      { label: "Install guide", href: DOCS_URL },
      { label: "GitHub", href: REPO_URL },
      { label: "Operations manual", href: `${REPO_URL}/blob/main/docs/operations.md` },
      { label: "Adding an agent", href: `${REPO_URL}/blob/main/docs/adding-an-agent.md` },
      { label: "MIT license", href: `${REPO_URL}/blob/main/LICENSE` },
    ],
  },
];

export function Footer() {
  return (
    <footer className="border-t border-border/60">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div>
          <Logo />
          <p className="mt-4 max-w-xs text-[13px] leading-relaxed text-muted-foreground">
            A software factory. Named after the lens that lets a lighthouse be seen for miles.
          </p>
        </div>
        <div className="col-span-1 grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 md:col-span-3">
          {FOOTER.map(({ title, links }) => (
            <nav key={title} aria-label={title}>
              <h3 className="text-[13px] font-medium text-foreground">{title}</h3>
              <ul className="mt-4 flex flex-col gap-2.5 text-[13px] text-muted-foreground">
                {links.map(({ label, href }) => (
                  <li key={label}>
                    <a className="transition-colors hover:text-foreground" href={href}>
                      {label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
      <div className="border-t border-border/60">
        <div className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-6 text-[12px] text-muted-foreground sm:flex-row sm:justify-between sm:px-6">
          <span>Figures are a snapshot taken on {HEADLINES.asOf}.</span>
          <span>Open source under the MIT license.</span>
        </div>
      </div>
    </footer>
  );
}
