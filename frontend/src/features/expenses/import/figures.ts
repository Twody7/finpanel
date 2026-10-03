const DECIMAL = /^[+-]?\d+(\.\d+)?$/;
const ISO_DATE = /^(\d{4})-(\d{2})-\d{2}/;

/** A decimal string in the household's number format, two decimals minimum. Never via Number. */
export function formatDecimal(value: string, locale: string): string {
  if (!DECIMAL.test(value.trim())) return value;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(
    value.trim() as never,
  );
}

/** "Jan 2026" for an ISO date header; any other header text is shown as it came. */
export function formatHeader(text: string, vocab: string): string {
  const m = ISO_DATE.exec(text.trim());
  if (!m) return text;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  if (Number.isNaN(date.getTime())) return text;
  return new Intl.DateTimeFormat(vocab, {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}
