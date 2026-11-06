import { useId, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { FieldError } from "@/shared/ui/field";
import { displayLocale } from "@/shared/format";
import { useLocale } from "@/features/household/useLocale";
import {
  dueMonths,
  monthName,
  switchFrequency,
  type Frequency,
  type ScheduleDraft,
} from "./schedule";

const FREQUENCIES: Frequency[] = ["monthly", "quarterly", "yearly", "custom"];
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/** Arrow keys move and select, Home and End jump: the radio group's keyboard contract. */
function useRoving(count: number, select: (i: number) => void) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const to =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (i + 1) % count
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (i - 1 + count) % count
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? count - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    select(to);
    refs.current[to]?.focus();
  };
  return { refs, onKeyDown };
}

/**
 * "How often" and, for a non-monthly bill, "Due in": one month for quarterly or yearly, any
 * months for custom. There is no default month: the parent shows `error` (on submit) when the
 * draft needs one. Switching to monthly hides the chips but the draft keeps the picks.
 */
export function ScheduleFields({
  value,
  onChange,
  error,
  idPrefix,
}: {
  value: ScheduleDraft;
  onChange: (d: ScheduleDraft) => void;
  error?: string;
  idPrefix?: string;
}) {
  const { t, i18n } = useTranslation();
  const words = displayLocale(i18n.language, useLocale());
  const auto = useId();
  const id = idPrefix ?? auto;
  const howId = `${id}-how`;
  const dueId = `${id}-due`;
  const hintId = `${id}-also`;
  const errorId = `${id}-due-error`;
  const choose = (f: Frequency) => onChange(switchFrequency(value, f));
  const freq = useRoving(FREQUENCIES.length, (i) =>
    choose(FREQUENCIES[i] ?? value.frequency),
  );
  const custom = value.frequency === "custom";
  const ticked = new Set(value.months);
  const toggle = (m: number) =>
    onChange({
      ...value,
      months: ticked.has(m)
        ? value.months.filter((x) => x !== m)
        : [...value.months, m].sort((a, b) => a - b),
    });
  const mon = useRoving(12, (i) => onChange({ ...value, due_month: i + 1 }));

  const picked = value.due_month;
  const cycle = new Set(
    value.frequency === "quarterly" ? dueMonths(value) : [],
  );
  const others = dueMonths(value).filter((m) => m !== picked);
  const hint = custom
    ? ticked.size === 12
      ? t("expenses.schedule.everyMonth")
      : ""
    : value.frequency === "quarterly" && picked !== null
      ? t("expenses.schedule.alsoDue", {
          months: new Intl.ListFormat(words, {
            style: "long",
            type: "conjunction",
          }).format(others.map((m) => monthName(words, m, "long"))),
        })
      : "";
  const tabStop = picked !== null ? picked - 1 : 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span id={howId} className="text-sm font-medium text-text">
          {t("expenses.schedule.howOften")}
        </span>
        {/* Four in a row would wrap three of them onto two lines in a phone's dialog
            (measured at 390px), so a phone shows two rows of two. */}
        <div
          role="radiogroup"
          aria-labelledby={howId}
          className="grid grid-cols-2 gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5 sm:inline-grid sm:min-h-10 sm:w-auto sm:grid-cols-4"
        >
          {FREQUENCIES.map((f, i) => {
            const on = value.frequency === f;
            return (
              <button
                key={f}
                ref={(el) => {
                  freq.refs.current[i] = el;
                }}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                onClick={() => choose(f)}
                onKeyDown={(e) => freq.onKeyDown(e, i)}
                className={`flex min-h-9 items-center justify-center rounded-[calc(var(--radius-md)-3px)] px-2 text-center text-sm leading-tight text-text transition-colors sm:min-h-0 sm:px-3 ${on ? "bg-surface font-medium shadow-sm ring-1 ring-border" : "hover:bg-surface/60"}`}
              >
                {t(`expenses.schedule.${f}`)}
              </button>
            );
          })}
        </div>
      </div>
      {value.frequency !== "monthly" && (
        <div className="flex flex-col gap-1.5">
          <span id={dueId} className="text-sm font-medium text-text">
            {t("expenses.schedule.dueIn")}
          </span>
          <div
            role={custom ? "group" : "radiogroup"}
            aria-labelledby={dueId}
            aria-describedby={`${hintId}${error ? ` ${errorId}` : ""}`}
            className="grid max-w-sm grid-cols-6 gap-1.5"
          >
            {MONTHS.map((m, i) => {
              const on = custom ? ticked.has(m) : picked === m;
              const also = !custom && cycle.has(m) && !on;
              const look = `min-h-10 rounded-md border text-sm text-text transition-colors ${on ? "border-primary bg-primary-subtle font-semibold ring-1 ring-inset ring-primary" : also ? "border-dashed border-primary bg-surface" : "border-border-strong bg-surface hover:bg-surface-subtle"}`;
              // Custom months are toggles, each its own tab stop; one month is a radio
              // group with a roving tab stop.
              return custom ? (
                <button
                  key={m}
                  type="button"
                  aria-pressed={on}
                  aria-label={monthName(words, m, "long")}
                  onClick={() => toggle(m)}
                  className={look}
                >
                  {monthName(words, m, "short")}
                </button>
              ) : (
                <button
                  key={m}
                  ref={(el) => {
                    mon.refs.current[i] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={monthName(words, m, "long")}
                  tabIndex={i === tabStop ? 0 : -1}
                  onClick={() => onChange({ ...value, due_month: m })}
                  onKeyDown={(e) => mon.onKeyDown(e, i)}
                  className={look}
                >
                  {monthName(words, m, "short")}
                </button>
              );
            })}
          </div>
          <p
            id={hintId}
            aria-live="polite"
            className="text-xs text-text-muted empty:hidden"
          >
            {hint}
          </p>
          {error && <FieldError id={errorId}>{error}</FieldError>}
        </div>
      )}
    </div>
  );
}
