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
