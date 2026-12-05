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
  nowrap = false,
  compact = false,
  extra,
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
  /** The figure never breaks inside a number, at its usual size (a cell as wide as the band). */
  nowrap?: boolean;
  /** A secondary figure under a larger one: one step smaller, never breaking inside a number. */
  compact?: boolean;
  /** More of the figure's description under the note, rendered as given: it must be a
   *  `<dd>` (or nothing) to keep the band's `<dl>` valid. */
  extra?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm text-text-muted">{label}</dt>
      <dd
        className={`font-semibold tabular-nums tracking-tight text-text ${
          emphasis
            ? "text-3xl"
            : compact
              ? "whitespace-nowrap text-xl"
              : fit
                ? "whitespace-nowrap text-xl sm:text-2xl"
                : nowrap
                  ? "whitespace-nowrap text-2xl"
                  : "text-2xl"
        }`}
      >
        {value}
      </dd>
      {note && <dd className="text-xs text-text-muted">{note}</dd>}
      {extra}
    </div>
  );
}
