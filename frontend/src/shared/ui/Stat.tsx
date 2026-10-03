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
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  /** The band's lead figure: one step larger than its neighbours. */
  emphasis?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm text-text-muted">{label}</dt>
      <dd
        className={`font-semibold tabular-nums tracking-tight text-text ${
          emphasis ? "text-3xl" : "text-2xl"
        }`}
      >
        {value}
      </dd>
      {note && <dd className="text-xs text-text-muted">{note}</dd>}
    </div>
  );
}
