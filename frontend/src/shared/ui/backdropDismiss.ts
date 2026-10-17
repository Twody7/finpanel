import { useRef, type MouseEvent, type PointerEvent } from "react";

/**
 * Handlers to spread on a modal's backdrop (a `<dialog>`, whose ::backdrop clicks target the
 * dialog element itself, or a scrim) so it dismisses only when the press **and** the release
 * both land on the backdrop.
 *
 * Looking at the click's target alone is not enough: a press inside (say, selecting an
 * input's text by dragging right to left) released outside sends `click` to the nearest
 * common ancestor, which for a `<dialog>` is the dialog element, just like a backdrop click.
 * A tap counts like a click: touch fires the same pointerdown, pointerup and click.
 */
export function useBackdropDismiss(onDismiss: () => void) {
  // Whether the pointer went down, and so far stayed, on the backdrop itself.
  const onBackdrop = useRef(false);
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      onBackdrop.current = e.target === e.currentTarget;
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget) onBackdrop.current = false;
    },
    onPointerCancel: () => {
      onBackdrop.current = false;
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      const dismiss = onBackdrop.current && e.target === e.currentTarget;
      onBackdrop.current = false;
      if (dismiss) onDismiss();
    },
  };
}
