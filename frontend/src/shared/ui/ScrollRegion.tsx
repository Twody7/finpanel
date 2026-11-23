import { useId, useRef, type ReactNode } from "react";
import { ChevronsRight } from "lucide-react";
import { useOverflowEdges } from "../useOverflowEdges";

type Props = {
  /** The accessible name of the focusable scroll region. */
  label: string;
  /** One line shown above the region, only while it overflows sideways. */
  hint?: string;
  className?: string;
  children: ReactNode;
};

/**
 * A table that scrolls on its own, with the cues macOS's overlay scrollbars hide: a bar that
 * is always drawn, a fade on the right edge while there is more, and a hint saying so.
 */
export function ScrollRegion({ label, hint, className = "", children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const edges = useOverflowEdges(ref);
  const hintId = useId();
  const showHint = !!hint && edges.overflowing;
  return (
    <div className="flex flex-col gap-2">
      {showHint && (
        <p
          id={hintId}
          className="flex items-center gap-1.5 text-sm text-text-muted"
        >
          <ChevronsRight aria-hidden="true" className="h-4 w-4 shrink-0" />
          {hint}
        </p>
      )}
      <div className="relative isolate">
        <div
          ref={ref}
          role="region"
          aria-label={label}
          aria-describedby={showHint ? hintId : undefined}
          tabIndex={0}
          className={`scroll-visible overflow-auto ${className}`}
        >
          {children}
        </div>
        <div
          aria-hidden="true"
          data-edge-fade
          className={`pointer-events-none absolute inset-y-0 right-3 z-40 w-8 bg-gradient-to-l from-border-strong to-transparent transition-opacity ${edges.right ? "opacity-100" : "opacity-0"}`}
        />
      </div>
    </div>
  );
}
