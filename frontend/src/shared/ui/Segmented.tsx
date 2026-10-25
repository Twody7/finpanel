/**
 * A small toggle group: one pressed button per option (TrendChart's Total / By category, the
 * Value card's range). Not tabs: there is no tab panel, every button is in the tab order and
 * Enter or Space chooses it. Choosing never moves focus.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  /** The group's accessible name. */
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={`min-h-7 whitespace-nowrap rounded-[calc(var(--radius-md)-3px)] px-2.5 text-xs text-text transition-colors ${
            o.value === value
              ? "bg-surface font-medium shadow-sm ring-1 ring-border"
              : "hover:bg-surface/60"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
