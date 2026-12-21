import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { FrontierForeignBlocker } from "../contracts";
import { ForeignBlockers } from "./foreign-blockers";

const render = (blockers: FrontierForeignBlocker[]): string => renderToStaticMarkup(createElement(ForeignBlockers, { blockers }));

describe("a Blocked row's blockers in another repository", () => {
  it("links each one to its own repository's issue, in a new tab, with its state", () => {
    const html = render([
      { reference: "example-org/infra#15", state: "open" },
      { reference: "example-org/roadmap#4", state: "closed" },
    ]);
    expect(html).toContain('href="https://github.com/example-org/infra/issues/15"');
    expect(html).toContain('href="https://github.com/example-org/roadmap/issues/4"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(">example-org/infra#15</a> (open)");
    expect(html).toContain(">example-org/roadmap#4</a> (closed)");
  });

  it("says why an unreadable one could not be read", () => {
    const html = render([{ reference: "example-org/private#9", state: "unreadable", reason: "not found or no access" }]);
    expect(html).toContain('href="https://github.com/example-org/private/issues/9"');
    expect(html).toContain("unreadable: not found or no access");
  });

  it("leaves a reference it cannot place on GitHub as text, not a guessed link", () => {
    const html = render([{ reference: "OPS-12", state: "open" }]);
    expect(html).not.toContain("href");
    expect(html).toContain("OPS-12");
  });
});
