import type { ReactNode } from "react";

/**
 * The buttons of a long dialog. The dialog scrolls as a whole once it outgrows the window, so
 * the footer sticks to the bottom edge (with the surface behind it and a rule above), flush with the dialog's bottom edge, instead of
 * Cancel and the confirm button sliding below the fold.
 */
// Flush with the dialog's own padding: `Dialog size="lg"` is narrower on a phone.
const INSET = {
  default: "-mx-6 -mb-6 px-6",
  lg: "-mx-4 -mb-4 px-4 sm:-mx-6 sm:-mb-6 sm:px-6",
} as const;

export function DialogActions({
  children,
  lead,
  inset = "default",
}: {
  children: ReactNode;
  inset?: keyof typeof INSET;
  /** Above the buttons and stuck with them: what pressing the primary one will do, which
   *  must never scroll out of sight under the footer. */
  lead?: ReactNode;
}) {
  // One structure with or without `lead`: the buttons never remount (and lose focus) as a
  // summary comes and goes.
  return (
    <div
      className={`sticky bottom-0 ${INSET[inset]} flex flex-col gap-3 border-t border-border bg-surface py-4`}
    >
      {lead}
      <div className="flex flex-wrap justify-end gap-2">{children}</div>
    </div>
  );
}
