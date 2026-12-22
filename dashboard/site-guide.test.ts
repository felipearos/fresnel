// @vitest-environment node
/**
 * The install guide restates the harness's lists by hand, and a role or a
 * secrets runner added to the harness is easily forgotten there (#624). This
 * holds the page and its "Copy for agent" prompts to the lists themselves.
 *
 * The page is read as text because the root tsconfig compiles no JSX. An
 * extraction that finds nothing throws, so a reworded page cannot pass by
 * leaving nothing to check.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { SECRETS_RUNNERS } from "../loop/project-config";
import { ROLES } from "../roles/roles";
import { AGENT_PROMPTS } from "./site/src/docs-prompts";

// Spelled from the root: `ci/test-scope.ts` selects a test by the files it names.
const PAGE = "dashboard/site/src/docs.tsx";
const EXAMPLE = "examples/.ralph/config.json";

const read = (path: string): string => readFileSync(join(import.meta.dirname, "..", path), "utf8");
const page = read(PAGE);

/** The pattern's first group, or a failure that says what the guide no longer has. */
function extract(text: string, pattern: RegExp, what: string): string {
  const found = pattern.exec(text)?.[1];
  if (!found) throw new Error(`${what} not found: the guide changed shape, so update this test's pattern`);
  return found;
}

const section = (id: string): string =>
  extract(page, new RegExp(`<Section id="${id}"([\\s\\S]*?)</Section>`), `the "${id}" section of ${PAGE}`);

/** Name and meaning of every row in the section's `<Fields>` tables. */
function rows(id: string): Map<string, string> {
  const tables = [...section(id).matchAll(/<Fields\s+rows=\{\[([\s\S]*?)\n\s*\]\}/g)].map((table) => table[1]!);
  const found = tables.flatMap((table) =>
    [...table.matchAll(/\[\s*"([^"]+)",\s*"([^"]+)",?\s*\]/g)].map((row): [string, string] => [row[1]!, row[2]!]),
  );
  if (found.length === 0) throw new Error(`no <Fields> rows found in the "${id}" section of ${PAGE}`);
  return new Map(found);
}

function promptPart(id: string, pattern: RegExp, what: string): string {
  return extract(AGENT_PROMPTS[id] ?? "", pattern, `${what} in the "${id}" prompt`);
}

/** The names `text` lacks as whole words; case aside, since prose says "1Password". */
const missing = (names: readonly string[], text: string): string[] =>
  names.filter((name) => !new RegExp(`(?<![\\w-])${name}(?![\\w-])`, "i").test(text));

describe("the install guide", () => {
  it("has a crew row for every role", () => {
    const crew = rows("crew");
    expect(ROLES.filter((role) => !crew.has(role)), "roles with no row in the crew table").toEqual([]);
  });

  it("lists every role in the crew prompt", () => {
    const sentence = promptPart("crew", /The roles are ([^.]+)\./, "the sentence that lists the roles");
    expect(missing(ROLES, sentence), "roles the crew prompt does not list").toEqual([]);
  });

  it("names every secrets runner in the secrets.runner row", () => {
    const row = rows("project").get("secrets.runner");
    if (!row) throw new Error(`no "secrets.runner" row in the "project" section of ${PAGE}`);
    expect(missing(SECRETS_RUNNERS, row), "runners the secrets.runner row does not name").toEqual([]);
  });

  it("names every secrets runner in the project prompt", () => {
    const bullet = promptPart("project", /^- `secrets`: (.+)$/m, "the `secrets` bullet");
    expect(missing(SECRETS_RUNNERS, bullet), "runners the project prompt does not name").toEqual([]);
  });

  it("shows the example config as it ships", () => {
    const shown = extract(
      section("project"),
      /<Code label="\.ralph\/config\.json">\{`([\s\S]*?)`\}<\/Code>/,
      `the config.json block in the "project" section of ${PAGE}`,
    );
    expect(JSON.parse(shown)).toEqual(JSON.parse(read(EXAMPLE)));
  });
});
