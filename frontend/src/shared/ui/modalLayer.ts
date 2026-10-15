import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * The open modal dialogs, innermost last. A dialog opened with `showModal()` sits in the
 * browser's top layer and makes everything outside it inert, so anything that must stay usable
 * while one is open (the toasts, whose Undo may be the way back from a slip in that dialog)
 * renders inside the topmost one's slot instead of at the end of the page.
 */
const slots: HTMLElement[] = [];
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

/** Adds a modal's slot on top; returns its removal (safe to call more than once). */
export function registerModalSlot(slot: HTMLElement): () => void {
  slots.push(slot);
  emit();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const i = slots.lastIndexOf(slot);
    if (i !== -1) slots.splice(i, 1);
    emit();
  };
}

export function subscribeModalSlots(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The slot of the innermost open modal, or null when none is open. */
export const topModalSlot = (): HTMLElement | null => slots.at(-1) ?? null;

/**
 * A modal surface's slot for the toasts: render `<div ref={slot} />` as the last child of the
 * `<dialog>`, and call this after the layout effect that runs `showModal()`. The slot counts
 * while `open` is true, from a layout effect with its own cleanup, so StrictMode's re-run
 * registers it again and the toasts move before paint. `release` frees it early, for the
 * dialog's own `close` event (Escape); every release is idempotent.
 */
export function useModalSlot(open: boolean) {
  const slot = useRef<HTMLDivElement>(null);
  const current = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!open || !slot.current) return;
    const release = registerModalSlot(slot.current);
    current.current = release;
    return release;
  }, [open]);
  const release = useCallback(() => current.current?.(), []);
  return { slot, release };
}
