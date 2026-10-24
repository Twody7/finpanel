import { formatMoney, formatUnits } from "@/shared/format";
import type { Instrument, Kind } from "./api";

/** Kinds in the order the split, its legend and the holdings groups all use. */
export const KINDS: Kind[] = ["etf", "stock", "fund", "crypto", "other"];

/** Each kind's colour in the split: fixed per kind, never assigned by rank. */
export const KIND_SWATCH: Record<Kind, string> = {
  etf: "bg-chart-1",
  stock: "bg-chart-5",
  fund: "bg-chart-2",
  crypto: "bg-chart-6",
  other: "bg-chart-other",
};

/**
 * Units as a line shows them: at most 4 decimals for shares and funds, which brokers deal in
 * whole or slightly fractional units, and 8 for coins and anything else.
 */
export const lineUnits = (
  units: string,
  kind: Kind,
  locale: string,
  signDisplay?: "exceptZero",
) =>
  formatUnits(units, locale, {
    maxDecimals: kind === "crypto" || kind === "other" ? 8 : 4,
    signDisplay,
  });

/**
 * A unit price, in the listing's currency. Below 1 it keeps at least two significant digits
 * (€0.0000042, never €0.00); from 1 up, the currency's own decimals. Decided from the decimal
 * string, never a float.
 */
export function formatPrice(amount: string, currency: string, locale: string) {
  const [whole = "", fraction = ""] = amount.replace(/^[+-]/, "").split(".");
  if (/[1-9]/.test(whole) || !/[1-9]/.test(fraction)) {
    return formatMoney(amount, currency, locale);
  }
  const firstDigit = fraction.search(/[1-9]/) + 1;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: Math.max(2, firstDigit + 1),
  })
    .format(amount as never)
    .replace("-", "−");
}

/** "VWRL · Amsterdam"; a coin shows its symbol only, since its "exchange" is the price source. */
export const listingLabel = (i: Instrument) =>
  i.kind === "crypto" ? i.symbol : `${i.symbol} · ${i.exchange_name}`;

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

const pad = (n: number) => String(n).padStart(2, "0");

/** A time of day the way every investments screen says it, in the household's own convention:
 *  "8:10 AM" (never "08:10 AM"), or "08:10" where hours take two digits. */
export const clockTime = (at: Date, locale: string) =>
  new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(at);

const localDay = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * When an instant was, the way the page says it: "today" or "yesterday", else "Mon 20 Oct",
 * and the local time. The day words and names are vocabulary (`vocab`, the UI language with
 * the household's region); the time's digits are typography (`locale`).
 */
export function when(iso: string, now: Date, vocab: string, locale: string) {
  const at = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const day = localDay(at);
  const time = clockTime(at, locale);
  const date = new Intl.DateTimeFormat(vocab, {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(at);
  const kind =
    day === localDay(now)
      ? ("today" as const)
      : day === localDay(yesterday)
        ? ("yesterday" as const)
        : ("date" as const);
  return { kind, date, time };
}

/** A stale price's age in the unit a person would use: hours, then days, then weeks. */
export function age(iso: string, now: Date) {
  const hours = Math.max(
    1,
    Math.floor((now.getTime() - new Date(iso).getTime()) / 3_600_000),
  );
  if (hours < 24) return { unit: "hours" as const, count: hours };
  const days = Math.floor(hours / 24);
  if (days < 14) return { unit: "days" as const, count: days };
  return { unit: "weeks" as const, count: Math.floor(days / 7) };
}

/**
 * How old a closing price is: whole days from the day it closed to today (local), never less
 * than one. Its `as_of` is that day's last second in UTC, which reads a day late east of UTC.
 */
export function closeAge(day: string, now: Date) {
  const [y, m, d] = day.split("-").map(Number);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.max(
    1,
    Math.round((today - Date.UTC(y!, m! - 1, d!)) / 86_400_000),
  );
  if (days < 14) return { unit: "days" as const, count: days };
  return { unit: "weeks" as const, count: Math.floor(days / 7) };
}

/** "Mon 20 Oct", for a calendar day: in UTC, so it never slips a day. */
export function weekDay(day: string, vocab: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(vocab, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/** "23 Oct", for a calendar day ("YYYY-MM-DD"): formatted in UTC so it never slips a day. */
export function shortDay(day: string, vocab: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/** Whether a calendar day is its month's last: a change from then is "since <month> close". */
export function isMonthEnd(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate() === d;
}
