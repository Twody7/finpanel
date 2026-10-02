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

/** Literal class names so Tailwind's scanner keeps them. Slot 7 is the neutral "other". */
export const SWATCH = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
  "bg-chart-6",
] as const;

/** CSS colour for a series key at its position in `keys`; "other" is always neutral. */
export const seriesColour = (key: string, index: number) =>
  key === "other"
    ? "rgb(var(--chart-other))"
    : `rgb(var(--chart-${index + 1}))`;

export const CARD = "rounded-lg bg-surface-muted p-4";
