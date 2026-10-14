import type { ReactNode } from "react";

/** A unit inside a role field's right edge (the buffer's currency, the share's %). Its box
 *  holds only the input, so the label and hint never shift it. */
export function Adornment({ children }: { children: ReactNode }) {
  return (
    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-text-muted">
      {children}
    </span>
  );
}
