import { yearOf } from "../month";

/** "September" / "Sep": a month name without the year. Vocabulary, so pass displayLocale(). */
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

export const CARD = "rounded-lg bg-surface-muted p-4";
