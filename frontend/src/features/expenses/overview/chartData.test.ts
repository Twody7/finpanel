import { compare, ratio, sign, sum } from "@/shared/decimal";
import { CATEGORIES, summary, year } from "../fixtures";
import {
  axisMoney,
  usualComparison,
  UNCATEGORISED,
  lastTwelveMonths,
  monthBars,
  niceMax,
  stackRects,
  yearSeries,
  type YearMonth,
} from "./chartData";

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
  const out = yearSeries(y.months, cats);
  expect(out.keys).toEqual(["k7", "k6", "k5", "k4", "k3", "k2", "other"]);
  expect(out.months[0]?.segments.at(-1)).toEqual({
    key: "other",
    amount: "3.0000",
  });
  expect(out.max).toBe("40.0000");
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
  const out = yearSeries(y.months, CATEGORIES);
  const stack = out.months[0]!.segments.filter((s) => sign(s.amount) > 0).map(
    (s) => s.amount,
  );
  expect(compare(sum(stack), out.max)).toBeLessThanOrEqual(0);
  expect(out.max).toBe("150.0000");
  expect(ratio(sum(stack), out.max)).toBeLessThanOrEqual(1);
});

test("year series: a year with no data has a zero scale and zero ratios, not NaN", () => {
  const out = yearSeries(year().months, CATEGORIES);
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

test("niceMax rounds up in decimal units to a readable number", () => {
  expect(niceMax("2950.0000")).toBe("3000.0000");
  expect(niceMax("1653.0000")).toBe("2000.0000");
  expect(niceMax("36.0000")).toBe("40.0000");
  expect(niceMax("150.0000")).toBe("150.0000");
  expect(niceMax("0.0000")).toBe("0.0000");
  expect(niceMax("0.0007")).toBe("0.0008");
});

test("year scale includes income and the uncategorised stack, not just spending", () => {
  const y = withMonth0({
    source: "live",
    spent: "100.0000",
    income: "2950.0000",
    unsorted_out_total: "50.0000",
    categories: [{ category_id: "c-food", total: "-100.0000" }],
  });
  const out = yearSeries(y.months, CATEGORIES);
  expect(out.max).toBe("3000.0000");
  expect(out.half).toBe("1500.0000");
  const big = yearSeries(
    withMonth0({
      source: "live",
      spent: "100.0000",
      unsorted_out_total: "2900.0000",
      categories: [{ category_id: "c-food", total: "-100.0000" }],
    }).months,
    CATEGORIES,
  );
  expect(big.max).toBe("3000.0000");
  expect(big.months[0]?.uncategorised).toBe("2900.0000");
});

test("uncategorised spend only counts for live months", () => {
  const out = yearSeries(
    withMonth0({ source: "imported", unsorted_out_total: "80.0000" }).months,
    CATEGORIES,
  );
  expect(out.months[0]?.uncategorised).toBe("0.0000");
  expect(out.hasUncategorised).toBe(false);
});

test("one colour per category id, shared by month, year and legend", () => {
  const cats = Array.from({ length: 8 }, (_, i) => ({
    ...CATEGORIES[0]!,
    id: `k${i}`,
    name: `K${i}`,
  }));
  const base = year();
  const y = {
    ...base,
    months: base.months.map((m, i) =>
      i === 0
        ? {
            ...m,
            source: "live" as const,
            categories: cats.map((c, k) => ({
              category_id: c.id,
              total: `-${k + 1}.0000`,
            })),
          }
        : m,
    ),
  };
  const { colour, keys } = yearSeries(y.months, cats);
  // Top six by annual spend: k7..k2 take chart-1..chart-6; the rest are Other.
  expect(colour("k7").css).toBe("rgb(var(--chart-1))");
  expect(colour("k2").css).toBe("rgb(var(--chart-6))");
  expect(colour("k1").css).toBe("rgb(var(--chart-other))");
  expect(colour("unknown").css).toBe("rgb(var(--chart-other))");
  expect(colour(UNCATEGORISED).css).toBe("rgb(var(--chart-other))");
  expect(colour("k7").swatch).toBe("bg-chart-1");
  expect(keys.map((k) => colour(k).css)).toEqual([
    ...[1, 2, 3, 4, 5, 6].map((n) => `rgb(var(--chart-${n}))`),
    "rgb(var(--chart-other))",
  ]);
});

test("stacked rects never dip below the baseline, even for slivers", () => {
  const rects = stackRects([0.2, 1.5, 0, 50, 0.4], 200, 2);
  expect(rects.length).toBe(4);
  for (const r of rects) {
    expect(r.h).toBeGreaterThanOrEqual(1);
    expect(r.y + r.h).toBeLessThanOrEqual(200);
  }
  // A segment no thicker than the gap is drawn without the gap.
  expect(rects[0]).toMatchObject({ index: 0, y: 199, h: 1 });
  expect(rects.at(-1)?.top).toBe(true);
});

const yearOfMonths = (y: number) =>
  year({
    year: y,
    months: year().months.map((m) => ({
      ...m,
      month: m.month.replace("2026", String(y)),
    })),
  });

test("the last twelve months keep each month's categories and cross the year boundary", () => {
  const last = yearOfMonths(2025);
  last.months[9] = {
    ...last.months[9]!,
    source: "imported",
    spent: "50.0000",
    categories: [{ category_id: "c-food", total: "-50.0000" }],
  };
  const out = lastTwelveMonths(
    [...last.months, ...year().months.slice(0, 6)],
    "2026-09",
  );
  expect(out.map((m) => m.month)).toEqual([
    "2025-10",
    "2025-11",
    "2025-12",
    ...Array.from({ length: 9 }, (_, i) => `2026-0${i + 1}`),
  ]);
  expect(out[0]).toEqual(last.months[9]);
  // A month the API never mentioned is empty (no data), with nothing in any category.
  expect(out[11]).toMatchObject({
    month: "2026-09",
    source: "empty",
    categories: [],
    unsorted_out_total: "0.0000",
  });
});

test("the colour key ranks categories by the months it is given, not by calendar year", () => {
  // Rent was huge in March 2025, outside the window; inside it, Food outspends Rent.
  const last = yearOfMonths(2025);
  last.months[2] = {
    ...last.months[2]!,
    source: "live",
    categories: [{ category_id: "c-rent", total: "-9000.0000" }],
  };
  last.months[11] = {
    ...last.months[11]!,
    source: "live",
    categories: [
      { category_id: "c-food", total: "-300.0000" },
      { category_id: "c-rent", total: "-100.0000" },
    ],
  };
  const months = lastTwelveMonths(
    [...last.months, ...year().months],
    "2026-09",
  );
  const out = yearSeries(months, CATEGORIES);
  expect(out.months).toHaveLength(12);
  expect(out.keys).toEqual(["c-food", "c-rent", "other"]);
  expect(out.colour("c-food").css).toBe("rgb(var(--chart-1))");
  expect(out.max).toBe("400.0000");
});

describe("usualComparison", () => {
  const cats = [
    { id: "food", name: "Food", emoji: "🍽️", kind: "expense" },
    { id: "fun", name: "Fun", emoji: "🎉", kind: "expense" },
    { id: "pay", name: "Pay", emoji: "💼", kind: "income" },
  ] as Parameters<typeof usualComparison>[3];
  const ym = (month: string, cs: [string, string][], source = "live") =>
    ({
      month,
      source,
      spent: "0",
      income: "0",
      net: "0",
      categories: cs.map(([category_id, total]) => ({ category_id, total })),
      sorted_count: 0,
      transaction_count: 0,
      unsorted_out_total: "0",
    }) as YearMonth;
  const history = [
    ym("2026-05", [
      ["food", "-300"],
      ["fun", "-60"],
      ["pay", "2000"],
    ]),
    ym("2026-06", [["food", "-300"]]),
    ym("2026-07", [
      ["food", "-300"],
      ["fun", "-30"],
    ]),
    ym("2026-08", [], "empty"), // no data is not zero spending: left out
    ym("2026-09", [["food", "-999"]]), // the month itself is not its own usual
  ];
  const summary = {
    month: "2026-09",
    categories: [
      { category_id: "food", total: "-420" },
      { category_id: "pay", total: "2000" },
    ],
  } as Parameters<typeof usualComparison>[2];

  test("each spending category against its average over the months before, biggest change first", () => {
    const u = usualComparison("2026-09", history, summary, cats);
    expect(u.months).toBe(3);
    expect(
      u.rows.map((r) => [r.categoryId, r.amount, r.average, r.difference]),
    ).toEqual([
      ["food", "420.0000", "300.0000", "120.0000"],
      // A category it usually has, absent this month, is a fall to nothing.
      ["fun", "0.0000", "30.0000", "-30.0000"],
    ]);
    // Bars and ticks share one scale: the largest of this month and the usual.
    expect(u.rows[0]!.ratio).toBe(1);
    expect(u.rows[0]!.averageRatio).toBeCloseTo(300 / 420);
  });

  test("with fewer than three months before it there is no usual to speak of", () => {
    expect(usualComparison("2026-07", history, summary, cats).months).toBe(2);
  });
});

describe("compact axis money: k, M, B and T whatever the locale", () => {
  const values = [
    "950",
    "1500",
    "200000",
    "1250000",
    "-150000",
    "-1250000",
    "2500000000",
  ];
  test.each([
    [
      "pt-PT",
      "EUR",
      ["950 €", "1,5k €", "200k €", "1,25M €", "−150k €", "−1,25M €", "2,5B €"],
    ],
    [
      "en-GB",
      "GBP",
      ["£950", "£1.5k", "£200k", "£1.25M", "−£150k", "−£1.25M", "£2.5B"],
    ],
    [
      "de-DE",
      "EUR",
      ["950 €", "1,5k €", "200k €", "1,25M €", "−150k €", "−1,25M €", "2,5B €"],
    ],
    [
      "ja-JP",
      "JPY",
      ["￥950", "￥1.5k", "￥200k", "￥1.25M", "−￥150k", "−￥1.25M", "￥2.5B"],
    ],
  ])("%s %s", (locale, currency, expected) => {
    const axis = axisMoney(locale, currency, { compact: true });
    expect(values.map(axis)).toEqual(expected);
  });

  test("a value that would round to 1000 of a unit takes the next one up", () => {
    const axis = axisMoney("en-GB", "GBP", { compact: true });
    expect(axis("999995")).toBe("£1M");
    expect(axis("999994")).toBe("£999.99k");
    expect(axis("999.6")).toBe("£1k");
    expect(axis("1500000000000")).toBe("£1.5T");
    expect(axis("2000000000000000")).toBe("£2,000T");
  });

  test("zero and the API's four decimals", () => {
    const axis = axisMoney("pt-PT", "EUR", { compact: true });
    expect(axis("0")).toBe("0 €");
    expect(axis("0.0000")).toBe("0 €");
    expect(axis("400000.0000")).toBe("400k €");
  });

  test("the plain axis is unchanged: whole units, the narrow symbol", () => {
    expect(axisMoney("en-GB", "EUR")("1250")).toBe("€1,250");
  });
});
