/**
 * No control sits inside a link, pinned statically (#617).
 *
 * A button or a link inside a link is invalid HTML: the outer link is named by
 * all the text it holds, and assistive technology may not offer the inner
 * control at all. This parses every UI component with the TypeScript compiler
 * and reports each control written under a link's children, also through a
 * condition, a `.map` callback or JSX handed to a descendant as a prop.
 *
 * Only descendants of a link count, so `<Button asChild><Link/></Button>`, one
 * link drawn as a button, passes. Known limit: a control drawn by another
 * component inside the link is not seen, since syntax does not say what that
 * component renders.
 *
 * It also pins that no live region in `ui/app.tsx` holds the loop cards: each
 * poll changes their text, and a screen reader would read it all out. The same
 * limit applies.
 *
 * It lives here, not under `ui/`, because it needs node's fs and the UI
 * program deliberately carries no node types.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const UI_DIR = join(import.meta.dirname, "ui");

const LINKS = new Set(["a", "Link", "RouterLink", "InAppLink", "NavLink", "PageNavLink"]);
const CONTROLS = new Set([...LINKS, "button", "Button", "TalkButton", "Talk"]);
const LIVE_ROLES = new Set(["alert", "log", "status"]);
const LOOP_CARDS = new Set(["AgentCard", "LoopCard", "SidebarLoop"]);

const HINT = "use LinkCard from ui/link-card.tsx, which keeps the controls beside the link";

/** Every non-test `.tsx` source under the UI directory, as a path relative to it. */
function uiSources(dir: string = UI_DIR): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...uiSources(path));
    else if (entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) out.push(relative(UI_DIR, path));
  }
  return out.sort();
}

const parse = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Every element of a source, depth first. */
function elements(source: ts.SourceFile): ts.JsxOpeningLikeElement[] {
  const out: ts.JsxOpeningLikeElement[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningLikeElement(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

const tag = (element: ts.JsxOpeningLikeElement): string => element.tagName.getText();

/** Whether an element sits under the children of one that `outer` accepts. An element's own props are not its children. */
function isUnder(element: ts.JsxOpeningLikeElement, outer: (element: ts.JsxOpeningLikeElement) => boolean): boolean {
  for (let node: ts.Node = element; !ts.isSourceFile(node); node = node.parent) {
    if (ts.isJsxElement(node.parent) && node !== node.parent.openingElement && outer(node.parent.openingElement)) return true;
  }
  return false;
}

/** Every element tagged one of `inner` under one that `outer` accepts, as `file:line`. */
const nested = (source: ts.SourceFile, inner: Set<string>, outer: (element: ts.JsxOpeningLikeElement) => boolean): string[] =>
  elements(source)
    .filter((element) => inner.has(tag(element)) && isUnder(element, outer))
    .map((element) => `${source.fileName}:${source.getLineAndCharacterOfPosition(element.getStart(source)).line + 1}`);

/** Whether an element announces its changes: any `aria-live`, or a literal role that implies it. */
const isLiveRegion = (element: ts.JsxOpeningLikeElement): boolean =>
  element.attributes.properties.some((attribute) => {
    if (!ts.isJsxAttribute(attribute)) return false;
    const name = attribute.name.getText();
    if (name === "aria-live") return true;
    const value = attribute.initializer && ts.isJsxExpression(attribute.initializer) ? attribute.initializer.expression : attribute.initializer;
    return name === "role" && value !== undefined && ts.isStringLiteralLike(value) && LIVE_ROLES.has(value.text);
  });

const controlsInLinks = (source: ts.SourceFile): string[] => nested(source, CONTROLS, (element) => LINKS.has(tag(element)));
const cardsInLiveRegions = (source: ts.SourceFile): string[] => nested(source, LOOP_CARDS, isLiveRegion);

const report = (text: string): string[] => controlsInLinks(parse("fixture.tsx", text));
const reportLive = (text: string): string[] => cardsInLiveRegions(parse("fixture.tsx", text));

describe("card link guard fixtures: the check fires", () => {
  it("reports the inner element, by file and line", () => {
    expect(report(`const V = () => (\n  <Link to="/x">\n    <div><button>Stop</button></div>\n  </Link>\n);`)).toEqual(["fixture.tsx:3"]);
  });

  it.each([...LINKS])("reports a control in <%s>", (link) => {
    expect(report(`const V = () => <${link}><Button>Stop</Button></${link}>;`)).toHaveLength(1);
  });

  it.each([...CONTROLS])("reports <%s> in a link", (control) => {
    expect(report(`const V = () => <InAppLink><${control} /></InAppLink>;`)).toHaveLength(1);
  });

  it("reports a control behind a condition, a ternary or a map", () => {
    expect(report(`const V = () => <a>{on && <Button />}</a>;`)).toHaveLength(1);
    expect(report(`const V = () => <a>{on ? <Button /> : <><Talk /></>}</a>;`)).toHaveLength(2);
    expect(report(`const V = () => <a>{rows.map((row) => { return <Button key={row} />; })}</a>;`)).toHaveLength(1);
  });

  it("reports a control handed to a descendant as a prop", () => {
    expect(report(`const V = () => <a><Box action={<TalkButton />}>x</Box></a>;`)).toHaveLength(1);
    expect(report(`const V = () => <a><Box action={<TalkButton />} /></a>;`)).toHaveLength(1);
  });

  it.each([...LIVE_ROLES])("reports a loop card under the role %s", (role) => {
    expect(reportLive(`const V = () => <div role="${role}"><LoopCard /></div>;`)).toHaveLength(1);
  });

  it("reports a loop card in a live region", () => {
    expect(reportLive(`const V = () => (\n  <div aria-live="polite">\n    {loops.map((loop) => <AgentCard key={loop} />)}\n  </div>\n);`)).toEqual(["fixture.tsx:3"]);
    expect(reportLive(`const V = () => <div role={"status"}><SidebarLoop /></div>;`)).toHaveLength(1);
  });
});

describe("card link guard fixtures: what must not be reported", () => {
  it("passes a link inside a button slot", () => {
    expect(report(`const V = () => <Button asChild><Link to="/x">Open</Link></Button>;`)).toEqual([]);
  });

  it("passes a control beside a link", () => {
    expect(report(`const V = () => <LinkCard href="/x"><Link to="/x">Name</Link><TalkButton /></LinkCard>;`)).toEqual([]);
  });

  it("passes the words in a comment or a string", () => {
    expect(report(`const V = () => <a>{/* <button /> */}{"<button />"}</a>;`)).toEqual([]);
  });

  it("passes a loop card beside a live region or under another role", () => {
    expect(reportLive(`const V = () => <div role="list"><p role="status">2 loops</p><AgentCard /></div>;`)).toEqual([]);
  });
});

describe("card link guard over the real UI sources", () => {
  const sources = uiSources().map((file) => parse(file, readFileSync(join(UI_DIR, file), "utf8")));

  it("finds the sources it guards", () => {
    expect(sources.length).toBeGreaterThan(50);
    expect(sources.flatMap(elements).filter((element) => LINKS.has(tag(element))).length).toBeGreaterThan(0);
  });

  it("nests no control in a link", () => {
    expect(sources.flatMap(controlsInLinks), `a control inside a link; ${HINT}`).toEqual([]);
  });

  it("puts no loop card in a live region", () => {
    const app = sources.find((source) => source.fileName === "app.tsx");
    expect(app, "ui/app.tsx is gone; point this check at the loop cards' new home").toBeDefined();
    const tags = new Set(elements(app!).map(tag));
    expect([...LOOP_CARDS].filter((card) => !tags.has(card)), "not drawn in ui/app.tsx any more; update LOOP_CARDS").toEqual([]);
    expect(cardsInLiveRegions(app!), "a loop card inside an aria-live region is read out on every poll; announce a short status beside it instead").toEqual([]);
  });
});
