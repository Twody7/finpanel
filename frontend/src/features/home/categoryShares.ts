import type { Category } from "@/features/categories/useCategories";
import type { Summary } from "@/features/expenses/api";
import { monthBars } from "@/features/expenses/overview/chartData";
import { compare, ratio, sign } from "@/shared/decimal";

/** Rows in the card, the "to categorise" row included. */
export const SHOWN = 5;

const clamp = (v: number) => Math.min(Math.max(v, 0), 1);

/**
 * The month's biggest spending categories. `share` is a category's part of the month's
 * spending (the printed percentage); `width` sizes its bar on one scale shared with the
 * outflow still to categorise, so the bars compare honestly with each other and with "to
 * categorise" even when more money is uncategorised than categorised. That money has no
 * share: it is not part of `spent` until it is categorised.
 */
export function categoryShares(
  summary: Summary,
  categories: Category[],
  limit = SHOWN,
) {
  const { bars } = monthBars(summary, categories);
  const unsorted =
    sign(summary.unsorted_out_total) > 0 ? summary.unsorted_out_total : null;
  const scale =
    unsorted && compare(unsorted, summary.spent) > 0 ? unsorted : summary.spent;
  const room = unsorted ? limit - 1 : limit;
  const rows = bars.slice(0, room).map((b) => ({
    categoryId: b.categoryId,
    label: b.label,
    emoji: b.emoji,
    amount: b.amount,
    share: clamp(ratio(b.amount, summary.spent)),
    width: clamp(ratio(b.amount, scale)),
  }));
  return {
    rows,
    toSort: unsorted
      ? { amount: unsorted, width: clamp(ratio(unsorted, scale)) }
      : null,
    more: bars.length - rows.length,
  };
}
