import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TrackerPeriod } from "./api";

/**
 * The tracker page's period (UX §2.2): each year with entries, oldest first, then All time,
 * as one segmented radio group. Arrows move and select, Home and End jump, and only the
 * chosen option is a tab stop. From five or so years the frame scrolls inside itself, with
 * the chosen one scrolled into view, so the page never scrolls sideways.
 */
export function PeriodControl({
  years,
  value,
  onChange,
}: {
  years: number[];
  value: TrackerPeriod;
  onChange: (period: TrackerPeriod) => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLDivElement>(null);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const options: { value: TrackerPeriod; label: string }[] = [
    ...[...years]
      .sort((a, b) => a - b)
      .map((y) => ({ value: y as TrackerPeriod, label: String(y) })),
    { value: "all", label: t("trackers.period.all") },
  ];
  const chosen = Math.max(
    options.findIndex((o) => o.value === value),
    0,
  );

  // The chosen segment in view on mount, as Admin's tab strip does.
  useLayoutEffect(() => {
    const box = frame.current;
    const el = refs.current[chosen];
    if (!box || !el) return;
    // The frame is positioned, so a segment's offset is from its edge.
    const left = el.offsetLeft;
    if (
      left < box.scrollLeft ||
      left + el.offsetWidth > box.scrollLeft + box.clientWidth
    )
      box.scrollLeft = left - (box.clientWidth - el.offsetWidth) / 2;
    // Once: later changes come from the person, who already sees the segment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const n = options.length;
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (i + 1) % n
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (i - 1 + n) % n
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? n - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    onChange(options[to]!.value);
    refs.current[to]?.focus();
  };

  return (
    <div
      ref={frame}
      role="radiogroup"
      aria-label={t("trackers.period.label")}
      className="relative inline-flex h-10 max-w-full gap-0.5 overflow-x-auto rounded-md border border-border bg-surface-subtle p-0.5"
    >
      {options.map((o, i) => {
        const on = i === chosen;
        return (
          <button
            key={String(o.value)}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={`flex min-w-[3.5rem] shrink-0 items-center justify-center whitespace-nowrap rounded-[calc(var(--radius-md)-3px)] px-3 text-sm tabular-nums text-text transition-colors ${on ? "bg-surface font-medium shadow-sm ring-1 ring-border" : "hover:bg-surface/60"}`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
