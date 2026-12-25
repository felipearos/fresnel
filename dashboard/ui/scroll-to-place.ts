/**
 * Goes to a place on the page (#992): scrolls the window until the place is
 * just under whatever sticks to the top of the screen, and moves the focus
 * there, so the keyboard and a screen reader go on from it too. Inside a
 * `[data-place-scroll]` (a sheet over the page, #1016) it is that box that
 * scrolls, under its own `[data-place-sticky]`, and the page stays put.
 */

/** What can stick to the top of the window and lie over the page. */
const STICKY = "[data-frame-header], [data-sleep-banner], [data-bridge-banner]";
/** The space left between those and the place, in px. */
const CLEARANCE = 8;

/** How much of the window's top is covered. Measured, since the notch and the banners change it. */
function coveredHeight(): number {
  let covered = 0;
  for (const element of document.querySelectorAll<HTMLElement>(STICKY)) {
    const { position, top } = getComputedStyle(element);
    if (position !== "sticky") continue;
    // `auto` is no number: such an element does not stick to the top.
    const bottom = Number.parseFloat(top) + element.offsetHeight;
    if (bottom > covered) covered = bottom;
  }
  return covered;
}

export function scrollToPlace(place: HTMLElement): void {
  const box = place.closest<HTMLElement>("[data-place-scroll]");
  if (box !== null) {
    const stuck = box.querySelector<HTMLElement>("[data-place-sticky]")?.offsetHeight ?? 0;
    const top = box.scrollTop + place.getBoundingClientRect().top - box.getBoundingClientRect().top - stuck - CLEARANCE;
    box.scrollTo({ top, behavior: "instant" });
  } else {
    const top = window.scrollY + place.getBoundingClientRect().top - coveredHeight() - CLEARANCE;
    window.scrollTo({ top, behavior: "instant" });
  }
  place.focus({ preventScroll: true });
  if (document.activeElement === place) return;
  // A heading or a section takes no focus by itself; -1 keeps it out of the Tab order.
  place.setAttribute("tabindex", "-1");
  place.focus({ preventScroll: true });
}

/** Goes to the element with this id; false when the page has none. */
export function goToPlace(id: string): boolean {
  const place = document.getElementById(id);
  if (place === null) return false;
  scrollToPlace(place);
  return true;
}
