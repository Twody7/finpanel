const DECIMAL = /^[+-]?\d+(\.\d+)?$/;

/** A decimal string in the household's number format, two decimals minimum. Never via Number. */
export function formatDecimal(value: string, locale: string): string {
  if (!DECIMAL.test(value.trim())) return value;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(
    value.trim() as never,
  );
}

const YEAR_PATTERNS = [/^(\d{4})-\d{2}/, /^\d{1,2}\/(\d{4})$/];

/**
 * Short month name for a header the parser read as a month, with the year when the header
 * text carries one (ISO date, YYYY-MM, MM/YYYY). No month: the raw text.
 */
export function formatHeader(
  text: string,
  month: number | null,
  vocab: string,
): string {
  if (month === null) return text;
  const year = YEAR_PATTERNS.map((p) => p.exec(text.trim())?.[1]).find(Boolean);
  const date = new Date(Date.UTC(year ? Number(year) : 2000, month - 1, 1));
  return new Intl.DateTimeFormat(vocab, {
    month: "short",
    ...(year ? { year: "numeric" as const } : {}),
    timeZone: "UTC",
  }).format(date);
}
