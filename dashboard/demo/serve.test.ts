/**
 * The demo's local server (`serve.ts`): the two pure pieces it rests on. The
 * dev server itself is Vite's; what is ours is the port it reads and the
 * rewrite that lets it serve the shell from outside its root.
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_DEMO_PORT, linkShellOutsideRoot, portFrom } from "./serve";

describe("portFrom", () => {
  it("defaults when unset or empty, and takes any port including 0", () => {
    expect(portFrom(undefined)).toBe(DEFAULT_DEMO_PORT);
    expect(portFrom("")).toBe(DEFAULT_DEMO_PORT);
    expect(portFrom("0")).toBe(0);
    expect(portFrom("8799")).toBe(8799);
  });

  it.each(["-1", "65536", "abc", "80.5"])("refuses %s", (value) => {
    expect(() => portFrom(value)).toThrow(/RALPH_DEMO_PORT must be a port number/);
  });
});

describe("linkShellOutsideRoot", () => {
  it("sends the document's ../ui/ links through /@fs/ and leaves the rest", () => {
    const html = '<link rel="stylesheet" href="../ui/globals.css" />\n<script type="module" src="./boot.ts"></script>\n<script type="module" src="../ui/main.tsx"></script>';
    const linked = linkShellOutsideRoot(html, "/repo/dashboard/ui");
    expect(linked).toContain('href="/@fs/repo/dashboard/ui/globals.css"');
    expect(linked).toContain('src="/@fs/repo/dashboard/ui/main.tsx"');
    expect(linked).toContain('src="./boot.ts"');
    expect(linked).not.toContain("../ui/");
  });
});
