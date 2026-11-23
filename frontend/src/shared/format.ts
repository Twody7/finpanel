/**
 * `formatDate`'s default fields, for a caller that adds one (a `timeZone`) and keeps the rest.
 *
 * `dateStyle: "medium"` is the trap: numeric in pt-PT/de-DE but word-bearing in en-GB,
 * es-ES, fr-FR and pt-BR — so `formatDate` is unambiguously typography (never spells a
 * word) with explicit numeric fields instead. Verified byte-identical to the old
 * `{dateStyle:"medium",timeStyle:"short"}` default for pt-PT: "23/03/2027, 22:03" and
 * "28/09/2026, 23:22" are unchanged; es-ES/fr-FR/pt-BR, which used to spell a month here,
 * are now numeric too.
 */
export const DATE_TIME: Intl.DateTimeFormatOptions = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
};

export const formatDate = (
  iso: string,
  locale: string,
  opts: Intl.DateTimeFormatOptions = DATE_TIME,
) => new Intl.DateTimeFormat(locale, opts).format(new Date(iso));

/**
 * Vocabulary follows the UI language; typography follows the household locale.
 *
 * Look at what `Intl` is being asked to produce, not at who is asking. If the output
 * contains a word a translator would have to translate — a month or weekday name, a
 * currency's name, a country's name, "3 days ago" — it is vocabulary: source `i18n.language`.
 * If the output is digits, separators, field order, symbol placement, 12h/24h, it is
 * typography: source `useLocale()` (the household locale).
 *
 * When a single string carries both (a long date: "23 March 2027" — English word, British
 * day-first order), this composes `${language}-${region}` — language from the UI, region
 * from the household locale: `("en", "pt-PT")` → `"en-PT"`. Falls back to the bare
 * `language` when the household locale carries no region or fails to parse; this must never
 * throw, since it runs on every render of the strings that use it.
 *
 * Never use this for money: `formatMoney` keeps the full household locale, always — `en-PT`
 * money would render `€83.30`, dot decimal, leading symbol, wrong for a pt-PT household.
 */
export function displayLocale(
  language: string,
  householdLocale: string,
): string {
  try {
    const region = new Intl.Locale(householdLocale).region;
    return region ? `${language}-${region}` : language;
  } catch {
    return language;
  }
}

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
 * negative balance, and it is the true minus sign (U+2212) rather than the keyboard hyphen
 * Intl emits, which reads short and detached beside tabular figures. Display only: never
 * parse this string back into a number.
 */
export const formatMoney = (
  amount: string | number,
  currency: string,
  locale: string,
  opts: {
    signDisplay?: "auto" | "always" | "exceptZero";
    /** A price per unit, quoted to 4 decimals as suppliers do; money's own scale otherwise. */
    minimumFractionDigits?: number;
    maximumFractionDigits?: number;
  } = {},
) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: opts.minimumFractionDigits,
    maximumFractionDigits: opts.maximumFractionDigits,
    // "US$", "CA$" etc. disambiguate $ when currencies mix, but the plain symbol reads
    // cleaner — callers that show more than one currency at once must label each amount
    // with its currency explicitly rather than lean on this disambiguated prefix.
    currencyDisplay: "narrowSymbol",
    signDisplay: opts.signDisplay ?? "auto",
  })
    .format(amount as never)
    .replace("-", "\u2212");

/**
 * A number of units (shares, coins) from the API's decimal string, exactly: every decimal it
 * carries, up to `maxDecimals` (10, the ledger's scale), with trailing zeros trimmed
 * ("0.0004650900" → "0.00046509", "1737726.0000000000" → "1,737,726"). Intl reads the string
 * as a decimal, so a cap rounds the digits as written, never a binary float. Typography is
 * the household's (`useLocale()`); a negative takes the true minus sign, as money does.
 */
export const formatUnits = (
  units: string,
  locale: string,
  opts: { maxDecimals?: number; signDisplay?: "auto" | "exceptZero" } = {},
) =>
  new Intl.NumberFormat(locale, {
    maximumFractionDigits: opts.maxDecimals ?? 10,
    signDisplay: opts.signDisplay ?? "auto",
  })
    .format(units as never)
    .replace("-", "\u2212");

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

/** The currency's symbol as money shows it ("€", "$"), for a label such as "€ per kWh". */
export function currencySymbol(currency: string, locale: string) {
  const part = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  })
    .formatToParts(0)
    .find((p) => p.type === "currency");
  return part?.value ?? currency;
}

/** The household's decimal mark: "." for en-GB, "," for pt-PT. */
export function decimalMark(locale: string) {
  return (
    new Intl.NumberFormat(locale)
      .formatToParts(1.5)
      .find((p) => p.type === "decimal")?.value ?? "."
  );
}

/** A percentage the API sends in percent units ("3.03"), formatted exactly from the string. */
export const formatPct = (
  pct: string,
  locale: string,
  opts: { decimals: number; signed?: boolean },
) =>
  new Intl.NumberFormat(locale, {
    style: "percent",
    minimumFractionDigits: opts.decimals,
    maximumFractionDigits: opts.decimals,
    signDisplay: opts.signed ? "exceptZero" : "auto",
  })
    // "3.03e-2" is the same decimal as 0.0303, without a float on the way.
    .format(`${pct}e-2` as never)
    .replace("-", "−");
