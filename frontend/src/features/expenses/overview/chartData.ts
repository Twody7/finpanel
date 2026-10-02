import type { Category } from "@/features/categories/useCategories";
import { abs, compare, negate, ratio, sign, sum } from "@/shared/decimal";
import type { Summary, Year } from "../api";

export type Bar = {
  categoryId: string;
  label: string;
  emoji: string;
  amount: string;
  ratio: number;
};
export const TOP_CATEGORIES = 6;

const byDesc = (a: { amount: string }, b: { amount: string }) =>
  compare(b.amount, a.amount);
const larger = (a: string, b: string) => (compare(a, b) >= 0 ? a : b);

export function monthBars(s: Summary, categories: Category[]) {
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

export function yearSeries(y: Year, categories: Category[]) {
  const expense = new Set(
    categories.filter((c) => c.kind !== "income").map((c) => c.id),
  );
  const annual = new Map<string, string>();
  for (const m of y.months)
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
  const keys = [...top, "other"];
  const months = y.months.map((m) => {
    const spend = new Map<string, string>();
    for (const { category_id, total } of m.categories) {
      if (!expense.has(category_id)) continue;
      const key = top.includes(category_id) ? category_id : "other";
      spend.set(key, sum([spend.get(key) ?? "0", negate(total)]));
    }
    return {
      month: m.month,
      source: m.source,
      segments: keys.map((key) => ({
        key,
        amount: spend.get(key) ?? "0.0000",
      })),
      income: m.income,
      spent: m.spent,
    };
  });
  // The scale is the tallest stack actually drawn. Refund categories are clamped to zero
  // height, so a month's stack can exceed its net `spent`; scaling to `spent` alone would
  // let that stack overflow the plot.
  const stackOf = (m: (typeof months)[number]) =>
    sum(m.segments.filter((s) => sign(s.amount) > 0).map((s) => s.amount));
  const max = months
    .flatMap((m) => [m.spent, stackOf(m)])
    .reduce(larger, "0.0000");
  return { keys, months, max };
}
