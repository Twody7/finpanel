import {
  chartGeometry,
  nearest,
  niceTicks,
  tableRows,
  xLabels,
  yDomain,
  type ValuePoint,
} from "./valueChart";
import { shortDay } from "./units";

const pt = (day: string, value: string, put_in = "0.0000"): ValuePoint => ({
  day,
  value,
  put_in,
});

/** One point a day from `start`, `n` of them, every value given by `value(i)`. */
function daily(start: string, n: number, value: (i: number) => string) {
  const [y, m, d] = start.split("-").map(Number);
  return Array.from({ length: n }, (_, i) =>
    pt(
      new Date(Date.UTC(y!, m! - 1, d! + i)).toISOString().slice(0, 10),
      value(i),
    ),
  );
}

test("nice ticks step by 1, 2, 2.5 or 5 of a power of ten, as many as fit", () => {
  expect(niceTicks(13_350, 14_250, 5)).toEqual({
    step: 250,
    ticks: [13_250, 13_500, 13_750, 14_000, 14_250],
  });
  expect(niceTicks(13_350, 14_250, 3)).toEqual({
    step: 1000,
    ticks: [13_000, 14_000, 15_000],
  });
  // Small amounts keep exact steps: no float noise in a tick.
  expect(niceTicks(0.1, 0.7, 4)).toEqual({
    step: 0.25,
    ticks: [0, 0.25, 0.5, 0.75],
  });
});

test("the y domain covers both lines, never shorter than 2% of the top, padded and snapped", () => {
  // A flat €654.33: the span widens to 2% (13.09) instead of turning cents into a zig-zag.
  const flat = yDomain(
    [pt("2026-10-24", "654.33"), pt("2026-10-25", "654.35")],
    3,
  );
  expect(flat.lo).toBeLessThan(654.33 - 6);
  expect(flat.hi).toBeGreaterThan(654.35 + 6);
  expect(flat.ticks.length).toBeLessThanOrEqual(3);
  expect(flat.ticks[0]).toBe(flat.lo);
  expect(flat.ticks.at(-1)).toBe(flat.hi);
  // The dotted line sits at the first value plus what was put in: it widens the range.
  const both = yDomain(
    [pt("2026-10-01", "1000.0000"), pt("2026-10-25", "1100.0000", "500.0000")],
    5,
  );
  expect(both.hi).toBeGreaterThanOrEqual(1500);
  expect(both.lo).toBeLessThanOrEqual(1000);
  // Never below nothing when every figure is above it.
  expect(
    yDomain([pt("2026-10-01", "1.0000"), pt("2026-10-25", "2.0000")], 3).lo,
  ).toBeGreaterThanOrEqual(0);
});

test("x is by date, not by index: a missing day leaves its gap", () => {
  const points = [
    pt("2026-10-01", "100.0000"),
    pt("2026-10-02", "101.0000"),
    pt("2026-10-11", "102.0000"),
  ];
  const g = chartGeometry(points, 100, 50, 3);
  expect(g.xs).toEqual([0, 10, 100]);
  expect(g.value[0]!.y).toBeGreaterThan(g.value[2]!.y);
  expect(g.valuePath.startsWith("M0,")).toBe(true);
  expect(g.putInPath.split("L")).toHaveLength(3);
  expect(g.washPath.endsWith("Z")).toBe(true);
});

test("the nearest point by x", () => {
  const xs = [0, 10, 40, 100];
  expect(nearest(xs, -5)).toBe(0);
  expect(nearest(xs, 4)).toBe(0);
  expect(nearest(xs, 6)).toBe(1);
  expect(nearest(xs, 26)).toBe(2);
  expect(nearest(xs, 300)).toBe(3);
});

const words = { today: "Today" };

test("Last 30 days: the first day, the middle and Today, thinned to 56px apart", () => {
  const points = daily("2026-09-25", 31, () => "100.0000");
  const wide = xLabels(points, "last_30_days", 600, "en-GB", words);
  expect(wide.map((l) => l.label)).toEqual([
    shortDay("2026-09-25", "en-GB"),
    "10 Oct",
    "Today",
  ]);
  expect(wide.map((l) => [l.x, l.align])).toEqual([
    [0, "start"],
    [300, "center"],
    [600, "end"],
  ]);
  // Too narrow for three: the first and the last stay.
  const narrow = xLabels(points, "last_30_days", 90, "en-GB", words);
  expect(narrow.map((l) => l.label.slice(0, 2))).toEqual(["25", "To"]);
});

test("Since January: month names on their 1st, never the 31 December point", () => {
  const points = daily("2025-12-31", 299, () => "100.0000");
  const labels = xLabels(points, "since_year", 2000, "en-GB", words);
  expect(labels[0]!.label).toBe("Jan");
  expect(labels.map((l) => l.label)).toContain("Oct");
  expect(labels.map((l) => l.label)).not.toContain("Dec");
  const thin = xLabels(points, "since_year", 400, "en-GB", words);
  for (let i = 1; i < thin.length; i++)
    expect(thin[i]!.x - thin[i - 1]!.x).toBeGreaterThanOrEqual(56);
  expect(thin[0]!.label).toBe("Jan");
});

test("All: months with the year for January within 400 days, years beyond; a short span shows its two ends", () => {
  const year = daily("2025-11-15", 345, () => "1.0000");
  const months = xLabels(year, "all", 3000, "en-GB", words).map((l) => l.label);
  expect(months).toContain("Dec");
  expect(months).toContain("2026");
  expect(months).not.toContain("Jan");
  const long = [
    pt("2023-05-03", "1.0000"),
    pt("2024-06-02", "1.0000"),
    pt("2026-10-25", "1.0000"),
  ];
  expect(
    xLabels(long, "all", 1000, "en-GB", words).map((l) => l.label),
  ).toEqual(["2024", "2025", "2026"]);
  const short = daily("2026-10-22", 4, () => "1.0000");
  expect(
    xLabels(short, "since_year", 600, "en-GB", words).map((l) => l.label),
  ).toEqual(["22 Oct", "Today"]);
});

test("the table lists every day of Last 30 days, and each month's last day plus today otherwise", () => {
  const month = daily("2026-09-25", 31, () => "1.0000");
  expect(tableRows(month, "last_30_days")).toHaveLength(31);
  const year = daily("2025-12-31", 299, () => "1.0000");
  const rows = tableRows(year, "since_year").map((p) => p.day);
  expect(rows[0]).toBe("2025-12-31");
  expect(rows).toContain("2026-01-31");
  expect(rows).toContain("2026-09-30");
  expect(rows.at(-1)).toBe("2026-10-25");
  expect(rows).toHaveLength(11);
});
