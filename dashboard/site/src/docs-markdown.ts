/**
 * "Copy page": the install guide as Markdown, read off the rendered article so it cannot drift from what
 * the page says. `docs.tsx` marks the few elements that are not plain prose with `data-md`: `code` (the raw
 * text is in `data-code`), `note`, `link` (a card that is one link) and `skip` (buttons, step numbers).
 */

const PAGE_URL = "https://fresnel-factory.vercel.app/docs";

/** Prose with its inline code, links and emphasis; whitespace collapsed as the browser shows it. */
function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof HTMLElement) || node.dataset.md === "skip" || node.tagName === "svg") return "";
  const text = [...node.childNodes].map(inline).join("");
  if (node.tagName === "CODE") return `\`${text}\``;
  if (node.tagName === "STRONG") return `**${text}**`;
  if (node instanceof HTMLAnchorElement) return `[${text}](${node.href})`;
  return text;
}

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

function blocks(element: Element): string[] {
  if (!(element instanceof HTMLElement) || element.dataset.md === "skip") return [];
  const each = () => [...element.children].flatMap(blocks);
  switch (element.dataset.md) {
    case "code": {
      const label = element.dataset.label;
      const language = label?.endsWith(".json") ? "json" : "bash";
      return [(label ? `\`${label}\`:\n\n` : "") + `\`\`\`${language}\n${element.dataset.code}\n\`\`\``];
    }
    case "note":
      return [`> **Note:** ${tidy(inline(element))}`];
    case "link": {
      const [title, description] = [...element.children].map((child) => tidy(inline(child)));
      return [`- [${title}](${(element as HTMLAnchorElement).href}): ${description}`];
    }
  }
  switch (element.tagName) {
    case "H2":
      // The heading wraps a link to its own anchor: the title is enough.
      return [`## ${tidy(element.textContent ?? "")}`];
    case "H3":
      return [`**${tidy(inline(element))}**`];
    case "P":
      return [tidy(inline(element))];
    case "UL":
    case "OL":
      return [[...element.children].map((item) => `- ${tidy(inline(item))}`).join("\n")];
    case "DL":
      return [
        [...element.children]
          .map((row) => {
            // A name is code (`baseBranch`) unless it is a list of products ("Linear, Jira").
            const name = tidy(row.querySelector("dt")?.textContent ?? "");
            const shown = /^[A-Z]/.test(name) ? `**${name}**` : name.split(", ").map((part) => `\`${part}\``).join(", ");
            return `- ${shown}: ${tidy(inline(row.querySelector("dd")!))}`;
          })
          .join("\n"),
      ];
    default:
      return each();
  }
}

/** The whole guide. `article` is the rendered page's `<article>`, `lede` the paragraph under its title. */
export function pageMarkdown(article: HTMLElement, lede: string): string {
  const body = blocks(article)
    .join("\n\n")
    // Link cards are one block each; put them back into one list.
    .replace(/(?<=\n- \[[^\n]*)\n\n(?=- \[)/g, "\n");
  return `# Install Fresnel and run your first loop\n\n${lede}\n\nSource: ${PAGE_URL}\n\n${body}\n`;
}
