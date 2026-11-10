import {
  Bitcoin,
  Boxes,
  Briefcase,
  Building2,
  Shapes,
  type LucideIcon,
} from "lucide-react";
import { formatMoney, formatUnits } from "@/shared/format";
import type { Kind } from "./api";
import { TONES } from "./InstrumentLogo";

/** Kinds in the order the split, its legend and the holdings groups all use. */
export const KINDS: Kind[] = ["etf", "stock", "fund", "crypto", "other"];

/**
 * Each kind's colour in the split and beside its group's heading: fixed per kind, never
 * assigned by rank. Stocks are green, not indigo: the kit's blue and indigo can't be told
 * apart by colour-blind readers, and ETFs beside Stocks is the commonest pair (UX review
 * feedback-1 §1.4, validated with the dataviz palette check).
 */
export const KIND_SWATCH: Record<Kind, string> = {
  etf: "bg-chart-1",
  stock: "bg-chart-3",
  fund: "bg-chart-2",
  crypto: "bg-chart-6",
  other: "bg-chart-other",
};

/** Each kind's icon, in its badge in the By kind legend and beside its holdings' heading. */
export const KIND_ICON: Record<Kind, LucideIcon> = {
  etf: Boxes,
  stock: Building2,
  fund: Briefcase,
  crypto: Bitcoin,
  other: Shapes,
};

/** The tint of each kind's icon badge: its colour at 20%, the body text on it. */
export const KIND_TINT: Record<Kind, string> = {
  etf: TONES[1]!.fill,
  stock: TONES[3]!.fill,
  fund: TONES[2]!.fill,
  crypto: TONES[6]!.fill,
  other: TONES.other!.fill,
};

/** A chart fill's badge tint, for the slices coloured by rank. */
export const TINT: Record<string, string> = {
  "fill-chart-1": TONES[1]!.fill,
  "fill-chart-2": TONES[2]!.fill,
  "fill-chart-3": TONES[3]!.fill,
  "fill-chart-4": TONES[4]!.fill,
  "fill-chart-5": TONES[5]!.fill,
  "fill-chart-6": TONES[6]!.fill,
  "fill-chart-other": TONES.other!.fill,
};

/** The same colours as SVG fills, for the donut. */
export const KIND_FILL: Record<Kind, string> = {
  etf: "fill-chart-1",
  stock: "fill-chart-3",
  fund: "fill-chart-2",
  crypto: "fill-chart-6",
  other: "fill-chart-other",
};

/**
 * The ink of a % label drawn on each chart colour (UX review feedback-2 §3.3): the chart
 * colours are the same in both themes, so the ink is fixed per colour. The surface colour on
 * blue and indigo (the near-white text colour in dark), the brand navy (navy in both themes)
 * on the light fills. Indigo stays under 4.5:1 with any token; its label is a copy of the
 * legend's %, which keeps full contrast.
 */
export const INK: Record<string, string> = {
  "fill-chart-1": "fill-surface dark:fill-text",
  "fill-chart-5": "fill-surface dark:fill-text",
  "fill-chart-2": "fill-brand-navy",
  "fill-chart-3": "fill-brand-navy",
  "fill-chart-4": "fill-brand-navy",
  "fill-chart-6": "fill-brand-navy",
  "fill-chart-other": "fill-brand-navy",
};

/** The ink of each kind's label, by its colour. */
export const KIND_INK: Record<Kind, string> = {
  etf: INK["fill-chart-1"]!,
  stock: INK["fill-chart-3"]!,
  fund: INK["fill-chart-2"]!,
  crypto: INK["fill-chart-6"]!,
  other: INK["fill-chart-other"]!,
};

/**
 * "BTC, NVD", at most five, then "and 3 more": the symbols a tip names. `more` is the
 * translated "{{list}} and {{count}} more".
 */
export function symbolList(
  symbols: string[],
  more: (list: string, count: number) => string,
) {
  const list = symbols.slice(0, 5).join(", ");
  return symbols.length > 5 ? more(list, symbols.length - 5) : list;
}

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

/** Whether a calendar day ("YYYY-MM-DD") is today, on the local clock. */
export const isToday = (day: string, now: Date) => day === localDay(now);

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

/**
 * Whether a change compares with the day 30 days back, as "Last 30 days" says; with a
 * shorter history it starts later, and an ⓘ says "From 23 Oct". finpanel's days run on UTC.
 */
export function isLast30(baseDay: string, now: Date) {
  const back = new Date(now.getTime());
  back.setUTCDate(back.getUTCDate() - 30);
  return baseDay <= back.toISOString().slice(0, 10);
}

/** The day's move beside each price: a fixed slot, so every price's right edge lines up. */
export const DAY_SLOT = "min-w-[3.75rem]";
/**
 * The Price header's inset from the right: the day's slot (3.75rem) and the gap before it
 * (gap-1.5, 0.375rem), so the label stands over the prices rather than the moves.
 */
export const PRICE_HEADER_INSET = "[@container(min-width:52rem)]:pr-[4.125rem]";
