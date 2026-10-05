import { year } from "@/features/expenses/fixtures";
import { lastTwelve, trendChart, type TrendMonth } from "./trend";

const m = (
  month: string,
  spent: string,
  income: string,
  source: TrendMonth["source"] = "live",
): TrendMonth => ({
  month,
  spent,
  income,
  net: "0.0000",
  source,
});

test("the last twelve months carry spent, income and net, and fill gaps with empty months", () => {
  const thisYear = year();
  thisYear.months[8] = {
    ...thisYear.months[8]!,
    source: "live",
    spent: "1200.0000",
    income: "2950.0000",
    net: "1750.0000",
  };
  const lastYear = year({ year: 2025 });
  lastYear.months = lastYear.months.map((x) => ({
    ...x,
    month: x.month.replace("2026", "2025"),
  }));
  lastYear.months[9] = {
    ...lastYear.months[9]!,
    source: "imported",
    spent: "900.0000",
    income: "800.0000",
    net: "-100.0000",
  };
  const out = lastTwelve([...lastYear.months, ...thisYear.months], "2026-09");
  expect(out).toHaveLength(12);
  expect(out[0]!.month).toBe("2025-10");
  expect(out[11]).toEqual({
    month: "2026-09",
    source: "live",
    spent: "1200.0000",
    income: "2950.0000",
    net: "1750.0000",
  });
  expect(out[0]).toEqual({
    month: "2025-10",
    source: "imported",
    spent: "900.0000",
    income: "800.0000",
    net: "-100.0000",
  });
  // A month the API never mentioned is an empty month, not a month of zero spending.
  const missing = lastTwelve([], "2026-09");
  expect(missing.every((x) => x.source === "empty")).toBe(true);
});

test("one shared scale covers the larger of spending and income", () => {
  const out = trendChart(
    [m("2026-07", "800.0000", "2950.0000"), m("2026-08", "1200.0000", "0")],
    "2026-09",
  );
  // niceMax(2950) = 3000: income sets the scale when it is the bigger series.
  expect(out.top).toBe("3000.0000");
  expect(out.half).toBe("1500.0000");
  expect(out.empty).toBe(false);
  const [jul, aug] = out.columns;
  expect(jul!.bar).toBeCloseTo(800 / 3000);
  expect(jul!.line).toBeCloseTo(2950 / 3000);
  // The figures themselves ride along untouched, for the tooltip and the table.
  expect(jul!.income).toBe("2950.0000");
  expect(aug!.bar).toBeCloseTo(0.4);
  expect(aug!.line).toBe(0);
});

test("columns sit at the centre of equal slots", () => {
  const out = trendChart(
    [m("2026-07", "1", "1"), m("2026-08", "1", "1"), m("2026-09", "1", "1")],
    "2026-09",
  );
  expect(out.columns.map((c) => c.x)).toEqual([1 / 6, 3 / 6, 5 / 6]);
  expect(out.columns.map((c) => c.running)).toEqual([false, false, true]);
});

test("an empty month has no bar and breaks the income line", () => {
  const out = trendChart(
    [
      m("2026-05", "100.0000", "500.0000"),
      m("2026-06", "100.0000", "500.0000"),
      m("2026-07", "0", "0", "empty"),
      m("2026-08", "100.0000", "500.0000"),
      m("2026-09", "50.0000", "200.0000"),
    ],
    "2026-09",
  );
  expect(out.columns[2]!.bar).toBeNull();
  expect(out.columns[2]!.line).toBeNull();
  // May→June and August→September; nothing crosses July.
  expect(out.segments.map((s) => [s.from, s.to])).toEqual([
    [0, 1],
    [3, 4],
  ]);
});

test("the segment into the running month is dashed, the others solid", () => {
  const out = trendChart(
    [
      m("2026-07", "100.0000", "500.0000"),
      m("2026-08", "100.0000", "500.0000"),
      m("2026-09", "50.0000", "200.0000"),
    ],
    "2026-09",
  );
  expect(out.segments.map((s) => s.dashed)).toEqual([false, true]);
  // SVG user units: 1200 wide, 100 tall, y grows downwards.
  const last = out.segments[1]!;
  expect(last.x1).toBeCloseTo(600);
  expect(last.x2).toBeCloseTo(1000);
  expect(last.y1).toBeCloseTo(0);
  expect(last.y2).toBeCloseTo(60);
});

test("nothing booked anywhere is empty, not a chart of zeros", () => {
  const out = trendChart(
    [m("2026-08", "0", "0", "empty"), m("2026-09", "0.0000", "0.0000")],
    "2026-09",
  );
  expect(out.empty).toBe(true);
});

test("a month whose refunds outweigh its spending draws no negative bar", () => {
  const out = trendChart(
    [m("2026-08", "-20.0000", "100.0000"), m("2026-09", "50.0000", "0")],
    "2026-09",
  );
  expect(out.columns[0]!.bar).toBe(0);
});
