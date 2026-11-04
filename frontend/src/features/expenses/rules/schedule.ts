import type { TFunction } from "i18next";
import type { Schedule } from "../api";

export type { Schedule };
export type Frequency = Schedule["frequency"];

/**
 * What the form holds while it is being filled in. A non-monthly bill has no month until one
 * is picked (no silent default), and switching to monthly keeps the pick so switching back
 * restores it. `toSchedule` turns a finished draft into the wire type.
 */
export type ScheduleDraft = { frequency: Frequency; due_month: number | null };

export const MONTHLY_DRAFT: ScheduleDraft = {
  frequency: "monthly",
  due_month: null,
};

export const toDraft = (s: Schedule): ScheduleDraft => ({
  frequency: s.frequency,
  due_month: s.due_month ?? null,
});

/** The schedule to send, or null while a quarterly or yearly bill still has no month. */
export function toSchedule(d: ScheduleDraft): Schedule | null {
  if (d.frequency === "monthly")
    return { frequency: "monthly", due_month: null };
  if (d.due_month === null) return null;
  return { frequency: d.frequency, due_month: d.due_month };
}

/** Months (1-12, Jan to Dec) a bill falls due in; empty while a non-monthly one has no month. */
export function dueMonths(s: Schedule | ScheduleDraft): number[] {
  if (s.frequency === "monthly")
    return Array.from({ length: 12 }, (_, i) => i + 1);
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
 * stack them on two lines. Quarterly always uses short names; yearly the long name unless
 * `short`.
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

/** "Every month", "Every 3 months · Feb, May, Aug, Nov" or "Every year · March". */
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
