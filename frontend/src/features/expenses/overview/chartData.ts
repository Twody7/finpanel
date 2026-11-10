import type { Category } from "@/features/categories/useCategories";
import {
  abs,
  compare,
  fromUnits,
  negate,
  ratio,
  sign,
  sum,
  toUnits,
} from "@/shared/decimal";
import type { Summary, Year } from "../api";
import { addMonths } from "../month";

export type YearMonth = Year["months"][number];

export type Bar = {
  categoryId: string;
  colour?: Colour;
  label: string;
  emoji: string;
  amount: string;
  ratio: number;
};
export const TOP_CATEGORIES = 6;

const byDesc = (a: { amount: string }, b: { amount: string }) =>
  compare(b.amount, a.amount);
const larger = (a: string, b: string) => (compare(a, b) >= 0 ? a : b);

export const UNCATEGORISED = "uncategorised";
export const OTHER = "other";

export type Colour = {
  /** CSS colour for SVG fills and inline styles. */
  css: string;
  /** Literal Tailwind class (kept by the scanner) for HTML swatches. */
  swatch: string;
};
const SWATCHES = [
  "bg-chart-1",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
  "bg-chart-5",
  "bg-chart-6",
] as const;
const GREY: Colour = {
  css: "rgb(var(--chart-other))",
  swatch: "bg-chart-other",
};

/** Round a positive amount up to a readable scale maximum (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 x 10^n). */
export function niceMax(amount: string): string {
  const u = toUnits(amount);
  if (u <= 0n) return fromUnits(0n);
  let p = 1n;
  while (p * 10n <= u) p *= 10n;
  for (const m of [10n, 15n, 20n, 25n, 30n, 40n, 50n, 60n, 80n, 100n]) {
    if (p * m >= u * 10n) return fromUnits((p * m + 9n) / 10n);
  }
  return fromUnits(p * 10n);
}

/**
 * Stack segment heights (px, bottom to top) from `base` upwards. Zero heights are skipped. A
 * surface gap separates segments, except where a segment is no thicker than the gap; every
 * rect is at least 1px and never extends below the baseline.
 */
export function stackRects(heights: number[], base: number, gap: number) {
  const last = heights.reduce((acc, h, k) => (h > 0 ? k : acc), -1);
  const rects: { index: number; y: number; h: number; top: boolean }[] = [];
  let cursor = base;
  heights.forEach((h, index) => {
    if (h <= 0) return;
    cursor -= h;
    const top = index === last;
    const gapped = !top && h > gap;
    const hh = Math.max(gapped ? h - gap : h, 1);
    const y = Math.min(cursor + (gapped ? gap : 0), base - hh);
    rects.push({ index, y, h: hh, top });
  });
  return rects;
}

export function monthBars(
  s: Summary,
  categories: Category[],
  colour: (id: string) => Colour = () => GREY,
) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const bars: Bar[] = [];
  const refunds: Bar[] = [];
  const income: Bar[] = [];
  for (const { category_id, total } of s.categories) {
    const c = byId.get(category_id);
    if (!c) continue;
    const bar = {
      categoryId: c.id,
      label: c.name,
      emoji: c.emoji,
      amount: abs(total),
      ratio: 0,
      colour: colour(c.id),
    };
    if (c.kind === "income") income.push(bar);
    else if (sign(total) < 0) bars.push(bar);
    else if (sign(total) > 0) refunds.push(bar);
  }
  bars.sort(byDesc);
  income.sort(byDesc);
  const showUncategorised = s.source === "live" && s.unsorted > 0;
  const scale = [
    ...bars.map((b) => b.amount),
    showUncategorised ? s.unsorted_out_total : "0",
  ].reduce(larger, "0");
  for (const b of bars) b.ratio = ratio(b.amount, scale);
  return {
    bars,
    refunds,
    income,
    uncategorised: showUncategorised
      ? {
          amount: s.unsorted_out_total,
          count: s.unsorted,
          ratio: ratio(s.unsorted_out_total, scale),
        }
      : null,
  };
}

/**
 * The twelve months up to and including `current`, oldest first, from the months of up to two
 * years. A month the API did not mention is empty: no data, which is not zero spending.
 */
export function lastTwelveMonths(
  months: YearMonth[],
  current: string,
): YearMonth[] {
  return Array.from({ length: 12 }, (_, i) => {
    const month = addMonths(current, i - 11);
    return (
      months.find((m) => m.month === month) ?? {
        month,
        source: "empty",
        spent: "0.0000",
        income: "0.0000",
        net: "0.0000",
        categories: [],
        sorted_count: 0,
        transaction_count: 0,
        unsorted_out_total: "0.0000",
      }
    );
  });
}

/**
 * Stacked-column data for a run of months (in practice the last twelve): the top expense
 * categories over those months, everything else as Other, and one scale for them all. Its
 * `colour` is the single category colour key: every chart and swatch that shows a category
 * takes its colour from here, so a category looks the same everywhere.
 */
export function yearSeries(input: YearMonth[], categories: Category[]) {
  const expense = new Set(
    categories.filter((c) => c.kind !== "income").map((c) => c.id),
  );
  const annual = new Map<string, string>();
  for (const m of input)
    for (const { category_id, total } of m.categories)
      if (expense.has(category_id))
        annual.set(
          category_id,
          sum([annual.get(category_id) ?? "0", negate(total)]),
        );
  const top = [...annual.entries()]
    .sort((a, b) => compare(b[1], a[1]))
    .slice(0, TOP_CATEGORIES)
    .map(([id]) => id);
  const keys = [...top, OTHER];
  // The top categories get a slot each, in the kit's categorical order; all else is grey.
  const colour = (id: string): Colour => {
    const slot = top.indexOf(id);
    return slot < 0
      ? GREY
      : { css: `rgb(var(--chart-${slot + 1}))`, swatch: SWATCHES[slot]! };
  };
  const months = input.map((m) => {
    const spend = new Map<string, string>();
    for (const { category_id, total } of m.categories) {
      if (!expense.has(category_id)) continue;
      const key = top.includes(category_id) ? category_id : OTHER;
      spend.set(key, sum([spend.get(key) ?? "0", negate(total)]));
    }
    return {
      month: m.month,
      source: m.source,
      segments: keys.map((key) => ({
        key,
        amount: spend.get(key) ?? "0.0000",
      })),
      // Outflow still to categorise is real spending not yet in a category; only live months have it.
      uncategorised:
        m.source === "live" && sign(m.unsorted_out_total) > 0
          ? m.unsorted_out_total
          : "0.0000",
      income: m.income,
      spent: m.spent,
    };
  });
  // Refund categories are clamped to zero height, so a stack can exceed its net `spent`; the
  // scale covers every stack (uncategorised on top), every income tick and `spent`, so
  // nothing is clamped and nothing overflows.
  const stackOf = (m: (typeof months)[number]) =>
    sum([
      ...m.segments.filter((s) => sign(s.amount) > 0).map((s) => s.amount),
      m.uncategorised,
    ]);
  const tallest = months
    .flatMap((m) => [m.spent, stackOf(m), m.income])
    .reduce(larger, "0.0000");
  const max = niceMax(tallest);
  const half = fromUnits(toUnits(max) / 2n);
  return {
    keys,
    months,
    max,
    half,
    colour,
    hasUncategorised: months.some((m) => sign(m.uncategorised) > 0),
  };
}

export type YearSeries = ReturnType<typeof yearSeries>;

/** Months of history before a usual is worth showing. */
export const USUAL_MIN_MONTHS = 3;

export type UsualRow = {
  categoryId: string;
  label: string;
  emoji: string;
  /** This month's spending, and the average over the months before it (both positive). */
  amount: string;
  average: string;
  /** amount - average: above the usual is positive. */
  difference: string;
  /** Bar and tick on one scale: the largest of any row's month or usual. */
  ratio: number;
  averageRatio: number;
};

/**
 * Each spending category this month against its usual: the average over the up to twelve
 * months before it that have data (a month with none is unknown, not zero). Rows run from
 * the biggest change, either way, to the smallest. Income categories and refunds are not
 * spending; a category's spending in a month is its outgoing total.
 */
export function usualComparison(
  month: string,
  months: YearMonth[],
  summary: Pick<Summary, "categories">,
  categories: Category[],
) {
  const from = addMonths(month, -12);
  const prior = months.filter(
    (m) => m.month >= from && m.month < month && m.source !== "empty",
  );
  const spending = (cs: { category_id: string; total: string }[]) => {
    const out = new Map<string, string>();
    for (const { category_id, total } of cs)
      if (sign(total) < 0) out.set(category_id, abs(total));
    return out;
  };
  const now = spending(summary.categories);
  const before = prior.map((m) => spending(m.categories));
  const n = BigInt(Math.max(prior.length, 1));
  const rows: UsualRow[] = [];
  for (const c of categories) {
    if (c.kind === "income") continue;
    const amount = now.get(c.id) ?? "0";
    const total = sum(before.map((b) => b.get(c.id) ?? "0"));
    if (sign(amount) === 0 && sign(total) === 0) continue;
    const average = fromUnits(toUnits(total) / n);
    rows.push({
      categoryId: c.id,
      label: c.name,
      emoji: c.emoji,
      amount: fromUnits(toUnits(amount)),
      average,
      difference: sum([amount, negate(average)]),
      ratio: 0,
      averageRatio: 0,
    });
  }
  rows.sort((a, b) => compare(abs(b.difference), abs(a.difference)));
  const scale = rows.reduce(
    (m, r) => larger(m, larger(r.amount, r.average)),
    "0",
  );
  for (const r of rows) {
    r.ratio = ratio(r.amount, scale);
    r.averageRatio = ratio(r.average, scale);
  }
  return { months: prior.length, rows };
}

/**
 * Compact units for money, whatever the locale: thousands, millions, billions, trillions.
 * Each takes over from the value that would round to 1000 of the unit below (999 995 is
 * "1M", never "1000k"). Below 1000, whole units with no suffix.
 */
const COMPACT_UNITS = [
  { exp: 12, suffix: "T", from: "999995000000" },
  { exp: 9, suffix: "B", from: "999995000" },
  { exp: 6, suffix: "M", from: "999995" },
  { exp: 3, suffix: "k", from: "999.5" },
] as const;

/**
 * Money in compact form for a chart's axis: "1,25M €", "£1.25M", "−150k €". The locale's
 * digits, decimal separator and currency position; the suffix (k, M, B, T) glued to the
 * number in every language; at most two decimals; the true minus sign. Scaled from the
 * decimal string ("1250000e-6"), never through a float.
 */
function compactMoney(locale: string, currency: string) {
  const options = {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 0,
  } as const;
  const scaled = new Intl.NumberFormat(locale, {
    ...options,
    maximumFractionDigits: 2,
  });
  const whole = new Intl.NumberFormat(locale, {
    ...options,
    maximumFractionDigits: 0,
  });
  return (v: string) => {
    const size = abs(v);
    const unit = COMPACT_UNITS.find((u) => compare(size, u.from) >= 0);
    const parts = unit
      ? scaled.formatToParts(`${v}e-${unit.exp}` as never)
      : whole.formatToParts(v as never);
    let last = -1;
    parts.forEach((p, i) => {
      if (p.type === "integer" || p.type === "fraction") last = i;
    });
    return parts
      .map((p, i) =>
        p.type === "minusSign"
          ? "\u2212"
          : i === last && unit
            ? p.value + unit.suffix
            : p.value,
      )
      .join("");
  };
}

/**
 * The y axis's money, the same in every trend view: whole units, the narrow symbol. `compact`
 * for an axis reaching six figures or more: "€400k", "1,25M €" (`compactMoney`).
 */
export const axisMoney = (
  locale: string,
  currency: string,
  opts: { compact?: boolean } = {},
) => {
  if (opts.compact) return compactMoney(locale, currency);
  const f = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  });
  return (v: string) => f.format(v as never);
};
