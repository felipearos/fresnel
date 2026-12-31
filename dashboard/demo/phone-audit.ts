/**
 * What makes a page of the dashboard hard to use on a phone, as rules a
 * browser can check: `auditPage` runs inside the page, and `verdict` turns
 * what it found into the problems a suite reports. `measureLength` says how
 * long a page is, and `lengthProblems` whether that is over its budget.
 *
 * For tests only (the phone suite, `phone/`): nothing the demo ships imports it.
 */

export type PhoneRule = "sideways" | "cut-off" | "squeezed" | "covered" | "tap-target" | "input-zoom" | "overlap";

/** Every rule, in the order they are checked and reported. */
export const PHONE_RULES: readonly PhoneRule[] = ["sideways", "cut-off", "squeezed", "covered", "tap-target", "input-zoom", "overlap"];

export interface Finding {
  rule: PhoneRule;
  /** A short name a person can find on the page: tag, slot, label, id, first words. */
  element: string;
  /** What was measured. */
  detail: string;
  /** `frame` is what every page shares (header, banners, sidebar, dialogs, toasts); `page` is the page's own. */
  region: "frame" | "page";
}

/** A finding and the screen width it was made at. */
export interface WidthFinding extends Finding {
  width: number;
}

/**
 * Measures the page as it stands and returns what a phone's user would trip on.
 *
 * It is handed to `page.evaluate`, which sends its source text alone: every
 * helper and constant it uses must be inside it. It runs without yielding, so
 * the page cannot redraw between two measurements.
 */
export function auditPage(): Finding[] {
  const MIN_TAP = 32;
  const TOLERANCE = 1;
  const MIN_TEXT_WIDTH = 48;
  const MIN_INPUT_FONT = 16;
  const CONTROLS = 'button, [role="button"], [role="tab"], [role="menuitem"], [aria-haspopup], summary, a[href]';
  const FIELDS = "input, textarea, select";
  const TOASTS = 'ol[aria-label="Notifications"]';
  const MODALS = '[data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="sidebar"][data-mobile="true"], [data-page-help]';
  const FRAME = [
    "[data-frame-header]",
    "[data-sleep-banner]",
    "[data-harness-notice]",
    "[data-bridge-banner]",
    "[data-old-data]",
    "[data-page-help]",
    "[data-phone-dock]",
    '[data-slot="sidebar"]',
    '[data-slot="dialog-content"]',
    TOASTS,
  ].join(", ");

  const findings: Finding[] = [];
  const width = document.documentElement.clientWidth;

  // The demo's own bar is no part of the dashboard, a moving element has no
  // one box to measure, and a hit test looks through a disabled control.
  const style = document.createElement("style");
  style.textContent = `
    [data-demo-banner] { display: none !important; }
    :root { --demo-banner-height: 0px !important; }
    *, *::before, *::after { animation: none !important; transition: none !important; }
    :disabled, [aria-disabled="true"], [data-disabled] { pointer-events: auto !important; }
    [data-audit-aside], [data-audit-aside] * { pointer-events: none !important; }
  `;
  document.head.append(style);

  const styles = new Map<Element, CSSStyleDeclaration>();
  const styleOf = (element: Element): CSSStyleDeclaration => {
    let found = styles.get(element);
    if (found === undefined) styles.set(element, (found = getComputedStyle(element)));
    return found;
  };
  const clips = (value: string): boolean => value === "hidden" || value === "clip";
  const scrolls = (value: string): boolean => value === "auto" || value === "scroll";

  /**
   * The ancestors whose overflow applies to `element`, nearest first. An
   * absolute box escapes the ancestors below the one it is placed against,
   * and a fixed one escapes them all, so their overflow says nothing of it.
   */
  const containers = (element: Element): Element[] => {
    const list: Element[] = [];
    let position = styleOf(element).position;
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
      const own = styleOf(parent);
      const places = own.transform !== "none" || own.translate !== "none" || own.contain.includes("paint");
      if (position === "fixed" && !places) continue;
      if (position === "absolute" && own.position === "static" && !places) continue;
      list.push(parent);
      position = own.position;
    }
    return list;
  };

  /** Hidden from sight but kept for a screen reader: a box, or a clip, with no room to show anything. */
  const isTiny = (element: Element): boolean => {
    const own = styleOf(element);
    if (/^inset\((50|100)%/.test(own.clipPath)) return true;
    if (/^rect\((0|1)px,? (0|1)px,? (0|1)px,? (0|1)px\)$/.test(own.clip)) return true;
    if (!clips(own.overflowX) && !clips(own.overflowY)) return false;
    const box = element.getBoundingClientRect();
    return box.width <= 1 || box.height <= 1;
  };

  const visible = (element: Element): boolean => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const box = element.getBoundingClientRect();
    if (box.width <= 1 && box.height <= 1) return false;
    if (isTiny(element)) return false;
    return containers(element).every((parent) => {
      if (isTiny(parent)) return false;
      if (!clips(styleOf(parent).overflowY)) return true;
      // Below the fold of a box that never scrolls: a closed section's content.
      const outer = parent.getBoundingClientRect();
      return box.bottom > outer.top && box.top < outer.bottom;
    });
  };

  const nameOf = (element: Element): string => {
    let name = element.tagName.toLowerCase();
    const slot = element.getAttribute("data-slot");
    const label = element.getAttribute("aria-label");
    if (slot !== null) name += `[data-slot="${slot}"]`;
    if (label !== null) name += `[aria-label="${label}"]`;
    // An id React or Radix made up changes from one draw to the next.
    if (element.id !== "" && !/^(radix-|:|_r_|«)/.test(element.id)) name += `#${element.id}`;
    const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text !== "") name += ` "${text.length > 40 ? `${text.slice(0, 40)}…` : text}"`;
    return name;
  };

  const report = (rule: PhoneRule, element: Element, detail: string): void => {
    findings.push({ rule, element: nameOf(element), detail, region: element.closest(FRAME) === null ? "page" : "frame" });
  };

  const textNodes = (element: Element): Text[] =>
    [...element.childNodes].filter((node): node is Text => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
  const textRects = (element: Element): DOMRect[] =>
    textNodes(element).flatMap((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    });

  // Behind an open modal nothing can be reached, so nothing there is judged.
  const modal = [...document.querySelectorAll(MODALS)].filter((element) => element.checkVisibility()).at(-1) ?? null;
  const roots = modal === null ? [document.body] : [modal, ...document.querySelectorAll(TOASTS)];
  // A drawing is one image: its shapes are not elements a person reads or taps.
  const all = [...new Set(roots.flatMap((root) => [root, ...root.querySelectorAll("*")]))].filter(
    (element) => !(element instanceof SVGElement && element.ownerSVGElement !== null),
  );
  const shown = all.filter(visible);

  /* ---- sideways */

  /** Whether an ancestor scrolls `element` sideways itself, so the page need not. */
  const inScroller = (element: Element): boolean =>
    containers(element).some((parent) => scrolls(styleOf(parent).overflowX) && parent.scrollWidth > parent.clientWidth);

  const scrollWidth = document.documentElement.scrollWidth;
  if (scrollWidth > width) {
    let widest: Element | null = null;
    let edge = width;
    // Not only the visible ones: a box nobody sees can still widen the page.
    for (const element of all) {
      const right = element.getBoundingClientRect().right + window.scrollX;
      if (right <= edge) continue;
      if (inScroller(element) || containers(element).some((parent) => clips(styleOf(parent).overflowX) && parent !== document.body)) continue;
      widest = element;
      edge = right;
    }
    if (widest !== null || modal === null) {
      report("sideways", widest ?? document.documentElement, `the page is ${scrollWidth}px wide on a ${width}px screen`);
    }
  }

  // A dialog too wide for the screen scrolls inside its own box, and the page is none the wider.
  if (modal !== null && scrolls(styleOf(modal).overflowX) && modal.scrollWidth > modal.clientWidth + TOLERANCE) {
    report("sideways", modal, `its content is ${modal.scrollWidth}px wide in ${modal.clientWidth}px`);
  }

  /* ---- cut-off */

  const flagged = new Set<Element>();
  const checkCut = (element: Element, rects: readonly DOMRect[], what: string, own: readonly Element[]): void => {
    if (rects.length === 0) return;
    const left = Math.min(...rects.map((rect) => rect.left)) + window.scrollX;
    const right = Math.max(...rects.map((rect) => rect.right)) + window.scrollX;
    const pastLeft = left < -TOLERANCE;
    const pastRight = right > width + TOLERANCE;
    if (!pastLeft && !pastRight) return;
    if (inScroller(element)) return;
    for (const box of [...own, ...containers(element)]) {
      const computed = styleOf(box);
      if (computed.overflowX === "visible") continue;
      if (own.includes(box) && scrolls(computed.overflowX) && box.scrollWidth > box.clientWidth) return;
      const outer = box.getBoundingClientRect();
      const onScreen = outer.left + window.scrollX >= -TOLERANCE && outer.right + window.scrollX <= width + TOLERANCE;
      // Only an ellipsis a person can see says there is more.
      if (what === "text" && computed.textOverflow === "ellipsis" && onScreen) return;
      if (!clips(computed.overflowX)) continue;
      // Cut by a box that ends inside the screen: not the screen's doing. One
      // that ends at the screen's edge only hides that the page is too wide.
      const cutsLeft = !pastLeft || outer.left + window.scrollX > TOLERANCE;
      const cutsRight = !pastRight || outer.right + window.scrollX < width - TOLERANCE;
      if (cutsLeft && cutsRight) return;
    }
    // One fault, one finding: a button off the screen takes its words with it.
    for (let parent: Element | null = element; parent !== null; parent = parent.parentElement) if (flagged.has(parent)) return;
    flagged.add(element);
    report("cut-off", element, `${what} from ${Math.round(left)} to ${Math.round(right)}px on a ${width}px screen`);
  };
  for (const element of shown) {
    const own = styleOf(element);
    const box = [element.getBoundingClientRect()];
    if (element.matches(`${CONTROLS}, ${FIELDS}`)) checkCut(element, box, "control", []);
    else if (element.matches("img, svg, canvas, video")) checkCut(element, box, "image", []);
    else if (element !== document.body && (scrolls(own.overflowX) || scrolls(own.overflowY))) checkCut(element, box, "scroll container", []);
    checkCut(element, textRects(element), "text", [element]);
  }

  /* ---- squeezed */

  for (const element of shown) {
    const rects = textRects(element);
    if (rects.length <= 2) continue;
    let box: Element | null = element;
    while (box !== null && ["inline", "contents"].includes(styleOf(box).display)) box = box.parentElement;
    if (box === null) continue;
    const own = styleOf(box);
    const room = box.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight);
    if (room >= MIN_TEXT_WIDTH) continue;
    const lines = new Set(rects.map((rect) => Math.round(rect.top))).size;
    if (lines > 2) report("squeezed", element, `${lines} lines in ${Math.round(room)}px`);
  }

  /* ---- covered, tap-target */

  // Bringing a control to the middle scrolls the boxes around it: each goes back afterwards.
  const scrolled = new Map<Element, { left: number; top: number }>();
  const remember = (element: Element): void => {
    for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
      if (!scrolled.has(parent)) scrolled.set(parent, { left: parent.scrollLeft, top: parent.scrollTop });
    }
  };

  /** Whether a tap that lands on `hit` works `control`: on it, inside it, or on the label that activates it. */
  const works = (control: Element, hit: Element): boolean => {
    if (control.contains(hit)) return true;
    const labels = (control as HTMLButtonElement).labels as NodeListOf<HTMLLabelElement> | null | undefined;
    return [...(labels ?? [])].some((label) => {
      if (!label.contains(hit)) return false;
      // Another control inside the label takes the tap for itself.
      const nearest = hit.closest(`${CONTROLS}, ${FIELDS}`);
      return nearest === null || nearest === control || !label.contains(nearest);
    });
  };

  /** A link among words has the line's height, and making it taller would push the lines apart. */
  const inSentence = (element: Element): boolean => {
    if (!element.matches("a[href]") || !styleOf(element).display.startsWith("inline")) return false;
    let block = element.parentElement;
    while (block !== null && /^(inline|contents)/.test(styleOf(block).display)) block = block.parentElement;
    if (block === null) return false;
    const words = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      const node = words.currentNode;
      if (!/\p{L}/u.test(node.textContent ?? "")) continue;
      const holder = node.parentElement;
      if (holder === null || holder.closest('a, button, [role="button"]') !== null) continue;
      // The block's own words only: not those of another block inside it.
      let nearest: Element | null = holder;
      while (nearest !== null && /^(inline|contents)/.test(styleOf(nearest).display)) nearest = nearest.parentElement;
      if (nearest === block && visible(holder)) return true;
    }
    return false;
  };

  for (const element of shown) {
    if (!element.matches(CONTROLS)) continue;
    remember(element);
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    // A link that wraps has one box per line, and the middle of them all can be on neither.
    const box = [...element.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0) ?? element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    // No hit is a centre off the screen, which `cut-off` and `sideways` speak for.
    if (hit !== null && !works(element, hit) && !hit.contains(element)) {
      report("covered", element, `its centre is under ${nameOf(hit)}`);
      continue;
    }
    // A card drawn over the lower half of a tab leaves its centre free, so the
    // upper and lower parts are asked too. There a neighbour's invisible hit
    // area may reach in, and hides nothing: only a box drawn there covers.
    const over = [0.1, 0.9]
      .map((part) => ({ at: box.top + box.height * part }))
      .map(({ at }) => ({ at, lid: document.elementFromPoint(x, at) }))
      .find(({ at, lid }) => {
        if (lid === null || works(element, lid) || lid.contains(element)) return false;
        const drawn = lid.getBoundingClientRect();
        return at >= drawn.top && at <= drawn.bottom && x >= drawn.left && x <= drawn.right;
      });
    if (over !== undefined) {
      report("covered", element, `partly under ${nameOf(over.lid!)}`);
      continue;
    }
    // A strip whose tabs wrap out of its fixed height puts the second row on
    // the card below. The tab may be the one painted on top, and is as hard to
    // read: so ask what lies there with the strip out of the way.
    const strip = element.closest<HTMLElement>('[role="tablist"]');
    if (strip !== null && box.bottom > strip.getBoundingClientRect().bottom + TOLERANCE) {
      strip.setAttribute("data-audit-aside", "");
      const below = document.elementFromPoint(x, box.top + box.height * 0.9);
      strip.removeAttribute("data-audit-aside");
      if (below !== null && !below.contains(strip)) {
        report("covered", element, `spills out of its strip, onto ${nameOf(below)}`);
        continue;
      }
    }
    const height = element.getBoundingClientRect().height;
    if (height >= MIN_TAP - 0.5 || inSentence(element)) continue;
    // A short box can still take a taller tap (an `::after` hit area, a label): ask the page itself.
    const step = 0.5;
    const reach = (direction: 1 | -1): number => {
      let far = 0;
      while (far < MIN_TAP) {
        const at = document.elementFromPoint(x, y + direction * (far + step / 2));
        if (at === null || !works(element, at)) break;
        far += step;
      }
      return far;
    };
    const tappable = Math.max(height, reach(-1) + reach(1));
    if (tappable < MIN_TAP - 0.5) report("tap-target", element, `${Math.round(tappable * 10) / 10}px high, ${MIN_TAP}px needed`);
  }
  for (const [element, { left, top }] of scrolled) element.scrollTo({ left, top, behavior: "instant" });

  /* ---- input-zoom */

  const NOT_TYPED = ["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"];
  for (const element of shown) {
    const typed =
      element instanceof HTMLInputElement
        ? !NOT_TYPED.includes(element.type)
        : element.matches('textarea, select, [contenteditable]:not([contenteditable="false"])');
    if (!typed) continue;
    const size = parseFloat(styleOf(element).fontSize);
    if (size < MIN_INPUT_FONT) report("input-zoom", element, `${size}px text; under ${MIN_INPUT_FONT}px iOS zooms the page in on focus`);
  }

  /* ---- overlap */

  // A form squeezed into too little height lets its fields shrink onto each
  // other. `covered` asks only of buttons and links, and only of points in them.
  if (modal !== null) {
    const BOXES = `${FIELDS}, [role="combobox"], [role="checkbox"], [role="radio"], [data-slot="toggle-group-item"], label`;
    const boxes = shown
      .filter((element) => element.matches(BOXES))
      .map((element) => ({
        element,
        box: element.getBoundingClientRect(),
        isLabel: element.matches("label"),
        // Under a foot that stays put, a field of the list above it is only scrolled away.
        scroller: containers(element).find((parent) => scrolls(styleOf(parent).overflowX) || scrolls(styleOf(parent).overflowY)),
      }));
    boxes.forEach((one, at) => {
      for (const other of boxes.slice(at + 1)) {
        if ((one.isLabel && other.isLabel) || one.scroller !== other.scroller) continue;
        if (one.element.contains(other.element) || other.element.contains(one.element)) continue;
        const across = Math.min(one.box.right, other.box.right) - Math.max(one.box.left, other.box.left);
        const down = Math.min(one.box.bottom, other.box.bottom) - Math.max(one.box.top, other.box.top);
        if (across <= TOLERANCE || down <= TOLERANCE) continue;
        report("overlap", one.element, `covers ${nameOf(other.element)}, ${Math.round(across)} by ${Math.round(down)}px`);
      }
    });
  }

  style.remove();
  return findings;
}

/** What a phone's notch and home bar take from each edge of the screen, in px. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The controls of the frame a finger would find under the notch or the home
 * bar. It asks what is drawn at points of those strips rather than comparing
 * boxes, so a row scrolled out of its list's sight is not taken for one.
 * Handed to `page.evaluate`, so self-contained like {@link auditPage}.
 */
export function controlsUnderInsets(insets: Insets): string[] {
  // More than `auditPage` calls the frame: the insets are kept by every side sheet and corner note.
  const FRAME =
    '[data-frame-header], [data-sleep-banner], [data-bridge-banner], [data-phone-dock], [data-slot="sidebar"], [data-slot="dialog-content"], [data-slot="sheet-content"], [data-corner-note]';
  const CONTROLS = 'button, [role="button"], [role="tab"], [role="menuitem"], a[href], input, select, textarea';
  // The demo's bar goes, and its stylesheet with it: that lifts the sidebar and
  // the toasts clear of the bar, and so of the home bar, which the real page
  // has to do by itself.
  const banner = document.querySelector<HTMLElement>("[data-demo-banner]");
  const bannerCss = document.querySelector<HTMLStyleElement>("#demo-banner-css");
  const shown = banner?.style.display ?? "";
  banner?.style.setProperty("display", "none");
  if (bannerCss !== null) bannerCss.disabled = true;
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const under = new Set<string>();
  const STEP = 4;
  for (let y = 1; y < height; y += STEP) {
    const inRow = y < insets.top || y > height - insets.bottom;
    for (let x = 1; x < width; x += STEP) {
      if (!inRow && x >= insets.left && x <= width - insets.right) continue;
      const control = document.elementFromPoint(x, y)?.closest(CONTROLS) ?? null;
      if (control === null || control.closest(FRAME) === null) continue;
      const name = control.getAttribute("aria-label") ?? (control.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
      under.add(`${control.tagName.toLowerCase()} "${name}"`);
    }
  }
  if (banner !== null) banner.style.display = shown;
  if (bannerCss !== null) bannerCss.disabled = false;
  return [...under];
}

/** How many findings of one rule on one page are spelled out before the rest are counted. */
const SPELLED_OUT = 5;

/**
 * A page's name in the report and in the list of known faults: its path below
 * the project. A factory-wide page keeps its own path behind a prefix, since
 * `/settings/general` is a page of both.
 */
function pageName(path: string): string {
  const below = /^\/p\/[^/]+(\/.*)?$/.exec(path);
  return below === null ? `factory:${path}` : (below[1] ?? "/");
}

/** The line that excuses `rule` on the page at `path`. */
export function ruleLine(path: string, rule: PhoneRule): string {
  return `${pageName(path)} ${rule}`;
}

/**
 * The problems of one page, from its findings at every width. A listed line
 * excuses the page's own findings of its rule and nothing of the frame's: the
 * frame is on every page, so excusing it on one would hide it on all. For the
 * same reason a line that only the frame still breaks has nothing left to excuse.
 */
export function verdict(path: string, findings: readonly WidthFinding[], knownFaults: readonly string[]): string[] {
  const page = pageName(path);
  const problems: string[] = [];
  for (const rule of PHONE_RULES) {
    const line = ruleLine(path, rule);
    const listed = knownFaults.includes(line);
    const found = findings.filter((finding) => finding.rule === rule);
    const unexcused = found.filter((finding) => !listed || finding.region === "frame");
    for (const { width, element, detail } of unexcused.slice(0, SPELLED_OUT)) {
      problems.push(`${page} at ${width}px: ${rule}: ${element} (${detail})`);
    }
    if (unexcused.length > SPELLED_OUT) problems.push(`${page}: ${rule}: and ${unexcused.length - SPELLED_OUT} more`);
    if (listed && !found.some((finding) => finding.region === "page")) {
      problems.push(`${line} passes now: remove its line from its screen's knownFaults`);
    }
  }
  return problems;
}

/**
 * How long the page, or the open sheet, is in px once everything in it is laid
 * out: its own height, and what the boxes that scroll inside it hide. Without
 * the second part a page could get shorter by putting its list in a box.
 * Handed to `page.evaluate`, so self-contained like {@link auditPage}.
 */
export function measureLength(what: "page" | "sheet"): number {
  const TOLERANCE = 1;
  const SHEETS = '[data-slot="sheet-content"], [data-slot="dialog-content"]';
  const sheet = [...document.querySelectorAll(SHEETS)].at(-1);
  if (what === "sheet" && sheet === undefined) throw new Error("no sheet or dialog is open, so there is none to measure");

  // The demo's own bar is no part of the dashboard, and the page keeps room for
  // it. The bottom bar is the frame's (#991): its room is on every page alike.
  const style = document.createElement("style");
  style.textContent = `
    [data-demo-banner] { display: none !important; }
    :root { --demo-banner-height: 0px !important; --dock: 0px !important; }
  `;
  document.head.append(style);

  const scrolls = (element: Element): boolean => ["auto", "scroll"].includes(getComputedStyle(element).overflowY);
  const hiddenPart = (element: Element): number => {
    const hidden = element.scrollHeight - element.clientHeight;
    return hidden > TOLERANCE ? hidden : 0;
  };
  // The screen takes over the body's overflow unless the root has one of its
  // own: such a body does not scroll, and the document's height has it all.
  const isDocument = (element: Element): boolean =>
    element === document.body && getComputedStyle(document.documentElement).overflowY === "visible";

  /** The outermost boxes under `root` that hide something, each with all that it adds. */
  const boxesIn = (root: Element): { top: number; bottom: number; extra: number }[] =>
    [...root.children].flatMap((element) => {
      const { display, overflowX, overflowY } = getComputedStyle(element);
      if (display === "none") return [];
      // An open sheet lies over the page and is measured by itself.
      if (what === "page" && element.matches(SHEETS)) return [];
      const box = element.getBoundingClientRect();
      // A box folded to nothing shows none of what is in it.
      if (overflowY !== "visible" && box.height <= 1) return [];
      if (overflowX !== "visible" && box.width <= 1) return [];
      const counts =
        scrolls(element) &&
        !isDocument(element) &&
        box.width > 1 &&
        box.height > 1 &&
        hiddenPart(element) > 0 &&
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      if (!counts) return boxesIn(element);
      return [{ top: box.top, bottom: box.bottom, extra: hiddenPart(element) + extraIn(element) }];
    });

  /**
   * What the boxes under `root` add to its length. One under another, each has
   * to be scrolled through; beside each other, as a board's columns, they are
   * as long as the longest. So: the longest way down that never takes two
   * boxes at the same height.
   */
  const extraIn = (root: Element): number => {
    const boxes = boxesIn(root).sort((a, b) => a.bottom - b.bottom);
    const longest: number[] = [];
    boxes.forEach(({ top, extra }) => {
      const above = longest.filter((_, before) => boxes[before]!.bottom <= top + TOLERANCE);
      longest.push(extra + Math.max(0, ...above));
    });
    return Math.max(0, ...longest);
  };

  try {
    if (what === "page") return document.documentElement.scrollHeight + extraIn(document.documentElement);
    return sheet!.getBoundingClientRect().height + hiddenPart(sheet!) + extraIn(sheet!);
  } finally {
    style.remove();
  }
}

/** The name of a page, of one of its tabs or of a sheet opened from it, in the list of budgets. */
export function budgetLine(path: string, part?: { tab: string } | { sheet: string }): string {
  if (part === undefined) return pageName(path);
  return "tab" in part ? `${pageName(path)} tab ${part.tab}` : `${pageName(path)} sheet ${part.sheet}`;
}

/** What is wrong with a length of `px` on a screen `screen` px high, against the number of screens `line` may take. */
export function lengthProblems(line: string, px: number, screen: number, budget: Readonly<Record<string, number>>): string[] {
  // Up, so a length just over never reads as within; `toFixed` first, so 7.1 is not taken for 7.1000000001.
  const screens = Math.ceil(Number(((px / screen) * 10).toFixed(6))) / 10;
  if (!Object.hasOwn(budget, line)) return [`${line}: has no line in its screen's budget (it is ${screens} screens long)`];
  const most = budget[line]!;
  return px > most * screen ? [`${line} is ${screens} screens long, over its budget of ${most}`] : [];
}

/** What is wrong with the list of budgets itself: a line it lacks, one for something gone, a number that is no budget. */
export function budgetFaults(
  budget: Readonly<Record<string, number>>,
  lines: { required: readonly string[]; possible: readonly string[] },
): string[] {
  const missing = lines.required.filter((line) => !Object.hasOwn(budget, line)).map((line) => `${line}: has no line in its screen's budget`);
  const wrong = Object.entries(budget).flatMap(([line, screens]) => [
    ...(lines.possible.includes(line) ? [] : [`${line}: names a page, a tab or a sheet that is gone`]),
    // Tenths, as the page tickets give them: finer than that, the fonts of two hosts would decide.
    ...(screens > 0 && Number.isFinite(screens) && Number(screens.toFixed(1)) === screens ? [] : [`${line}: ${screens} is not a positive multiple of 0.1`]),
  ]);
  return [...missing, ...wrong];
}

/** How far down a page's first line may start on a phone, under the header and the update strip (#990). */
export const FIRST_LINE_MAX = 123;


/** The one gutter between the edge of a phone's screen and the page's text. */
export const GUTTER = 16;

/**
 * What the page puts between the frame and its content that the frame already
 * says or gives (#990): a late first line, a second gutter, a title drawn
 * twice, an intro still on the page. Sent as source text like `auditPage`, so
 * everything it needs is inside it or in `limits`. `notice`: whether the page
 * shows the update strip, which pushes its first line down.
 */
export function auditPageFrame(limits: { firstLine: number; gutter: number; notice: boolean }): string[] {
  const faults: string[] = [];
  const width = document.documentElement.clientWidth;
  const body = document.querySelector("[data-page-body]");
  const title = document.querySelector<HTMLElement>("[data-frame-header] h1");
  if (body === null || title === null) return ["the page has no body or no header"];
  const words = (element: Element): string => (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);

  /** The texts a person sees under `root`, by the box of their lines; what is there for a screen reader is 1px wide. */
  const texts = (root: Element): { text: string; box: DOMRect }[] => {
    const seen: { text: string; box: DOMRect }[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement!;
      if ((node.textContent ?? "").trim() === "" || parent.closest(".sr-only, .max-md\\:sr-only, [aria-hidden='true']") !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width > 1 && box.height > 1) seen.push({ text: words(parent), box });
    }
    return seen;
  };

  // A thumb's height, since it holds a button, and its border.
  const notice = document.querySelector("[data-harness-notice]");
  if (notice === null && limits.notice) faults.push("the update strip is not shown, so the first line proves nothing");
  else if (notice !== null && notice.getBoundingClientRect().height > 45) faults.push(`the update strip is ${notice.getBoundingClientRect().height}px high`);

  // A page may open with a field, whose words are no text node: they start where its box does.
  const fields = [...body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].flatMap((field) => {
    const box = field.getBoundingClientRect();
    const text = (field.value || field.placeholder).trim();
    const seen = box.width > 1 && box.height > 1 && field.checkVisibility({ visibilityProperty: true }) && field.closest(".sr-only, [aria-hidden='true']") === null;
    return seen && text !== "" ? [{ text: text.slice(0, 40), box }] : [];
  });
  const first = [...texts(body), ...fields].sort((a, b) => a.box.top - b.box.top)[0];
  const scrolled = window.scrollY;
  if (first === undefined) faults.push("the page has no text");
  else if (first.box.top + scrolled > limits.firstLine) faults.push(`the first line, "${first.text}", starts at ${Math.round(first.box.top + scrolled)}px`);

  // The project's name is what gives way: the page says its own nowhere else.
  if (title.scrollWidth > title.clientWidth + 1) faults.push(`the header cuts the title "${words(title)}"`);
  // In Settings the header is a path, and its last part is the page's title.
  const named = title.querySelector("[data-frame-title]") ?? title;
  const HEADINGS = 'h1, h2, h3, h4, [data-slot="card-title"]';
  for (const heading of body.querySelectorAll(HEADINGS)) {
    if (words(heading) === words(named) && texts(heading).length > 0) faults.push(`the title "${words(named)}" is drawn again`);
  }
  for (const prose of body.querySelectorAll("[data-page-prose]")) {
    if (prose.getClientRects().length > 0) faults.push(`an intro is still on the page: "${words(prose)}"`);
  }

  // A section of the page: a flat card or box, or any box as wide as the page with a heading in it.
  const ITEM = "[data-item-card]";
  const wide = width - 2 * limits.gutter - 1;
  for (const element of body.querySelectorAll<HTMLElement>("*")) {
    if (element.closest(`${ITEM}, [data-slot="alert"]`) !== null) continue;
    const marked = element.matches('[data-slot="card"], [data-page-box], [data-page-bleed]');
    const style = getComputedStyle(element);
    const boxed = parseFloat(style.borderLeftWidth) > 0 || /(^|[^-\d.])0px 0px 0px 1px/.test(style.boxShadow);
    if (!marked && !(boxed && element.querySelector(HEADINGS) !== null)) continue;
    const box = element.getBoundingClientRect();
    if (box.width < wide || box.height === 0) continue;
    if (boxed) faults.push(`a page-level box is inside the gutter: "${words(element)}"`);
    // An icon or a face may lead the line; the text is then beside it, not in a second gutter.
    const marks = [...element.querySelectorAll("svg, img, canvas, input, button")].map((mark) => mark.getBoundingClientRect()).filter((mark) => mark.width > 1);
    // A letter in a round mark or a chip is placed by what it is drawn on.
    const chips = [...element.querySelectorAll<HTMLElement>("*")].filter((chip) => chip.childElementCount === 0 && getComputedStyle(chip).borderTopLeftRadius !== "0px");
    marks.push(...chips.map((chip) => chip.getBoundingClientRect()).filter((chip) => chip.width > 1));
    const left = Math.min(...[...texts(element).map((text) => text.box), ...marks].map((mark) => mark.left));
    if (left > limits.gutter + 1 && left !== Infinity) faults.push(`"${words(element)}" starts ${Math.round(left)}px from the edge`);
  }
  return [...new Set(faults)];
}
