import { useRef, type MouseEvent, type PointerEvent } from "react";

/** Whether the pointer is inside the element's box (a zero-size box contains nothing). */
function inBox(e: MouseEvent<HTMLElement>): boolean {
  const r = e.currentTarget.getBoundingClientRect();
  return (
    e.clientX >= r.left &&
    e.clientX < r.right &&
    e.clientY >= r.top &&
    e.clientY < r.bottom
  );
}

/**
 * Handlers to spread on a modal's backdrop (a `<dialog>`, whose ::backdrop clicks target the
 * dialog element itself, or a scrim) so it dismisses only when the press **and** the release
 * both land on the backdrop.
 *
 * Looking at the click's target alone is not enough: a press inside (say, selecting an
 * input's text by dragging right to left) released outside sends `click` to the nearest
 * common ancestor, which for a `<dialog>` is the dialog element, just like a backdrop click.
 * A tap counts like a click: touch fires the same pointerdown, pointerup and click.
 *
 * `outsideBox` is for a `<dialog>`: its own scrollbar and border also target the dialog
 * element, so there the pointer must also be outside the element's box. A scrim covering
 * the whole screen leaves it off.
 */
export function useBackdropDismiss(
  onDismiss: () => void,
  { outsideBox = false }: { outsideBox?: boolean } = {},
) {
  const onBackdrop = (e: MouseEvent<HTMLElement>) =>
    e.target === e.currentTarget && !(outsideBox && inBox(e));
  // Whether the pointer went down, and so far stayed, on the backdrop itself.
  const pressed = useRef(false);
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      pressed.current = onBackdrop(e);
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (!onBackdrop(e)) pressed.current = false;
    },
    onPointerCancel: () => {
      pressed.current = false;
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      const dismiss = pressed.current && onBackdrop(e);
      pressed.current = false;
      if (dismiss) onDismiss();
    },
  };
}
