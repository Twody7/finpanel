import type { Year } from "@/features/expenses/api";
import { addMonths } from "@/features/expenses/month";
import { niceMax } from "@/features/expenses/overview/chartData";
import { compare, fromUnits, ratio, toUnits } from "@/shared/decimal";

export type TrendMonth = {
  month: string;
  spent: string;
  income: string;
  net: string;
  source: "live" | "imported" | "empty";
};

/** The plot's SVG user space: wide and flat, stretched to the box (preserveAspectRatio none). */
export const VIEW_W = 1200;
export const VIEW_H = 100;

/**
 * The twelve months up to and including `current`, oldest first, from the months of up to two
 * years. A month the API did not mention is empty: no data, which is not zero spending.
 */
export function lastTwelve(
  months: Year["months"],
  current: string,
): TrendMonth[] {
  return Array.from({ length: 12 }, (_, i) => {
    const month = addMonths(current, i - 11);
    const found = months.find((x) => x.month === month);
    return found
      ? {
          month,
          spent: found.spent,
          income: found.income,
          net: found.net,
          source: found.source,
        }
      : { month, spent: "0", income: "0", net: "0", source: "empty" };
  });
}

const larger = (a: string, b: string) => (compare(a, b) >= 0 ? a : b);
const share = (v: string, top: string) =>
  Math.min(Math.max(ratio(v, top), 0), 1);

/**
 * Geometry for spending bars under an income line, on one shared scale. `bar` and `line` are
 * heights as fractions of the plot (0..1), `x` a column's centre as a fraction of its width;
 * the month's own figures ride along for the tooltip and the table. Each column is an equal
 * slot, so a bar, its marker and the line's vertex share one centre. The line is a run of
 * segments rather than one path, so an empty month leaves a gap instead of a line drawn
 * through a month with no data; the segment into the running month is dashed, because that
 * month's income is still arriving.
 */
export function trendChart(months: TrendMonth[], current: string) {
  const present = months.filter((m) => m.source !== "empty");
  const peak = present
    .flatMap((m) => [m.spent, m.income])
    .reduce(larger, "0.0000");
  const top = niceMax(peak);
  const half = fromUnits(toUnits(top) / 2n);
  const n = months.length;
  const columns = months.map((m, i) => {
    const empty = m.source === "empty";
    return {
      ...m,
      x: (i + 0.5) / n,
      running: m.month === current,
      bar: empty ? null : share(m.spent, top),
      line: empty ? null : share(m.income, top),
    };
  });
  const segments = columns.flatMap((b, to) => {
    const a = columns[to - 1];
    if (!a || a.line === null || b.line === null) return [];
    return [
      {
        from: to - 1,
        to,
        x1: a.x * VIEW_W,
        y1: (1 - a.line) * VIEW_H,
        x2: b.x * VIEW_W,
        y2: (1 - b.line) * VIEW_H,
        dashed: b.running,
      },
    ];
  });
  return { top, half, empty: toUnits(peak) <= 0n, columns, segments };
}

export type TrendColumn = ReturnType<typeof trendChart>["columns"][number];
