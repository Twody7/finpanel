import type { TFunction } from "i18next";
import type { Schedule } from "../api";

export type { Schedule };
export type Frequency = Schedule["frequency"];

/**
 * What the form holds while it is being filled in. A quarterly or yearly bill has no month
 * until one is picked (no silent default), and a custom one no months until ticked. Switching
 * frequency keeps both picks, so switching back restores them. `toSchedule` turns a finished
 * draft into the wire type.
 */
export type ScheduleDraft = {
  frequency: Frequency;
  due_month: number | null;
  months: number[];
};

export const MONTHLY: Schedule = { frequency: "monthly", due_month: null };

export const MONTHLY_DRAFT: ScheduleDraft = {
  frequency: "monthly",
  due_month: null,
  months: [],
};

export const toDraft = (s: Schedule): ScheduleDraft => ({
  frequency: s.frequency,
  due_month: s.due_month ?? null,
  months: s.months ?? [],
});

const ALL_MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/**
 * The schedule to send, or null while a bill still lacks its month(s). All twelve months
 * ticked is every month.
 */
export function toSchedule(d: ScheduleDraft): Schedule | null {
  if (d.frequency === "monthly") return MONTHLY;
  if (d.frequency === "custom") {
    const months = [...new Set(d.months)].sort((a, b) => a - b);
    if (months.length === 0) return null;
    if (months.length === 12) return MONTHLY;
    return { frequency: "custom", due_month: null, months };
  }
  if (d.due_month === null) return null;
  return { frequency: d.frequency, due_month: d.due_month };
}

/** Whether two schedules say the same, whether or not an unset field is sent. */
export const sameSchedule = (a: Schedule, b: Schedule) =>
  a.frequency === b.frequency &&
  (a.due_month ?? null) === (b.due_month ?? null) &&
  (a.months ?? []).join() === (b.months ?? []).join();

/** What to say while `toSchedule` is null: the month, or for custom at least one. */
export const scheduleError = (d: ScheduleDraft, t: TFunction) =>
  t(
    d.frequency === "custom"
      ? "expenses.schedule.pickMonths"
      : "expenses.schedule.pickMonth",
  );

/**
 * The draft after choosing `to`. Custom starts from the cycle or month already picked when
 * nothing is ticked yet; leaving custom picks its month only when one alone is ticked, never
 * one of several.
 */
export function switchFrequency(
  d: ScheduleDraft,
  to: Frequency,
): ScheduleDraft {
  if (to === "custom" && d.months.length === 0) {
    const seeded =
      d.frequency === "quarterly" || d.frequency === "yearly"
        ? dueMonths(d)
        : [];
    return { ...d, frequency: to, months: seeded };
  }
  if ((to === "quarterly" || to === "yearly") && d.frequency === "custom") {
    const [only, ...rest] = d.months;
    if (only !== undefined && rest.length === 0)
      return { ...d, frequency: to, due_month: only };
  }
  return { ...d, frequency: to };
}

/** Months (1-12, Jan to Dec) a bill falls due in; empty while a bill lacks its month(s). */
export function dueMonths(s: Schedule | ScheduleDraft): number[] {
  if (s.frequency === "monthly") return [...ALL_MONTHS];
  if (s.frequency === "custom")
    return [...(s.months ?? [])].sort((a, b) => a - b);
  const m = s.due_month ?? null;
  if (m === null) return [];
  if (s.frequency === "yearly") return [m];
  return [0, 3, 6, 9].map((k) => ((m - 1 + k) % 12) + 1).sort((a, b) => a - b);
}

/** One month's name in the given locale: UTC, so the zone never shifts the month. */
export const monthName = (
  locale: string,
  month: number,
  style: "short" | "long",
) =>
  new Intl.DateTimeFormat(locale, { month: style, timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, month - 1, 1)),
  );

/**
 * The frequency and, for a non-monthly bill, its months, kept apart for table cells that
 * stack them on two lines. Quarterly and custom always use short names; yearly the long name
 * unless `short`.
 */
export function scheduleParts(
  s: Schedule,
  locale: string,
  t: TFunction,
  opts: { short?: boolean } = {},
): { frequency: string; months: string | null } {
  const frequency = t(`expenses.schedule.${s.frequency}`);
  if (s.frequency === "monthly") return { frequency, months: null };
  const style = s.frequency === "yearly" && !opts.short ? "long" : "short";
  const months = dueMonths(s)
    .map((m) => monthName(locale, m, style))
    .join(", ");
  return { frequency, months: months || null };
}

/**
 * "Every month", "Every 3 months · Feb, May, Aug, Nov", "Every year · March" or
 * "Custom · Jan, Apr, Sep".
 */
export function formatSchedule(
  s: Schedule,
  locale: string,
  t: TFunction,
  opts: { short?: boolean } = {},
): string {
  const { frequency, months } = scheduleParts(s, locale, t, opts);
  return months
    ? t("expenses.schedule.summary", { frequency, months })
    : frequency;
}
