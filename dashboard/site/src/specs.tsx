import { ArrowRight, Plus, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

/**
 * A row of feature names under a section; each opens a "tech specs" panel from
 * the right with a description, a small preview and the settings behind it.
 * Every property names something real in the repo (README.md, docs/operations.md).
 */

export type Spec = {
  name: string;
  icon: LucideIcon;
  description: string;
  preview: { title: string; meta: string[]; body: string };
  previewLabel: string;
  properties: [string, string][];
};

function SpecPanel({ spec }: { spec: Spec }) {
  const Icon = spec.icon;
  return (
    <SheetContent side="right" className="w-full overflow-y-auto p-0 sm:max-w-[480px]">
      <div className="border-b border-border px-6 py-4 font-mono text-[11px] tracking-[0.08em] text-muted-foreground uppercase">
        Tech specs
      </div>
      <div className="px-6 pt-8 pb-10">
        <SheetTitle className="text-gradient text-[34px] leading-[1.1] font-semibold tracking-[-0.03em]">{spec.name}</SheetTitle>
        <SheetDescription className="mt-4 text-[14px] leading-relaxed text-muted-foreground">{spec.description}</SheetDescription>

        <div className="mt-8 rounded-lg border border-border bg-background/60 p-3">
          <div className="rounded-md border border-border bg-card p-5">
            <span className="flex size-8 items-center justify-center rounded-md border border-border bg-background/60">
              <Icon className="size-4 text-accent-ink" />
            </span>
            <div className="mt-5 text-[16px] font-medium tracking-tight">{spec.preview.title}</div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {spec.preview.meta.map((item) => (
                <span key={item} className="rounded-full border border-border px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                  {item}
                </span>
              ))}
            </div>
            <p className="mt-4 text-[13px] leading-relaxed text-muted-foreground">{spec.preview.body}</p>
          </div>
        </div>
        <div className="mt-3 font-mono text-[11px] tracking-[0.08em] text-muted-foreground uppercase">{spec.previewLabel}</div>

        <h3 className="mt-10 text-[17px] font-medium tracking-tight">Features and properties</h3>
        <table className="mt-4 w-full border-collapse text-left text-[13px]">
          <thead>
            <tr className="border-y border-border text-muted-foreground">
              <th className="w-[42%] py-2.5 pr-4 font-normal">Property</th>
              <th className="py-2.5 font-normal">Function</th>
            </tr>
          </thead>
          <tbody>
            {spec.properties.map(([property, fn]) => (
              <tr key={property} className="border-b border-border/70 align-top">
                <td className="py-3 pr-4 font-mono text-[12px] text-card-foreground">{property}</td>
                <td className="py-3 text-muted-foreground">{fn}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SheetContent>
  );
}

export function SpecRow({ specs }: { specs: Spec[] }) {
  const half = Math.ceil(specs.length / 2);
  const columns = [specs.slice(0, half), specs.slice(half)];
  return (
    <div className="mt-14 grid gap-6 border-t border-border/60 pt-8 lg:grid-cols-2 lg:gap-16">
      <div className="text-[14px] text-muted-foreground">Features</div>
      <div className="grid grid-cols-2 gap-x-8">
        {columns.map((column, index) => (
          <ul key={index} className={"space-y-2.5 " + (index === 1 ? "border-l border-border/60 pl-8" : "")}>
            {column.map((spec) => (
              <li key={spec.name}>
                <Sheet>
                  <SheetTrigger className="group inline-flex items-center gap-1.5 text-left text-[14px] text-card-foreground/90 transition-colors hover:text-foreground">
                    {spec.name}
                    <Plus className="size-3.5 text-muted-foreground transition-transform group-hover:rotate-90 group-hover:text-foreground" />
                  </SheetTrigger>
                  <SpecPanel spec={spec} />
                </Sheet>
              </li>
            ))}
          </ul>
        ))}
      </div>
    </div>
  );
}

/** The big two-column opener: a title on the left, a lead and a link on the right. */
export function SplitHead({ title, lead, link }: { title: ReactNode; lead: string; link: { href: string; label: string } }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2 lg:gap-16">
      <h2 className="text-gradient text-[34px] leading-[1.05] font-semibold tracking-[-0.03em] sm:text-[52px]">{title}</h2>
      <div>
        <p className="text-[19px] leading-relaxed text-card-foreground/90 sm:text-[21px]">{lead}</p>
        <a
          href={link.href}
          className="mt-6 inline-flex items-center gap-1.5 text-[15px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {link.label} <ArrowRight className="size-4" />
        </a>
      </div>
    </div>
  );
}
