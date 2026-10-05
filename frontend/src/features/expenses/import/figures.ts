const DECIMAL = /^[+-]?\d+(\.\d+)?$/;

/** A decimal string in the household's number format, two decimals minimum. Never via Number. */
export function formatDecimal(value: string, locale: string): string {
  if (!DECIMAL.test(value.trim())) return value;
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(
    value.trim() as never,
  );
}
