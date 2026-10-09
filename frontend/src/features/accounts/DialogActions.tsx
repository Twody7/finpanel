import type { ReactNode } from "react";

/**
 * The buttons of a long dialog. The dialog scrolls as a whole once it outgrows the window, so
 * the footer sticks to the bottom edge (with the surface behind it and a rule above), flush with the dialog's bottom edge, instead of
 * Cancel and the confirm button sliding below the fold.
 */
export function DialogActions({ children }: { children: ReactNode }) {
  return (
    <div className="sticky bottom-0 -mx-6 -mb-6 flex flex-wrap justify-end gap-2 border-t border-border bg-surface px-6 py-4">
      {children}
    </div>
  );
}
