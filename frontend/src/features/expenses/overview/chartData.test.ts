import { compare, ratio, sign, sum } from "@/shared/decimal";
import { CATEGORIES, summary, year } from "../fixtures";
import { monthBars, yearSeries } from "./chartData";

test("month bars: spend sorted, refunds separate, income separate, uncategorised included in scale", () => {
  const s = summary({
    unsorted: 12,
    unsorted_out_total: "200.0000",
    categories: [
      { category_id: "c-food", total: "-412.5000" },
      { category_id: "c-rent", total: "-800.0000" },
      { category_id: "c-health", total: "12.0000" },
      { category_id: "c-salary", total: "2950.0000" },
    ],
  });
  const out = monthBars(s, CATEGORIES);
  expect(out.bars.map((b) => [b.label, b.amount, b.ratio])).toEqual([
    ["Rent", "800.0000", 1],
    ["Food", "412.5000", 0.515625],
  ]);
  expect(out.refunds.map((b) => [b.label, b.amount])).toEqual([
    ["Health", "12.0000"],
  ]);
  expect(out.income.map((b) => b.label)).toEqual(["Salary"]);
  expect(out.uncategorised).toEqual({
    amount: "200.0000",
    count: 12,
    ratio: 0.25,
  });
});

test("year series keeps the top six expense categories and groups the rest", () => {
  const cats = Array.from({ length: 8 }, (_, i) => ({
    ...CATEGORIES[0]!,
    id: `k${i}`,
    name: `K${i}`,
    sort_order: i,
  }));
  const base = year();
  const y = {
    ...base,
    months: base.months.map((m, i) =>
      i === 0
        ? {
            ...m,
            source: "live" as const,
            spent: "36.0000",
            categories: cats.map((c, k) => ({
              category_id: c.id,
              total: `-${k + 1}.0000`,
            })),
          }
        : m,
    ),
  };
  const out = yearSeries(y, cats);
  expect(out.keys).toEqual(["k7", "k6", "k5", "k4", "k3", "k2", "other"]);
  expect(out.months[0]?.segments.at(-1)).toEqual({
    key: "other",
    amount: "3.0000",
  });
  expect(out.max).toBe("36.0000");
});

const withMonth0 = (
  patch: Partial<ReturnType<typeof year>["months"][number]>,
) => {
  const base = year();
  return {
    ...base,
    months: base.months.map((m, i) => (i === 0 ? { ...m, ...patch } : m)),
  };
};

test("year series: a refund month never stacks taller than the scale", () => {
  // Food spend 100 and Rent spend 50, but Health refunds 40: spent nets to 110, the stack is 150.
  const y = withMonth0({
    source: "live",
    spent: "110.0000",
    categories: [
      { category_id: "c-food", total: "-100.0000" },
      { category_id: "c-rent", total: "-50.0000" },
      { category_id: "c-health", total: "40.0000" },
    ],
  });
  const out = yearSeries(y, CATEGORIES);
  const stack = out.months[0]!.segments.filter((s) => sign(s.amount) > 0).map(
    (s) => s.amount,
  );
  expect(compare(sum(stack), out.max)).toBeLessThanOrEqual(0);
  expect(out.max).toBe("150.0000");
  expect(ratio(sum(stack), out.max)).toBeLessThanOrEqual(1);
});

test("year series: a year with no data has a zero scale and zero ratios, not NaN", () => {
  const out = yearSeries(year(), CATEGORIES);
  expect(out.max).toBe("0.0000");
  for (const m of out.months)
    for (const s of m.segments) {
      const r = ratio(s.amount, out.max);
      expect(Number.isNaN(r)).toBe(false);
      expect(r).toBe(0);
    }
});

test("month bars: refunds and income alone produce no bars and no uncategorised row", () => {
  const out = monthBars(
    summary({
      categories: [
        { category_id: "c-health", total: "12.0000" },
        { category_id: "c-salary", total: "100.0000" },
      ],
    }),
    CATEGORIES,
  );
  expect(out.bars).toEqual([]);
  expect(out.refunds.map((b) => b.amount)).toEqual(["12.0000"]);
  expect(out.uncategorised).toBeNull();
});

test("month bars: imported months never show an uncategorised bar", () => {
  const out = monthBars(
    summary({ source: "imported", unsorted: 4, unsorted_out_total: "9.0000" }),
    CATEGORIES,
  );
  expect(out.uncategorised).toBeNull();
});
