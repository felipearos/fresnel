/** Colours a row for a moment, so the eye finds what a jump went to; `delay` for a page that scrolls there first. */
export function flashRow(row: HTMLElement, delay = 0): void {
  row.animate(
    [{ backgroundColor: "color-mix(in oklch, var(--status-info) 28%, transparent)" }, { backgroundColor: "transparent" }],
    { duration: 1800, easing: "ease-out", delay },
  );
}
