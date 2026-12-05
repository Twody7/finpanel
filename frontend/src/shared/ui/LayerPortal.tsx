import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { subscribeModalSlots, topModalSlot } from "./modalLayer";

/**
 * Renders a floating bubble (a tooltip, a toggletip) in the innermost open modal's slot, else
 * at the end of the page: a modal `<dialog>` sits in the browser's top layer, so a bubble left
 * outside it would be hidden under it. Mount it only while the bubble shows. Its `fixed`
 * position still holds: an open dialog has no transform once its entrance has run.
 */
export function LayerPortal({ children }: { children: ReactNode }) {
  const modal = useSyncExternalStore(subscribeModalSlots, topModalSlot);
  return createPortal(children, modal ?? document.body);
}
