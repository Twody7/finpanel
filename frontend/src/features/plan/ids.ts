/** Headings other cards move focus to (UX spec §3, §5). The checklist card owns its own id. */
export const AVAILABLE_TITLE_ID = "plan-available-title";
export const CHECKLIST_TITLE_ID = "plan-checklist-title";

/** Moves focus to a heading that is tabIndex -1, once it is in the DOM. */
export function focusHeading(id: string, scroll = false) {
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    if (!el) return;
    el.focus({ preventScroll: true });
    if (scroll) el.scrollIntoView({ block: "nearest" });
  });
}
export const CLOSE_TITLE_ID = "plan-close-title";
