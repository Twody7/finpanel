import { useRef, type MouseEvent } from "react";

/** Inside any of these a click is the control's, never the row's. `data-row-control` marks a
 *  whole control cell, so a near miss beside a small control does nothing. */
const CONTROLS =
  "button, a, input, select, textarea, label, summary, [role=menu], [role=switch], [data-row-control]";

/** An open popup (a ⋯ menu, a category picker): a click anywhere then only closes it. */
const OPEN_POPUP = '[aria-haspopup][aria-expanded="true"]';

/** How far the pointer may move between press and click: further is a drag (selecting text). */
const DRAG_PX = 5;

/**
 * Whether a click on a row (`e.currentTarget`) opens its view (spec §0.3): the primary button
 * with no modifier, not inside a control, not from a portal rendered from the row (a picker's
 * popup), not the end of a drag of `DRAG_PX` or more from `start`, and leaving no text
 * selected in the row.
 */
export function shouldOpenRow(
  e: MouseEvent,
  start?: { x: number; y: number },
): boolean {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
    return false;
  const row = e.currentTarget;
  const target = e.target;
  // React passes a portal's events up its component tree: only the row's own DOM counts.
  if (!(target instanceof Element) || !row.contains(target)) return false;
  const control = target.closest(CONTROLS);
  if (control && control !== row && row.contains(control)) return false;
  if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) >= DRAG_PX)
    return false;
  return !selectsIn(row);
}

/** Whether the page's text selection reaches into `row` (a drag to copy its text). */
function selectsIn(row: Element): boolean {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) return false;
  for (let i = 0; i < selection.rangeCount; i++)
    if (selection.getRangeAt(i).intersectsNode(row)) return true;
  return false;
}

/**
 * A row's mouse handlers for `shouldOpenRow`: spread them on the row (`<tr {...handlers}>`).
 * The press records where it started and whether a popup was open, as the popup closes on
 * that same press; the click then opens the row only when the rule holds.
 */
export function useRowOpen(onOpen: () => void) {
  const press = useRef<{ x: number; y: number; popup: boolean } | null>(null);
  return {
    onMouseDown: (e: MouseEvent) => {
      press.current = {
        x: e.clientX,
        y: e.clientY,
        popup: document.querySelector(OPEN_POPUP) !== null,
      };
    },
    onClick: (e: MouseEvent) => {
      const start = press.current;
      press.current = null;
      if (start?.popup) return;
      if (shouldOpenRow(e, start ?? undefined)) onOpen();
    },
  };
}
