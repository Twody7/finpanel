import type { ReactNode } from "react";

/**
 * One figure in a KPI band: a short label, a large tabular value, an optional note under it.
 * Rendered as a <div> holding a <dt>/<dd> pair, so a band of them is one <dl>.
 */
export function Stat({
  label,
  value,
  note,
  emphasis = false,
  fit = false,
  shrink = false,
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  /** The band's lead figure: one step larger than its neighbours. */
  emphasis?: boolean;
  /**
   * For a band that must hold on a phone: the figure never breaks inside a number and is one
   * step smaller below `sm`. The band itself wraps (fewer columns) when it still doesn't fit.
   */
  fit?: boolean;
  /**
   * For a figure in a half-width cell on a phone: one step smaller below `sm`, and when it
   * still can't fit, it wraps inside the cell rather than overflowing or being clipped. Glue
   * a sign to its number with `keepSign`, or the sign is where it would wrap first.
   */
  shrink?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm text-text-muted">{label}</dt>
      <dd
        className={`font-semibold tabular-nums tracking-tight text-text ${
          emphasis
            ? "text-3xl"
            : fit
              ? "whitespace-nowrap text-xl sm:text-2xl"
              : shrink
                ? "text-xl [overflow-wrap:anywhere] sm:text-2xl"
                : "text-2xl"
        }`}
      >
        {value}
      </dd>
      {note && <dd className="text-xs text-text-muted">{note}</dd>}
    </div>
  );
}
