export const formatDate = (
  iso: string,
  locale: string,
  opts: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
  },
) => new Intl.DateTimeFormat(locale, opts).format(new Date(iso));

/**
 * Job durations, in the units a person would use: "1.4s" for anything under a minute,
 * "2:07" above it. Raw milliseconds ("143221 ms") are developer output.
 */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * Money, from the string the API serves.
 *
 * `Numeric(18,4)` arrives as a decimal string; `Intl.NumberFormat.format` accepts strings
 * directly, so it never goes through `parseFloat` and never loses a cent to binary floating
 * point. The sign is kept explicit because colour alone must not be the signal for a
 * negative balance.
 */
export const formatMoney = (
  amount: string | number,
  currency: string,
  locale: string,
) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    // "US$", "CA$" etc. disambiguate $ when currencies mix, but the plain symbol reads
    // cleaner — callers that show more than one currency at once must label each amount
    // with its currency explicitly rather than lean on this disambiguated prefix.
    currencyDisplay: "narrowSymbol",
    signDisplay: "auto",
  }).format(amount as never);

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
  ["second", 1],
];

/**
 * "4 minutes ago", the register a person uses for "when did this last work".
 *
 * Unlike `formatMoney`/`formatDate`, `locale` here must be the UI language (`i18n.language`),
 * not the household's own locale: "3 days ago" is a phrase the interface says, not a number
 * or date it formats, so it follows whatever language the rest of the screen is in. A caller
 * with a household on `pt-PT` and an English-only UI (today, the only UI) still gets English.
 */
export function formatRelative(iso: string, locale: string, now = new Date()) {
  const seconds = (new Date(iso).getTime() - now.getTime()) / 1000;
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size || unit === "second") {
      return format.format(Math.round(seconds / size), unit);
    }
  }
  return format.format(0, "second");
}
