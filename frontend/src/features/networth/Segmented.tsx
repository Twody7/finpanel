import { useId, useRef, type KeyboardEvent } from "react";

/**
 * A choice of a few options in one row, as a radio group with a visible label: arrow keys
 * move and select, Home and End jump, and only the chosen option is a tab stop (the rule
 * "How often" follows in Expenses' ScheduleFields). The chosen one is marked by its fill and
 * ring, not colour alone. 44px tall on a phone, a finger's width. An option that can't be
 * chosen now is `aria-disabled`, not `disabled`: it stays in view with its reason in the
 * hint, presses do nothing and the arrow keys pass over it.
 */
export function Segmented<T extends string>({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  /** A muted line under the options, read with the group. */
  hint?: string;
  options: { value: T; label: string; disabled?: boolean }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const labelId = useId();
  const hintId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const n = options.length;
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : null;
    const start =
      step !== null
        ? i + step
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? n - 1
            : null;
    if (start === null) return;
    e.preventDefault();
    // The next option that can be chosen, in the key's direction (Home forward, End back).
    const dir = step ?? (e.key === "Home" ? 1 : -1);
    for (let k = 0, at = start; k < n; k++, at += dir) {
      const to = (at + n) % n;
      if (options[to]!.disabled) continue;
      onChange(options[to]!.value);
      refs.current[to]?.focus();
      return;
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-sm font-medium text-text">
        {label}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={hint ? hintId : undefined}
        className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
      >
        {options.map((o, i) => {
          const on = o.value === value;
          return (
            <button
              key={o.value}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-disabled={o.disabled || undefined}
              tabIndex={on ? 0 : -1}
              onClick={() => {
                if (!o.disabled) onChange(o.value);
              }}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`flex min-h-11 items-center justify-center rounded-[calc(var(--radius-md)-3px)] px-3 text-center text-sm leading-tight text-text transition-colors aria-disabled:cursor-not-allowed aria-disabled:text-text-muted sm:min-h-9 ${on ? "bg-surface font-medium shadow-sm ring-1 ring-border" : o.disabled ? "" : "hover:bg-surface/60"}`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {hint && (
        <p id={hintId} className="text-sm text-text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
