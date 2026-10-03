const DECIMAL = /^[+-]?\d+(\.\d+)?$/;

/** A decimal string in the household's number format, two decimals minimum. Never via Number. */
export function formatDecimal(value: string, locale: string): string {
  if (!DECIMAL.test(value.trim())) return value;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(
    value.trim() as never,
  );
}

/**
 * Short month name for a header the parser read as a month, with the year when the header
 * carried one, so "Jan 2025" and "Jan 2026" stay apart. No month: the raw text.
 */
export function formatHeader(
  text: string,
  month: number | null,
  vocab: string,
  year?: number | null,
): string {
  if (month === null) return text;
  const date = new Date(Date.UTC(year ?? 2000, month - 1, 1));
  return new Intl.DateTimeFormat(vocab, {
    month: "short",
    ...(year ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  }).format(date);
}
