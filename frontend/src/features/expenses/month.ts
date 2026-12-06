/** Months travel as "YYYY-MM" strings: in the URL, in API params and in query keys. */
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export const isMonth = (v: unknown): v is string =>
  typeof v === "string" && MONTH.test(v);

const fmt = (year: number, month: number) =>
  `${year}-${String(month).padStart(2, "0")}`;

export const currentMonth = (now = new Date()) =>
  fmt(now.getFullYear(), now.getMonth() + 1);

export function addMonths(m: string, n: number): string {
  const index = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n;
  return fmt(Math.floor(index / 12), (index % 12) + 1);
}

/** The latest of the given months; "YYYY-MM" strings order correctly as plain strings. */
export const maxMonth = (...ms: (string | null | undefined)[]) =>
  ms.filter(isMonth).reduce((a, b) => (b > a ? b : a));

export const yearOf = (m: string) => Number(m.slice(0, 4));

/**
 * "September 2026". A month name is vocabulary: pass `displayLocale(i18n.language, locale)`.
 * Formatted in UTC so the label never slips a month at a timezone boundary.
 */
export function monthLabel(
  m: string,
  locale: string,
  style: "long" | "short" = "long",
) {
  const date = new Date(Date.UTC(yearOf(m), Number(m.slice(5, 7)) - 1, 1));
  return new Intl.DateTimeFormat(locale, {
    month: style,
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/** "September" (or "Sep"): the month on its own, for sentences. Same vocabulary rule as `monthLabel`. */
export function monthName(
  m: string,
  locale: string,
  style: "long" | "short" = "long",
) {
  const date = new Date(Date.UTC(yearOf(m), Number(m.slice(5, 7)) - 1, 1));
  return new Intl.DateTimeFormat(locale, {
    month: style,
    timeZone: "UTC",
  }).format(date);
}

/** Today as "YYYY-MM-DD" in the person's own time zone: a date input's value. */
export const todayIso = (now = new Date()) =>
  `${fmt(now.getFullYear(), now.getMonth() + 1)}-${String(now.getDate()).padStart(2, "0")}`;
