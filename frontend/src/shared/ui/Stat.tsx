import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { IconTile } from "./IconTile";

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
  icon,
  layout = "stack",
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
  /** The icon of the page the figure comes from, in a tile before the label. */
  icon?: LucideIcon;
  /** "row": the label on the left and the figure (with its note) on the right, on one line:
   *  a figure that is part of a larger one above it. */
  layout?: "stack" | "row";
  /** More of the figure's description under the note, rendered as given: it must be a
   *  `<dd>` (or nothing) to keep the band's `<dl>` valid. */
  extra?: ReactNode;
}) {
  const term = (
    <dt
      className={`text-sm text-text-muted ${icon ? "flex min-h-6 items-center gap-2" : ""}`}
    >
      {icon && <IconTile icon={icon} />}
      {label}
    </dt>
  );
  if (layout === "row")
    return (
      <div className="flex min-w-0 items-start justify-between gap-3">
        {term}
        <div className="flex min-w-0 flex-col items-end gap-1 text-right">
          <dd className="whitespace-nowrap text-xl font-semibold tabular-nums tracking-tight text-text">
            {value}
          </dd>
          {note && <dd className="text-xs text-text-muted">{note}</dd>}
          {extra}
        </div>
      </div>
    );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {term}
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
